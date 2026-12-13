const cds = require('@sap/cds')
const test = cds.test(__dirname + '/../bookshop')
cds.env.mcp ??= {}
cds.env.mcp.format = 'cql'

const { expect } = test
const mcpClient = require('./mcp-test-client')(test)

/**
 * Association paths must not reach entities the user can't read.
 *
 * CAP enforces @restrict only on a query's target entity, not on the targets
 * of association paths used in its columns, filters or ordering. So in
 * FullyRestrictedService, alice (admin) may read Books but not Authors
 * (editor only), yet without these checks every query below returned Author
 * data through Books.author.
 */
describe('Association path access control (CQL mode)', () => {
  const restricted = () => mcpClient('/mcp/fully-restricted', 'alice:')

  const expectBlocked = async (cql, client = restricted()) => {
    const { content, error } = await client.callTool('query', { cql })
    expect(error, `LEAK: ${JSON.stringify(content)}`).to.not.be.null
    expect(error).to.match(/not accessible|inaccessible|restricted|cannot be resolved/i)
  }

  const expectRows = async (cql, client) => {
    const { content, error } = await client.callTool('query', { cql })
    expect(error).to.be.null
    expect(content.data.length).to.be.greaterThan(0)
    return content.data
  }

  describe('blocks paths to a restricted entity', () => {
    const B = 'FullyRestrictedService.Books'

    it('in columns', () => expectBlocked(`SELECT ID, author.name, author.dateOfBirth FROM ${B}`))
    it('in where', () => expectBlocked(`SELECT ID FROM ${B} WHERE author.name like 'E%'`))
    it('in order by', () => expectBlocked(`SELECT ID FROM ${B} ORDER BY author.name`))
    it('in group by', () => expectBlocked(`SELECT count(*) as n FROM ${B} GROUP BY author.name`))
    it('in having', () =>
      expectBlocked(`SELECT ID FROM ${B} GROUP BY ID HAVING max(author.name) > ''`))
    it('in exists with infix filter', () =>
      expectBlocked(`SELECT ID FROM ${B} WHERE exists author[name like 'E%']`))
    it('in a FROM infix filter', () => expectBlocked(`SELECT ID FROM ${B}[author.name like 'E%']`))
    it('in a nested exists inside a FROM infix filter', () =>
      expectBlocked(`SELECT ID FROM ${B}[exists author[name like 'E%']]`))
    it('as a filtered path column', () =>
      expectBlocked(`SELECT ID, author[name like 'E%'].name as n FROM ${B}`))
    it('as an inline', () => expectBlocked(`SELECT ID, author.{ name } FROM ${B}`))
    it('behind a FROM alias', () => expectBlocked(`SELECT b.ID, b.author.name FROM ${B} as b`))
    it('inside a function', () => expectBlocked(`SELECT ID, upper(author.name) as n FROM ${B}`))
    it('inside case', () =>
      expectBlocked(`SELECT ID, case when author.name like 'E%' then 1 else 0 end as e FROM ${B}`))
    it('inside a where subselect', () =>
      expectBlocked(
        `SELECT ID FROM ${B} WHERE ID in (SELECT ID FROM ${B} WHERE author.name like 'E%')`
      ))
    it('inside a correlated column subselect', () =>
      expectBlocked(
        `SELECT b.ID, (SELECT x.author.name FROM ${B} as x WHERE x.ID = b.ID) as n FROM ${B} as b`
      ))
    it('inside a correlated exists subselect', () =>
      expectBlocked(
        `SELECT b.ID FROM ${B} as b WHERE exists (SELECT 1 FROM ${B} as x WHERE x.ID = b.ID and x.author.name like 'E%')`
      ))
    it('through a derived table', () =>
      expectBlocked(`SELECT x.author.name FROM (SELECT author FROM ${B}) as x`))
  })

  describe('blocks paths through @cds.api.ignore elements', () => {
    const client = () => mcpClient('/mcp/api-ignore-test')

    it('to an unlisted entity', () =>
      expectBlocked('SELECT currency.symbol FROM ApiIgnoreTestService.BooksWithIgnored', client()))
    it('to an ignored scalar element', () =>
      expectBlocked('SELECT ID, price FROM ApiIgnoreTestService.BooksWithIgnored', client()))
  })

  it('rejects references that cannot be resolved', async () => {
    const { error } = await mcpClient().callTool('query', {
      cql: 'SELECT ID, genre.nosuchfield FROM CatalogService.Books'
    })
    expect(error).to.match(/cannot be resolved/)
  })

  // Failing closed must not break queries that only navigate readable entities
  describe('allows paths between readable entities', () => {
    const admin = () => mcpClient('/mcp/admin', 'alice:')
    const catalog = () => mcpClient()

    it('in columns and where', async () => {
      const data = await expectRows(
        "SELECT title, author.name FROM AdminService.Books WHERE author.name like 'E%'",
        admin()
      )
      expect(data[0]).to.have.property('author_name')
    })

    it('behind a FROM alias', () =>
      expectRows('SELECT b.title, b.author.name as author FROM AdminService.Books as b', admin()))

    it('in exists with infix filter', () =>
      expectRows('SELECT name FROM AdminService.Authors WHERE exists books[stock > 0]', admin()))

    it('in a correlated subselect', () =>
      expectRows(
        'SELECT a.name, (SELECT count(*) as c FROM AdminService.Books as x WHERE x.author.ID = a.ID) as n FROM AdminService.Authors as a',
        admin()
      ))

    it('to an autoexposed entity the user may read', () =>
      expectRows(
        "SELECT title, genre.name FROM CatalogService.Books[genre.name = 'Drama']",
        catalog()
      ))

    it('with own elements in a FROM infix filter', () =>
      expectRows('SELECT ID FROM CatalogService.Books[stock > 0]', catalog()))

    it('ordered by a column alias', () =>
      expectRows(
        'SELECT genre_ID, count(*) as cnt FROM CatalogService.Books GROUP BY genre_ID ORDER BY cnt desc',
        catalog()
      ))

    it('with $now and $user', () =>
      expectRows(
        'SELECT ID FROM CatalogService.Books WHERE createdAt < $now and $user.id is not null',
        catalog()
      ))
  })

  // CAP applies a @restrict `where` only to the query's target. AuthTestService.InstanceAuthors
  // grants bob (authenticated) READ on ID = 101 only and alice (admin) READ on all rows.
  describe('blocks paths to an entity with an instance-filtered grant', () => {
    const bob = () => mcpClient('/mcp/auth-test', 'bob:')
    const B = 'AuthTestService.InstanceBooks'

    it('in columns', () => expectBlocked(`SELECT ID, author.name FROM ${B}`, bob()))
    it('in where', () => expectBlocked(`SELECT ID FROM ${B} WHERE author.ID = 150`, bob()))
    it('in exists with infix filter', () =>
      expectBlocked(`SELECT ID FROM ${B} WHERE exists author[ID = 150]`, bob()))
    it('as an expand', () => expectBlocked(`SELECT ID, author { name } FROM ${B}`, bob()))
    it('as an inline', () => expectBlocked(`SELECT ID, author.{ name } FROM ${B}`, bob()))

    it('while CAP still filters the entity as the query target', async () => {
      const data = await expectRows('SELECT ID FROM AuthTestService.InstanceAuthors', bob())
      expect(data.map((row) => row.ID)).to.deep.equal([101])
    })

    it('but allows them for a user with an unconditional grant', async () => {
      const data = await expectRows(
        `SELECT ID, author.name FROM ${B}`,
        mcpClient('/mcp/auth-test', 'alice:')
      )
      expect(new Set(data.map((row) => row.author_name)).size).to.be.greaterThan(1)
    })
  })

  // CAP applies the instance filter only to the outermost query's own target: not to the
  // sources of subqueries, derived tables and joins, nor to the head or intermediate
  // entities of a FROM path. bob may read InstanceAuthors 101 only; book 207 is by 107.
  describe('blocks instance-filtered entities outside the query target', () => {
    const bob = () => mcpClient('/mcp/auth-test', 'bob:')
    const alice = () => mcpClient('/mcp/auth-test', 'alice:')
    const B = 'AuthTestService.InstanceBooks'
    const A = 'AuthTestService.InstanceAuthors'
    const ids = (data) => data.map((row) => row.ID).sort()

    describe('as the source of a subquery', () => {
      const leaks = {
        'in where': `SELECT ID FROM ${B} WHERE author_ID in (SELECT ID FROM ${A})`,
        'in exists': `SELECT ID FROM ${B} as b WHERE exists (SELECT 1 FROM ${A} as a WHERE a.ID = b.author_ID)`,
        'in a column': `SELECT ID, (SELECT max(name) as n FROM ${A} as a WHERE a.ID = b.author_ID) as n FROM ${B} as b`,
        'in a derived table': `SELECT ID FROM (SELECT ID FROM ${A}) as x`,
        'in a union arm': `SELECT ID FROM ${B} WHERE author_ID in (SELECT ID FROM ${B} union SELECT ID FROM ${A})`,
        'in a join inside a subquery': `SELECT ID FROM ${B} WHERE ID in (SELECT b.ID FROM ${B} as b join ${A} as a on a.ID = b.author_ID WHERE a.name like '%Allen%')`,
        'as the head of a FROM path': `SELECT ID FROM ${B} WHERE ID in (SELECT ID FROM ${A}:books)`
      }
      for (const [where, cql] of Object.entries(leaks)) {
        it(where, () => expectBlocked(cql, bob()))
      }

      it('but allows them for a user with an unconditional grant', async () => {
        const data = await expectRows(leaks['in where'], alice())
        expect(ids(data)).to.deep.equal([201, 207, 251, 252, 271])
        expect(ids(await expectRows(leaks['in a join inside a subquery'], alice()))).to.deep.equal([
          251, 252
        ])
      })

      it('and still allows subqueries on entities readable without a filter', async () => {
        const data = await expectRows(
          `SELECT ID FROM ${B} WHERE ID in (SELECT b.ID FROM ${B} as b join ${B} as c on c.ID = b.ID WHERE c.ID < 210)`,
          bob()
        )
        expect(ids(data)).to.deep.equal([201, 207])
      })
    })

    it('as a join source, and rejects outermost joins cleanly', async () => {
      const cql = `SELECT a.ID FROM ${B} as b join ${A} as a on a.ID = b.author_ID`
      await expectBlocked(cql, bob())
      // CAP's service layer can't run an outermost join; it must not surface as a TypeError
      const { error } = await alice().callTool('query', { cql })
      expect(error).to.match(/JOIN and UNION are not supported/)
    })

    it('behind a $-prefixed alias', async () => {
      for (const cql of [
        `SELECT ID, ![$b].author.name as n FROM ${B} as ![$b]`,
        `SELECT ID FROM ${B} as ![$user] WHERE ![$user].ID = 201`
      ]) {
        const { content, error } = await bob().callTool('query', { cql })
        expect(error, `LEAK: ${JSON.stringify(content)}`).to.match(/Alias '\$\w+' is not allowed/)
      }
      // Real session variables and ordinary aliases keep working
      const data = await expectRows(
        `SELECT b.ID FROM ${B} as b WHERE $user.id is not null and $now is not null and b.ID = 201`,
        bob()
      )
      expect(ids(data)).to.deep.equal([201])
    })

    describe('in a FROM path', () => {
      it('as an intermediate entity', async () => {
        const cql = `SELECT ID FROM ${B}[ID=207]:author.books`
        await expectBlocked(cql, bob())
        expect(ids(await expectRows(cql, alice()))).to.deep.equal([207])
      })

      it('as the head', () => expectBlocked(`SELECT ID FROM ${A}:books`, bob()))

      it('but leaves the final target to the instance filter', async () => {
        expect(ids(await expectRows(`SELECT ID FROM ${B}:author`, bob()))).to.deep.equal([101])
      })
    })
  })

  describe('limits query complexity', () => {
    const B = 'CatalogService.Books'
    const nested = (n) =>
      Array.from({ length: n }).reduce(
        (inner) => `SELECT ID FROM ${B} WHERE ID in (${inner})`,
        `SELECT ID FROM ${B}`
      )

    it('rejects more than 32 nested queries', async () => {
      const { error } = await mcpClient().callTool('query', { cql: nested(40) })
      expect(error).to.match(/too complex/)
    })

    it('allows moderately nested queries', () => expectRows(nested(10), mcpClient()))
  })
})
