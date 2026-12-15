const config = window.capMcpConfig
const listeners = new Set()
const pending = new Map()
let id = 0
let latest
let hostContext = {}
let observer
let closed = false

// Sandboxed hosts may have an opaque origin; validate the source window on receipt.
function send(message) {
  window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*')
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    if (closed) return reject(new Error('MCP Apps connection closed'))
    const requestId = ++id
    const finish = (error, result) => {
      window.clearTimeout(timeout)
      pending.delete(requestId)
      if (error) reject(error)
      else resolve(result)
    }
    const timeout = window.setTimeout(
      () => finish(new Error('MCP Apps request timed out: ' + method)),
      60000
    )
    pending.set(requestId, finish)
    try {
      send({ id: requestId, method, params })
    } catch (error) {
      finish(error)
    }
  })
}
function context(ctx) {
  hostContext = { ...hostContext, ...ctx }
  const root = document.documentElement
  if (ctx.theme === 'light' || ctx.theme === 'dark') {
    root.dataset.theme = ctx.theme
    root.style.colorScheme = ctx.theme
  }
  for (const [name, value] of Object.entries(ctx.styles?.variables || {}))
    if (name.startsWith('--') && typeof value === 'string') root.style.setProperty(name, value)
}
function result(result) {
  latest = result
  for (const listener of listeners) listener(result)
}
function failure(text) {
  result({ isError: true, content: [{ type: 'text', text }] })
}
function close() {
  closed = true
  observer?.disconnect()
  window.removeEventListener('message', receive)
  for (const finish of pending.values()) finish(new Error('MCP Apps connection closed'))
}
function receive(event) {
  const message = event.data
  if (event.source !== window.parent || !message || message.jsonrpc !== '2.0') return
  if (message.method === undefined) {
    const finish = pending.get(message.id)
    if (message.error) finish?.(new Error(message.error.message || 'MCP Apps request failed'))
    else if (Object.hasOwn(message, 'result')) finish?.(null, message.result)
  } else if (Object.hasOwn(message, 'id')) {
    if (message.method === 'ping' || message.method === 'ui/resource-teardown') {
      send({ id: message.id, result: {} })
      if (message.method === 'ui/resource-teardown') close()
    } else send({ id: message.id, error: { code: -32601, message: 'Method not found' } })
  } else if (message.method === 'ui/notifications/tool-cancelled') {
    failure('Operation cancelled.')
  } else if (message.params && typeof message.params === 'object') {
    if (message.method === 'ui/notifications/tool-result') result(message.params)
    else if (message.method === 'ui/notifications/host-context-changed') context(message.params)
  }
}
window.addEventListener('message', receive)
window.addEventListener('pagehide', close, { once: true })

function resize() {
  let scheduled = false
  let previous = ''
  const changed = () => {
    if (scheduled || closed) return
    scheduled = true
    window.requestAnimationFrame(() => {
      scheduled = false
      if (closed) return
      const root = document.documentElement
      const height = root.style.height
      root.style.height = 'max-content'
      const size = {
        width: window.innerWidth,
        height: Math.ceil(root.getBoundingClientRect().height)
      }
      root.style.height = height
      const key = size.width + ':' + size.height
      if (key !== previous) {
        previous = key
        send({ method: 'ui/notifications/size-changed', params: size })
      }
    })
  }
  observer = new window.ResizeObserver(changed)
  observer.observe(document.documentElement)
  observer.observe(document.body)
  changed()
}
const loaded = new Promise((resolve) => {
  if (document.readyState === 'loading')
    window.addEventListener('DOMContentLoaded', resolve, { once: true })
  else resolve()
})
const ready = loaded.then(async () => {
  const initialized = await request('ui/initialize', {
    appInfo: { name: 'CAP MCP App', version: '1.0.0' },
    appCapabilities: {},
    protocolVersion: '2026-01-26'
  })
  if (!['2026-01-26', '2025-11-21'].includes(initialized?.protocolVersion))
    throw new Error('Unsupported MCP Apps protocol version: ' + initialized?.protocolVersion)
  context(initialized.hostContext || {})
  send({ method: 'ui/notifications/initialized' })
  resize()
})
ready.catch((error) => {
  close()
  failure('Unable to connect to the MCP Apps host: ' + error.message)
})
const app = {
  async callServerTool(params) {
    await ready
    return request('tools/call', params)
  },
  getHostContext: () => hostContext
}
window.capMcp = {
  app,
  config,
  onresult(listener) {
    listeners.add(listener)
    if (latest) listener(latest)
    return () => listeners.delete(listener)
  },
  async callAction(action, parameters = {}) {
    if (!Object.hasOwn(config.actionTools, action)) throw new Error('Action unavailable: ' + action)
    const result = await app.callServerTool(
      config.callTool
        ? { name: config.callTool, arguments: { action, parameters } }
        : { name: config.actionTools[action], arguments: parameters }
    )
    if (result.isError)
      throw new Error(
        result.content
          ?.filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n') || 'Action failed'
      )
    return result.structuredContent?.result
  }
}
