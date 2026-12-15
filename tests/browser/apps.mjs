import { chromium, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'

const require = createRequire(import.meta.url)
const sample = fileURLToPath(new URL('../bookshop/', import.meta.url))
const artifacts = process.env.MCP_APP_SCREENSHOTS
const browser = await chromium.launch({ headless: true })
let server
try {
  for (const perAction of [false, true]) {
    let logs = ''
    server = spawn(
      process.execPath,
      [require.resolve('@sap/cds/bin/serve.js'), '--in-memory', '--port', '0'],
      {
        cwd: sample,
        env: {
          ...process.env,
          CDS_CONFIG: JSON.stringify({ mcp: { per_action_tool: perAction, prefix: true } }),
          cds_mcp_prefix: 'true'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    const url = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Server startup timed out: ' + logs)),
        30000
      )
      const read = (data) => {
        logs += data.toString()
        const match = logs.match(/server listening on.*?(http:\/\/localhost:\d+)/)
        if (match) {
          clearTimeout(timeout)
          resolve(match[1])
        }
      }
      server.stdout.on('data', read)
      server.stderr.on('data', read)
      server.once('exit', (code) => {
        clearTimeout(timeout)
        reject(new Error('Server exited: ' + code + '\n' + logs))
      })
    })
    let id = 0
    async function rpc(method, params) {
      const response = await fetch(url + '/mcp/catalog', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
      })
      const text = await response.text()
      const message = JSON.parse(
        text.includes('data: ')
          ? text
              .split('\n')
              .find((line) => line.startsWith('data: '))
              .slice(6)
          : text
      )
      if (message.error) throw new Error(JSON.stringify(message.error))
      return message.result
    }
    const tools = (await rpc('tools/list', {})).tools
    const named = (suffix) => tools.find((tool) => tool.name.endsWith(suffix))
    expect(Boolean(named('call'))).toBe(!perAction)
    expect(named('previewBook').name).toBe('CatalogService-previewBook')
    const page = await browser.newPage({ viewport: { width: 1040, height: 1000 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const calls = []
    let failNextCall = false
    await page.exposeFunction('hostCallTool', async (params) => {
      calls.push(params)
      if (failNextCall) {
        failNextCall = false
        return { isError: true, content: [{ type: 'text', text: 'Order rejected by host' }] }
      }
      return rpc('tools/call', params)
    })
    async function mount(tool, args) {
      const result = await rpc('tools/call', { name: tool.name, arguments: args })
      const { contents } = await rpc('resources/read', { uri: tool._meta.ui.resourceUri })
      await page.goto('about:blank')
      await page.evaluate(
        ({ html, result, args, protocolVersion }) => {
          document.body.style.margin = '0'
          const frame = document.createElement('iframe')
          frame.style.cssText = 'width:100%;height:980px;border:0'
          frame.setAttribute('sandbox', 'allow-scripts')
          window.addEventListener('message', async (event) => {
            if (event.source !== frame.contentWindow) return
            const message = event.data
            const send = (data) => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...data }, '*')
            if (message.method === 'ui/initialize')
              send({
                id: message.id,
                result: {
                  protocolVersion,
                  hostInfo: { name: 'Browser test host', version: '1.0' },
                  hostCapabilities: { serverTools: {} },
                  hostContext: { theme: 'light' }
                }
              })
            else if (message.method === 'ui/notifications/initialized') {
              send({ method: 'ui/notifications/tool-input', params: { arguments: args } })
              send({ method: 'ui/notifications/tool-result', params: result })
            } else if (message.method === 'ui/notifications/size-changed') {
              if (message.params.height) frame.style.height = message.params.height + 'px'
            } else if (message.method === 'tools/call') {
              try {
                send({ id: message.id, result: await window.hostCallTool(message.params) })
              } catch (error) {
                send({ id: message.id, error: { code: -32603, message: error.message } })
              }
            }
          })
          // Match the default resource CSP, including no network or external assets.
          frame.srcdoc = html.replace(
            '<head>',
            '<head><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;unsafe-inline&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; connect-src &#39;none&#39;">'
          )
          document.body.append(frame)
        },
        {
          html: contents[0].text,
          result,
          args,
          protocolVersion: perAction ? '2026-01-26' : '2025-11-21'
        }
      )
      return page.frameLocator('iframe')
    }
    const preview = named('previewBook')
    const before = (await rpc('tools/call', { name: preview.name, arguments: { book: 201 } }))
      .structuredContent.result.stock
    let app = await mount(preview, { book: 201 })
    await expect(app.locator('#title')).toHaveText('Wuthering Heights')
    await expect(app.locator('#pageText')).toContainText('1801')
    await app.getByRole('button', { name: 'Next →' }).click()
    await expect(app.locator('#pageNumber')).toHaveText('2 / 3')
    await app.getByRole('button', { name: 'Larger text' }).click()
    await expect(app.locator('#pageText')).toHaveCSS('font-size', '20px')
    if (artifacts && !perAction) {
      await mkdir(artifacts, { recursive: true })
      await page.screenshot({ fullPage: true, path: artifacts + '/reading-room.png' })
    }
    failNextCall = true
    await app.getByRole('button', { name: 'Order one copy' }).click()
    await expect(app.locator('#status')).toHaveText('Order rejected by host')
    await expect(app.locator('#order')).toBeEnabled()
    await app.getByRole('button', { name: 'Order one copy' }).click()
    await expect(app.locator('#order')).toHaveText('✓ One copy ordered')
    await expect(app.locator('#order')).toBeDisabled()
    const order = calls.at(-1)
    expect(perAction ? order.arguments : order.arguments.parameters).toEqual({
      book: 201,
      quantity: 1
    })
    expect(order.name).toBe(named(perAction ? 'submitOrder' : 'call').name)
    const after = (await rpc('tools/call', { name: preview.name, arguments: { book: 201 } }))
      .structuredContent.result.stock
    expect(after).toBe(before - 1)

    app = await mount(named('inventoryDashboard'), {})
    await expect(app.locator('#titles')).toHaveText('5')
    await app.locator('#target').fill('50')
    await expect(app.locator('#total')).toContainText('copies to target')
    await expect(app.locator('#cost')).toContainText('£')
    await expect(app.locator('#cost')).toContainText('¥')
    if (artifacts && !perAction)
      await page.screenshot({ fullPage: true, path: artifacts + '/stock-studio.png' })
    await app.locator('#filter').fill('Jane')
    await expect(app.locator('.book')).toHaveCount(1)
    await app.getByRole('button', { name: 'Refresh' }).click()
    await expect(app.locator('#status')).toHaveText('')
    expect(calls.at(-1).name).toBe(named(perAction ? 'inventoryDashboard' : 'call').name)

    app = await mount(named('query'), { cql: 'SELECT from Books { ID, title, stock }' })
    await expect(app.locator('#rows tr')).toHaveCount(5)
    await app.locator('#search').fill('Jane')
    await expect(app.locator('#rows tr')).toHaveCount(1)
    await app.locator('#search').fill('no-such-title')
    await expect(app.locator('#status')).toHaveText('No matching rows.')
    await app.locator('#search').fill('')
    await app.getByRole('button', { name: 'stock', exact: true }).click()
    await expect(app.locator('#rows tr').first().locator('td').last()).toHaveText('11')
    await page.evaluate(() => {
      const data = Array.from({ length: 21 }, (_, i) => ({
        ID: i,
        title: '<img src=x onerror="window.injected=true">',
        nested: { note: '<script>bad()</script>' }
      }))
      document.querySelector('iframe').contentWindow.postMessage(
        {
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-result',
          params: { content: [], structuredContent: { count: 100, data } }
        },
        '*'
      )
    })
    await expect(app.locator('#rows tr')).toHaveCount(20)
    await expect(app.locator('#summary')).toHaveText('21 loaded · 100 total')
    await expect(app.locator('#rows img')).toHaveCount(0)
    await app.locator('summary').first().click()
    await expect(app.locator('pre').first()).toContainText('<script>bad()</script>')
    await app.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(app.locator('#rows tr')).toHaveCount(1)
    await expect(app.locator('#page')).toHaveText('21–21 of 21 loaded rows')
    await page.evaluate(() => {
      document.querySelector('iframe').contentWindow.postMessage(
        {
          jsonrpc: '2.0',
          method: 'ui/notifications/host-context-changed',
          params: { theme: 'dark' }
        },
        '*'
      )
    })
    await expect(app.locator('html')).toHaveCSS('color-scheme', 'dark')
    await page.setViewportSize({ width: 390, height: 844 })
    app = await mount(preview, { book: 207 })
    await expect(app.locator('#title')).toHaveText('Jane Eyre')
    expect(await app.locator('body').evaluate((el) => el.scrollWidth <= window.innerWidth)).toBe(
      true
    )
    if (artifacts && !perAction)
      await page.screenshot({ fullPage: true, path: artifacts + '/reading-room-mobile.png' })
    expect(errors).toEqual([])
    await page.close()
    server.kill()
    await new Promise((resolve) => server.once('exit', resolve))
    server = null
  }
  console.log(
    'Browser checks passed: real MCP resources, both Apps protocol versions, query interactions, preview/order, inventory planner, both tool modes with prefixes, and mobile layout.'
  )
} finally {
  server?.kill()
  await browser.close()
}
