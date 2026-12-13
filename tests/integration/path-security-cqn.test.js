const cds = require('@sap/cds')
const test = cds.test(__dirname + '/../bookshop')
cds.env.mcp ??= {}
cds.env.mcp.format = 'cqn'

const { expect } = test
const mcpClient = require('./mcp-test-client')(test)

/**
 * CQN-mode counterpart of path-security.test.js: alice (admin) may read
 * FullyRestrictedService.Books but not Authors (editor only), so no path
 * through Books.author may return Author data.
 */
describe('Association path access control (CQN mode)', () => {
  const query = (args, client = mcpClient('/mcp/fully-restricted', 'alice:')) =>
    client.callTool('query', { entity: 'Books', ...args })

  const expectBlocked = async (args) => {
    const { content, error } = await query(args)
    expect(error, `LEAK: ${JSON.stringify(content)}`).to.not.be.null
    expect(error).to.match(/not accessible|inaccessible|restricted/i)
  }

  const authorName = { ref: ['author', 'name'] }

  it('blocks a path in select', () => expectBlocked({ select: [{ ref: ['ID'] }, authorName] }))

  it('blocks a path in where', () =>
    expectBlocked({ select: [{ ref: ['ID'] }], where: [authorName, 'like', { val: 'E%' }] }))

  it('blocks a path in orderBy', () =>
    expectBlocked({ select: [{ ref: ['ID'] }], orderBy: [authorName] }))

  it('blocks a path in groupBy', () =>
    expectBlocked({
      select: [{ ref: ['ID'] }],
      groupBy: ['ID', 'author.name']
    }))

  it('blocks a path in having', () =>
    expectBlocked({
      select: [{ ref: ['ID'] }],
      groupBy: ['ID'],
      having: [authorName, '>', { val: '' }]
    }))

  it('blocks exists with an infix filter', () =>
    expectBlocked({
      select: [{ ref: ['ID'] }],
      where: [
        'exists',
        { ref: [{ id: 'author', where: [{ ref: ['name'] }, 'like', { val: 'E%' }] }] }
      ]
    }))

  it('blocks a filtered path in select', () =>
    expectBlocked({
      select: [
        { ref: ['ID'] },
        { ref: [{ id: 'author', where: [{ ref: ['name'] }, 'like', { val: 'E%' }] }, 'name'] }
      ]
    }))

  it('blocks an inline', () =>
    expectBlocked({ select: [{ ref: ['ID'] }, { ref: ['author'], inline: [{ ref: ['name'] }] }] }))

  it('allows a path between readable entities', async () => {
    const { content, error } = await query(
      { select: [{ ref: ['title'] }, authorName], limit: 3 },
      mcpClient('/mcp/admin', 'alice:')
    )
    expect(error).to.be.null
    expect(content.data.length).to.be.greaterThan(0)
  })

  // AuthTestService.InstanceAuthors grants bob (authenticated) READ on ID = 101 only,
  // which CAP enforces when it is the query target but not on paths into it.
  describe('with an instance-filtered grant on the target', () => {
    const bob = () => mcpClient('/mcp/auth-test', 'bob:')
    const books = (args) => query({ entity: 'InstanceBooks', ...args }, bob())
    const expectBlockedFor = async (args) => {
      const { content, error } = await books(args)
      expect(error, `LEAK: ${JSON.stringify(content)}`).to.not.be.null
      expect(error).to.match(/not accessible|inaccessible|restricted/i)
    }

    it('blocks a path in select', () => expectBlockedFor({ select: [{ ref: ['ID'] }, authorName] }))

    it('blocks a path in where', () =>
      expectBlockedFor({
        select: [{ ref: ['ID'] }],
        where: [{ ref: ['author', 'ID'] }, '=', { val: 150 }]
      }))

    it('blocks exists with an infix filter', () =>
      expectBlockedFor({
        select: [{ ref: ['ID'] }],
        where: ['exists', { ref: [{ id: 'author', where: [{ ref: ['ID'] }, '=', { val: 150 }] }] }]
      }))

    it('blocks an expand', () =>
      expectBlockedFor({
        select: [{ ref: ['ID'] }, { ref: ['author'], expand: [{ ref: ['name'] }] }]
      }))

    it('blocks an inline', () =>
      expectBlockedFor({
        select: [{ ref: ['ID'] }, { ref: ['author'], inline: [{ ref: ['name'] }] }]
      }))

    it('still lets CAP filter the entity as the query target', async () => {
      const { content, error } = await query(
        { entity: 'InstanceAuthors', select: [{ ref: ['ID'] }] },
        bob()
      )
      expect(error).to.be.null
      expect(content.data.map((row) => row.ID)).to.deep.equal([101])
    })

    // InstanceBooks.author has @Common.Text: author.name, which CAP turns into
    // @cds.search.author.name, so a search on books also matches author names.
    describe('search', () => {
      const search = { select: [{ ref: ['ID'] }], search: 'Allen' }

      it('is blocked when a searchable path reaches the entity', async () => {
        const { content, error } = await books(search)
        expect(error, `LEAK: ${JSON.stringify(content)}`).to.not.be.null
        expect(error).to.match(
          /searchable path 'author.name' reaches an entity that is not accessible/
        )
      })

      it('is allowed for a user with an unconditional grant', async () => {
        const { content, error } = await query(
          { entity: 'InstanceBooks', ...search },
          mcpClient('/mcp/auth-test', 'alice:')
        )
        expect(error).to.be.null
        expect(content.data.map((row) => row.ID).sort()).to.deep.equal([251, 252])
      })

      it('still works on own elements of an instance-filtered target', async () => {
        const { content, error } = await query(
          { entity: 'InstanceAuthors', select: [{ ref: ['ID'] }], search: 'Brontë' },
          bob()
        )
        expect(error).to.be.null
        expect(content.data.map((row) => row.ID)).to.deep.equal([101])
      })
    })

    it('allows paths for a user with an unconditional grant', async () => {
      const { content, error } = await query(
        { entity: 'InstanceBooks', select: [{ ref: ['ID'] }, authorName] },
        mcpClient('/mcp/auth-test', 'alice:')
      )
      expect(error).to.be.null
      expect(content.data.length).to.be.greaterThan(1)
    })
  })
})
