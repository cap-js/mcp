const cds = require('@sap/cds')
const test = cds.test(__dirname + '/../bookshop')
cds.env.mcp ??= {}
cds.env.mcp.format = 'cqn'
const { expect } = test
const mcpClient = require('./mcp-test-client')(test)

describe('@cds.api.ignore annotation', () => {
  describe('entities', () => {
    it('hides ignored entity from tools/list entity enum', async () => {
      const { mcp } = mcpClient('/mcp/api-ignore-test')
      const response = await mcp('tools/list')
      const queryTool = response.result.tools.find((t) => t.name === 'query')
      const entityEnum = queryTool.inputSchema.properties.entity.enum

      expect(entityEnum).to.include('BooksWithIgnored')
      expect(entityEnum).to.include('VisibleAuthors')
      expect(entityEnum).to.not.include('HiddenEntity')
    })

    it('hides ignored entity from describe output', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { content, error } = await callTool('describe')

      expect(error).to.be.null
      expect(content.entities).to.have.property('BooksWithIgnored')
      expect(content.entities).to.have.property('VisibleAuthors')
      expect(content.entities).to.not.have.property('HiddenEntity')
    })

    it('cannot query ignored entity', async () => {
      const { callTool, mcp } = mcpClient('/mcp/api-ignore-test')

      // First check what entities are in the tools/list
      const toolsResponse = await mcp('tools/list')
      const queryTool = toolsResponse.result.tools.find((t) => t.name === 'query')
      const entityEnum = queryTool.inputSchema.properties.entity.enum

      // HiddenEntity should not be in the enum
      expect(entityEnum).to.not.include('HiddenEntity')

      // Try to call query with the hidden entity
      // MCP SDK validates enum and returns an error
      const { error } = await callTool('query', { entity: 'HiddenEntity' })

      // Should get a validation error
      expect(error).to.exist
      expect(error).to.include('Invalid')
    })
  })

  describe('elements', () => {
    it('hides ignored elements from describe output', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { content, error } = await callTool('describe', { entities: ['BooksWithIgnored'] })

      expect(error).to.be.null
      const elements = content.entities.BooksWithIgnored.elements

      // Visible elements should be present
      expect(elements).to.have.property('ID')
      expect(elements).to.have.property('title')
      expect(elements).to.have.property('stock')

      // Ignored elements should not be present
      expect(elements).to.not.have.property('price')
      expect(elements).to.not.have.property('currency')
    })

    it('returns error when selecting ignored element', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { error } = await callTool('query', {
        entity: 'BooksWithIgnored',
        select: [{ ref: ['title'] }, { ref: ['price'] }] // price is @cds.api.ignore
      })

      expect(error).to.exist
      expect(error).to.include('Invalid select field')
      expect(error).to.include('price')
    })

    it('refuses ordering by an ignored element', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { error } = await callTool('query', {
        entity: 'BooksWithIgnored',
        select: [{ ref: ['ID'] }],
        orderBy: [{ ref: ['price'] }]
      })
      expect(error).to.match(/Invalid element reference: price/)
    })

    // CAP's default search covers String elements except ignored ones.
    it('does not search ignored elements', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const search = async (term) => {
        const { content, error } = await callTool('query', {
          entity: 'BooksWithIgnored',
          select: [{ ref: ['ID'] }],
          search: term
        })
        expect(error).to.be.null
        return content.data.length
      }
      expect(await search('Wuthering')).to.be.above(0) // title
      expect(await search('pseudonym')).to.equal(0) // only in the ignored descr
    })

    it('omits ignored elements when no select is given', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { content, error } = await callTool('query', { entity: 'BooksWithIgnored' })
      expect(error).to.be.null
      expect(content.data).to.not.be.empty
      for (const row of content.data) expect(row).to.have.all.keys('ID', 'title', 'stock')
    })

    it('allows selecting visible elements', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { content, error } = await callTool('query', {
        entity: 'BooksWithIgnored',
        select: [{ ref: ['ID'] }, { ref: ['title'] }, { ref: ['stock'] }]
      })

      expect(error).to.be.null
      expect(content.data).to.be.an('array')
    })
  })

  describe('actions', () => {
    it('hides ignored action from tools/list action enum', async () => {
      const { mcp } = mcpClient('/mcp/api-ignore-test')
      const response = await mcp('tools/list')
      const callActionTool = response.result.tools.find((t) => t.name === 'call')
      const actionEnum = callActionTool.inputSchema.properties.action.enum

      expect(actionEnum).to.include('visibleAction')
      expect(actionEnum).to.include('visibleFunction')
      expect(actionEnum).to.not.include('hiddenAction')
      expect(actionEnum).to.not.include('hiddenFunction')
    })

    it('hides ignored actions from describe output', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')
      const { content, error } = await callTool('describe')

      expect(error).to.be.null
      expect(content.actions).to.have.property('visibleAction')
      expect(content.actions).to.have.property('visibleFunction')
      expect(content.actions).to.not.have.property('hiddenAction')
      expect(content.actions).to.not.have.property('hiddenFunction')
    })

    it('cannot call ignored action', async () => {
      const { callTool } = mcpClient('/mcp/api-ignore-test')

      // Try to call the hidden action
      // MCP SDK validates enum and returns an error
      const { error } = await callTool('call', {
        action: 'hiddenAction',
        parameters: {}
      })

      // Should get a validation error
      expect(error).to.exist
      expect(error).to.include('Invalid')
    })
  })

  describe('elements in CQL format', () => {
    let previous
    beforeAll(() => {
      previous = cds.env.mcp.format
      cds.env.mcp.format = 'cql'
    })
    afterAll(() => {
      cds.env.mcp.format = previous
    })
    const cql = (q) => mcpClient('/mcp/api-ignore-test').callTool('query', { cql: q })

    for (const q of [
      'SELECT ID, price FROM BooksWithIgnored',
      'SELECT ID, currency_code FROM BooksWithIgnored',
      'SELECT ID FROM BooksWithIgnored WHERE price > 0',
      'SELECT ID FROM BooksWithIgnored ORDER BY price'
    ]) {
      it(`refuses ${q}`, async () => {
        const { error } = await cql(q)
        expect(error).to.match(/Invalid element reference/)
      })
    }

    it('allows only foreign keys of an ignored entity in paths', async () => {
      const { error } = await cql('SELECT ID, genre.name FROM BooksOfAuthors')
      expect(error).to.match(/only its foreign keys/)
      const { content, error: fk } = await cql('SELECT ID, genre.ID FROM BooksOfAuthors')
      expect(fk).to.be.null
      expect(content.data).to.not.be.empty
    })

    for (const q of [
      'SELECT ID, books { * } FROM AuthorsWithBooks',
      'SELECT ID, books.{ * } FROM AuthorsWithBooks'
    ]) {
      it(`omits ignored elements from the nested wildcard in ${q}`, async () => {
        const { content, error } = await cql(q)
        expect(error).to.be.null
        const text = JSON.stringify(content.data)
        expect(text).to.include('title')
        expect(text).to.not.include('price')
      })
    }

    for (const q of ['SELECT * FROM BooksWithIgnored', 'SELECT FROM BooksWithIgnored']) {
      it(`omits ignored elements from ${q}`, async () => {
        const { content, error } = await cql(q)
        expect(error).to.be.null
        expect(content.data).to.not.be.empty
        for (const row of content.data) expect(row).to.have.all.keys('ID', 'title', 'stock')
      })
    }
  })
})
