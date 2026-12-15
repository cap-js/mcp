const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const runtime = fs.readFileSync(path.join(__dirname, '../../lib/apps/runtime.js'), 'utf8')
const flush = () => new Promise((resolve) => setImmediate(resolve))

function host(perAction = false) {
  const sent = []
  const events = new Map()
  const timers = new Map()
  const frames = []
  const observers = []
  let timerId = 0
  const root = {
    dataset: {},
    style: { height: '', setProperty: vi.fn() },
    getBoundingClientRect: () => ({ height: 300.5 })
  }
  const parent = { postMessage: (message, origin) => sent.push({ ...message, origin }) }
  const window = {
    parent,
    innerWidth: 800,
    capMcpConfig: {
      callTool: perAction ? null : 'Catalog-call',
      actionTools: { order: 'Catalog-order' }
    },
    addEventListener: (name, listener) => events.set(name, listener),
    removeEventListener: (name) => events.delete(name),
    setTimeout: (callback) => {
      timers.set(++timerId, callback)
      return timerId
    },
    clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame: (callback) => frames.push(callback),
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback
        this.observe = vi.fn()
        this.disconnect = vi.fn()
        observers.push(this)
      }
    }
  }
  const document = { readyState: 'loading', documentElement: root, body: {} }
  vm.runInNewContext(runtime, { window, document })
  const receive = (message, source = parent) =>
    events.get('message')?.({ source, data: { jsonrpc: '2.0', ...message } })
  const start = async () => {
    document.readyState = 'complete'
    events.get('DOMContentLoaded')()
    await flush()
  }
  const initialize = async () => {
    await start()
    receive({
      id: sent[0].id,
      result: { protocolVersion: '2026-01-26', hostContext: { theme: 'light' } }
    })
    await flush()
  }
  return { app: window.capMcp, sent, receive, start, initialize, root, timers, frames, observers }
}

it.each(['2026-01-26', '2025-11-21'])(
  'waits for the %s handshake before sending tool calls and applies initial host context',
  async (protocolVersion) => {
    const h = host()
    const call = h.app.app.callServerTool({
      name: 'Catalog-query',
      arguments: { cql: 'SELECT from Books' }
    })
    expect(h.sent).toEqual([])
    await h.start()
    expect(h.sent[0]).toMatchObject({
      jsonrpc: '2.0',
      method: 'ui/initialize',
      origin: '*',
      params: {
        appInfo: { name: 'CAP MCP App', version: '1.0.0' },
        appCapabilities: {},
        protocolVersion: '2026-01-26'
      }
    })
    expect(h.sent).toHaveLength(1)
    h.receive({
      id: h.sent[0].id,
      result: {
        protocolVersion,
        hostContext: { theme: 'dark', styles: { variables: { '--color-text-primary': 'red' } } }
      }
    })
    await flush()
    expect(h.sent[1].method).toBe('ui/notifications/initialized')
    expect(h.root.dataset.theme).toBe('dark')
    expect(h.root.style.colorScheme).toBe('dark')
    expect(h.root.style.setProperty).toHaveBeenCalledWith('--color-text-primary', 'red')
    const request = h.sent.at(-1)
    expect(request.method).toBe('tools/call')
    h.receive({ id: request.id, result: { content: [], structuredContent: { data: [] } } })
    await expect(call).resolves.toEqual({ content: [], structuredContent: { data: [] } })
    expect(h.timers.size).toBe(0)
  }
)

it.each([false, true])(
  'routes actions in per-action mode %s and correlates concurrent replies',
  async (perAction) => {
    const h = host(perAction)
    await h.initialize()
    const first = h.app.callAction('order', { quantity: 1 })
    const second = h.app.callAction('order', { quantity: 2 })
    await flush()
    const [a, b] = h.sent.filter((message) => message.method === 'tools/call')
    expect(a.params).toEqual(
      perAction
        ? { name: 'Catalog-order', arguments: { quantity: 1 } }
        : { name: 'Catalog-call', arguments: { action: 'order', parameters: { quantity: 1 } } }
    )
    h.receive({ id: b.id, result: { content: [], structuredContent: { result: 2 } } })
    h.receive({ id: a.id, result: { content: [], structuredContent: { result: 1 } } })
    await expect(first).resolves.toBe(1)
    await expect(second).resolves.toBe(2)
    await expect(h.app.callAction('toString')).rejects.toThrow('Action unavailable')
    const failed = h.app.callAction('order')
    await flush()
    h.receive({
      id: h.sent.at(-1).id,
      result: { isError: true, content: [{ type: 'text', text: 'Order rejected' }] }
    })
    await expect(failed).rejects.toThrow('Order rejected')
  }
)

