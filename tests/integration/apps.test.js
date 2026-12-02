const cds = require('@sap/cds')
const test = cds.test(__dirname + '/../bookshop')
const { expect } = test
const mcpClient = require('./mcp-test-client')(test)

describe('MCP Apps', () => {
  it('advertises a query app and dedicated action apps alongside the generic call tool', async () => {
    const { mcp } = mcpClient()
    const { result } = await mcp('tools/list')
    expect(result.tools.find((t) => t.name === 'query')._meta.ui.resourceUri).to.equal(
      'ui://cap-mcp/query'
    )
    expect(result.tools.find((t) => t.name === 'previewBook')._meta.ui.resourceUri).to.equal(
      'ui://cap-mcp/CatalogService/previewBook'
    )
    expect(result.tools.find((t) => t.name === 'inventoryDashboard')._meta.ui.resourceUri).to.equal(
      'ui://cap-mcp/CatalogService/inventoryDashboard'
    )
    expect(result.tools.find((t) => t.name === 'call')).to.exist
  })

  it('lists and serves self-contained HTML resources with restrictive CSP', async () => {
    const { mcp } = mcpClient()
    const { result } = await mcp('resources/list')
    expect(result.resources).to.have.length(3)
    for (const resource of result.resources) {
      const response = await mcp('resources/read', { uri: resource.uri })
      const content = response.result.contents[0]
      expect(content.mimeType).to.equal('text/html;profile=mcp-app')
      expect(content.text).to.include('window.capMcpConfig=')
      expect(content.text).to.include('ui/initialize')
      expect(content._meta.ui.csp.connectDomains).to.deep.equal([])
    }
  })

  it('rejects unregistered and path traversal resource URIs', async () => {
    const { mcp } = mcpClient()
    for (const uri of ['ui://cap-mcp/CatalogService/../../package.json', 'file:///etc/passwd']) {
      expect((await mcp('resources/read', { uri })).error).to.exist
    }
  })

  it('returns opening pages and orders exactly one copy through the existing action', async () => {
    const { callTool } = mcpClient()
    const preview = await callTool('previewBook', { book: 201 })
    expect(preview.error).to.equal(null)
    expect(preview.result.structuredContent.result.pages).to.have.length(3)
    expect(preview.result.structuredContent.result.pages[0]).to.include('1801')
    const stock = preview.result.structuredContent.result.stock
    const order = await callTool('call', {
      action: 'submitOrder',
      parameters: { book: 201, quantity: 1 }
    })
    expect(order.error).to.equal(null)
    const after = await callTool('previewBook', { book: 201 })
    expect(after.result.structuredContent.result.stock).to.equal(stock - 1)
    // Restore the sample stock for other tests in this process.
    await cds.run(UPDATE('sap.capire.bookshop.Books', 201).with({ stock }))
  })

  it('returns an error for an unknown book and an empty preview for titles without excerpts', async () => {
    const { callTool } = mcpClient()
    expect((await callTool('previewBook', { book: -1 })).error).to.include('Book not found')
    expect(
      (await callTool('previewBook', { book: 271 })).result.structuredContent.result.pages
    ).to.deep.equal([])
  })

  it('returns inventory data with currencies for the replenishment planner', async () => {
    const { callTool } = mcpClient()
    const response = await callTool('inventoryDashboard')
    expect(response.error).to.equal(null)
    expect(response.result.structuredContent.result).to.have.length.greaterThan(0)
    expect(response.result.structuredContent.result[0]).to.include.keys(
      'stock',
      'price',
      'currency'
    )
  })
  it('does not list or serve an app whose action is unauthorized', async () => {
    const action = cds.services.CatalogService.actions.previewBook
    const original = action['@requires']
    action['@requires'] = 'mcp-app-test-role'
    try {
      const { mcp } = mcpClient()
      const tools = (await mcp('tools/list')).result.tools
      expect(tools.some((tool) => tool.name === 'previewBook')).to.equal(false)
      const resources = (await mcp('resources/list')).result.resources
      expect(resources.some((resource) => resource.uri.endsWith('/previewBook'))).to.equal(false)
      expect(
        (await mcp('resources/read', { uri: 'ui://cap-mcp/CatalogService/previewBook' })).error
      ).to.exist
    } finally {
      if (original === undefined) delete action['@requires']
      else action['@requires'] = original
    }
  })

  it('can disable all app metadata, resources, and additional tools', async () => {
    const original = cds.env.mcp.apps
    cds.env.mcp.apps = false
    try {
      const { mcp } = mcpClient()
      const tools = (await mcp('tools/list')).result.tools
      expect(tools.find((tool) => tool.name === 'query')._meta).to.equal(undefined)
      expect(tools.some((tool) => tool.name === 'previewBook')).to.equal(false)
      expect((await mcp('resources/read', { uri: 'ui://cap-mcp/query' })).error).to.exist
    } finally {
      if (original === undefined) delete cds.env.mcp.apps
      else cds.env.mcp.apps = original
    }
  })
})
