const cds = require('@sap/cds')
const fs = require('node:fs')
const path = require('node:path')
const MIME_TYPE = 'text/html;profile=mcp-app'
const QUERY_URI = 'ui://cap-mcp/query'

// Resolve only known, authorized actions, never a path supplied by a client.
function discoverApps(serviceName, actions) {
  if (cds.env.mcp?.apps === false) return {}
  const root = path.resolve(cds.root, cds.env.folders?.app || 'app', 'mcp')
  const result = {}
  for (const name of Object.keys(actions)) {
    const candidate = path.resolve(root, serviceName, name, 'index.html')
    if (!candidate.startsWith(root + path.sep) || !fs.existsSync(candidate)) continue
    if (['query', 'describe', 'call'].includes(name)) {
      throw new Error('MCP app action name conflicts with a built-in tool: ' + name)
    }
    const real = fs.realpathSync(candidate)
    if (!real.startsWith(fs.realpathSync(root) + path.sep) || !fs.statSync(real).isFile()) {
      throw new Error('MCP app must be a file inside ' + root + ': ' + candidate)
    }
    result[name] = {
      file: real,
      uri: 'ui://cap-mcp/' + encodeURIComponent(serviceName) + '/' + encodeURIComponent(name)
    }
  }
  return result
}

function uiMeta(uri) {
  return { ui: { resourceUri: uri } }
}

function registerApps(server, srv, entities, actions, prefix, perAction) {
  if (cds.env.mcp?.apps === false) return {}
  const apps = discoverApps(srv.name, actions)
  const config = {
    service: srv.name,
    queryTool: prefix + 'query',
    callTool: perAction ? null : prefix + 'call',
    actionTools: Object.fromEntries(Object.keys(actions).map((name) => [name, prefix + name]))
  }
  const register = (name, uri, file) => {
    server.registerResource(name, uri, { mimeType: MIME_TYPE }, async () => {
      const html = await fs.promises.readFile(file, 'utf8')
      const runtime = await fs.promises.readFile(path.join(__dirname, 'apps/runtime.js'), 'utf8')
      const settings = JSON.stringify(config).replace(/</g, '\\u003c')
      const script = '<script>window.capMcpConfig=' + settings + ';' + runtime + '</script>'
      const text = /<head[^>]*>/i.test(html)
        ? html.replace(/<head[^>]*>/i, (match) => match + script)
        : script + html
      return {
        contents: [
          {
            uri,
            mimeType: MIME_TYPE,
            text,
            _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } }
          }
        ]
      }
    })
  }
  if (Object.keys(entities).length)
    register('Query results', QUERY_URI, path.join(__dirname, 'apps/query.html'))
  for (const [name, app] of Object.entries(apps)) register(srv.name + '.' + name, app.uri, app.file)
  return apps
}

module.exports = { discoverApps, registerApps, uiMeta, QUERY_URI, MIME_TYPE }