it('ignores foreign and malformed messages, replays results, and reports cancellation', async () => {
  const h = host()
  await h.initialize()
  const listener = vi.fn()
  const unsubscribe = h.app.onresult(listener)
  const notification = { method: 'ui/notifications/tool-result', params: { content: [] } }
  h.receive(notification, {})
  h.receive({ ...notification, jsonrpc: '1.0' })
  expect(listener).not.toHaveBeenCalled()
  h.receive(notification)
  const late = vi.fn()
  h.app.onresult(late)
  expect(late).toHaveBeenCalledWith(notification.params)
  unsubscribe()
  h.receive({ method: 'ui/notifications/tool-cancelled' })
  expect(listener).toHaveBeenCalledTimes(1)
  expect(late.mock.calls.at(-1)[0]).toMatchObject({
    isError: true,
    content: [{ text: 'Operation cancelled.' }]
  })
  h.receive({ method: 'ui/notifications/host-context-changed', params: { locale: 'en-GB' } })
  expect(h.app.app.getHostContext()).toEqual({ theme: 'light', locale: 'en-GB' })
})

it('rejects JSON-RPC errors and timed-out tool requests, ignoring late replies', async () => {
  const h = host()
  await h.initialize()
  const failed = h.app.app.callServerTool({ name: 'Catalog-query' })
  await flush()
  h.receive({ id: h.sent.at(-1).id, error: { code: -32603, message: 'Host failure' } })
  await expect(failed).rejects.toThrow('Host failure')
  const timedOut = h.app.app.callServerTool({ name: 'Catalog-query' })
  await flush()
  const id = h.sent.at(-1).id
  h.timers.values().next().value()
  await expect(timedOut).rejects.toThrow('request timed out: tools/call')
  h.receive({ id, result: {} })
  expect(h.timers.size).toBe(0)
})

it.each(['timeout', 'version'])('reports initialization failure for %s', async (reason) => {
  const h = host()
  const listener = vi.fn()
  h.app.onresult(listener)
  await h.start()
  if (reason === 'timeout') h.timers.values().next().value()
  else h.receive({ id: h.sent[0].id, result: { protocolVersion: 'unknown' } })
  await flush()
  expect(listener.mock.calls[0][0]).toMatchObject({ isError: true })
  expect(listener.mock.calls[0][0].content[0].text).toContain('Unable to connect')
  expect(h.sent).toHaveLength(1)
  await expect(h.app.app.callServerTool({ name: 'query' })).rejects.toThrow()
})

it('reports content size changes and cleans up pending requests on teardown', async () => {
  const h = host()
  await h.initialize()
  h.frames.shift()()
  expect(h.sent.at(-1)).toMatchObject({
    method: 'ui/notifications/size-changed',
    params: { width: 800, height: 301 }
  })
  expect(h.root.style.height).toBe('')
  h.root.getBoundingClientRect = () => ({ height: 100 })
  h.observers[0].callback()
  h.frames.shift()()
  expect(h.sent.at(-1).params.height).toBe(100)
  h.receive({ id: 'ping', method: 'ping' })
  expect(h.sent.at(-1)).toMatchObject({ id: 'ping', result: {} })
  h.receive({ id: 'unknown', method: 'unknown' })
  expect(h.sent.at(-1).error.code).toBe(-32601)
  const pending = h.app.app.callServerTool({ name: 'Catalog-query' })
  await flush()
  h.receive({ id: 'teardown', method: 'ui/resource-teardown' })
  expect(h.sent.at(-1)).toMatchObject({ id: 'teardown', result: {} })
  await expect(pending).rejects.toThrow('connection closed')
  await expect(h.app.app.callServerTool({ name: 'Catalog-query' })).rejects.toThrow(
    'connection closed'
  )
  expect(h.observers[0].disconnect).toHaveBeenCalledOnce()
  expect(h.timers.size).toBe(0)
})
