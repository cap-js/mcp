const cds = require('@sap/cds')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { discoverApps } = require('../../lib/apps')

let root, originalRoot
beforeEach(() => {
  originalRoot = cds.root
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-mcp-apps-'))
  cds.root = root
})
afterEach(() => {
  cds.root = originalRoot
  fs.rmSync(root, { recursive: true, force: true })
})
function app(name = 'preview') {
  const folder = path.join(root, cds.env.folders.app, 'mcp', 'example.Catalog', name)
  fs.mkdirSync(folder, { recursive: true })
  return path.join(folder, 'index.html')
}

it('discovers a fully qualified service name, limited to the supplied authorized actions', () => {
  fs.writeFileSync(app(), '<html></html>')
  expect(discoverApps('example.Catalog', { preview: {} }).preview.uri).toBe(
    'ui://cap-mcp/example.Catalog/preview'
  )
  expect(discoverApps('example.Catalog', {})).toEqual({})
  expect(discoverApps('OtherService', { preview: {} })).toEqual({})
})

it('rejects an app symlink outside the app root', () => {
  const file = app()
  const outside = path.join(root, 'secret.html')
  fs.writeFileSync(outside, 'secret')
  fs.symlinkSync(outside, file)
  expect(() => discoverApps('example.Catalog', { preview: {} })).toThrow('inside')
})

it('rejects app directories masquerading as index.html', () => {
  fs.mkdirSync(app())
  expect(() => discoverApps('example.Catalog', { preview: {} })).toThrow('must be a file')
})

it('rejects app names that would replace a built-in tool', () => {
  fs.writeFileSync(app('query'), '<html></html>')
  expect(() => discoverApps('example.Catalog', { query: {} })).toThrow('conflicts')
})
