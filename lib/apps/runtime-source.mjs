import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

const app = new App({ name: 'CAP MCP App', version: '1.0.0' }, {})
const config = window.capMcpConfig
const listeners = new Set()
let latest
function context(ctx) {
  if (ctx.theme) applyDocumentTheme(ctx.theme)
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
}
app.ontoolresult = (result) => {
  latest = result
  for (const listener of listeners) listener(result)
}
app.onhostcontextchanged = context
app.ontoolcancelled = () => {
  for (const listener of listeners)
    listener({ isError: true, content: [{ type: 'text', text: 'Operation cancelled.' }] })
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
window.addEventListener(
  'DOMContentLoaded',
  async () => {
    try {
      await app.connect()
      context(app.getHostContext() || {})
    } catch (error) {
      app.ontoolresult({
        isError: true,
        content: [
          { type: 'text', text: 'Unable to connect to the MCP Apps host: ' + error.message }
        ]
      })
    }
  },
  { once: true }
)
