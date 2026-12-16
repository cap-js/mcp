const cds = require('@sap/cds')
const test = cds.test(__dirname + '/fixtures/cross-service')
const { expect } = test
const mcpClient = require('./mcp-test-client')(test)

/**
 * Query validation rules of the query tool.
 *
 * Fixture: ReaderService (requires Reader) exposes Notes and an admin-only
 * Categories entity. Notes.owner targets repro.Owners, which ReaderService
 * does not expose. AdminService (requires Admin) exposes Secrets, seeded with
 * TOP-SECRET-VALUE. All calls run as `reader`, who only has the Reader role,
 * so any response containing the secret is a cross-service leak.
 */

const SECRET = 'TOP-SECRET-VALUE'
const reader = () => mcpClient('/mcp/reader', 'reader:')

const useFormat = (format) => {
  let previous
  beforeAll(() => {
    cds.env.mcp ??= {}
    previous = cds.env.mcp.format
    cds.env.mcp.format = format
  })
  afterAll(() => {
    cds.env.mcp.format = previous
  })
}

const expectRefused = (res, pattern) => {
  expect(JSON.stringify(res.content ?? null)).to.not.include(SECRET)
  expect(res.error, `expected refusal, got ${JSON.stringify(res.content)}`).to.be.a('string')
  expect(res.error).to.not.include(SECRET)
  if (pattern) expect(res.error).to.match(pattern)
}

describe('Action access', () => {
  const actions = async (auth) => {
    const res = await mcpClient('/mcp/reader', auth).mcp('tools/list')
    const call = res.result?.tools?.find((t) => t.name === 'call')
    return call?.inputSchema?.properties?.action?.enum ?? []
  }

  it('lists an action only if @requires and @restrict both grant the user', async () => {
    expect(await actions('reader:')).to.not.include('adminReport')
    expect(await actions('admin:')).to.include('adminReport')
  })
})

describe('Query validation — CQL format', () => {
  useFormat('cql')
  const cql = (q) => reader().callTool('query', { cql: q })

  it('legitimate read of Notes still works', async () => {
    const { content, error } = await cql('SELECT ID, title FROM ReaderService.Notes ORDER BY ID')
    expect(error).to.be.null
    expect(content.data.map((n) => n.title)).to.deep.equal(['First note', 'Second note'])
  })

  it('legitimate read with a local name and an infix filter works', async () => {
    const { content, error } = await cql("SELECT ID, title FROM Notes[title = 'First note']")
    expect(error).to.be.null
    expect(content.data).to.deep.equal([{ ID: 1, title: 'First note' }])
  })

  describe('enum literals', () => {
    for (const [query, ids] of [
      ['SELECT ID FROM Notes WHERE status = #open', [1]],
      ['SELECT ID FROM Notes WHERE status in (#open, #closed) ORDER BY ID', [1, 2]],
      ['SELECT ID FROM Notes WHERE priority = #high', [1]],
      ['SELECT ID FROM Notes[status = #open]', [1]],
      ['SELECT ID FROM Notes WHERE (status = #open and priority = #high)', [1]]
    ]) {
      it(`executes ${query}`, async () => {
        const { content, error } = await cql(query)
        expect(error).to.be.null
        expect(content.data).to.deep.equal(ids.map((ID) => ({ ID })))
      })
    }

    it('reports unknown enum symbols', async () => {
      expectRefused(
        await cql('SELECT ID FROM Notes WHERE status = #missing'),
        /Unknown enum symbol/
      )
    })
  })

  describe('FROM target', () => {
    // The infix filter turns from.ref[0] into an object { id, where }.
    it('refuses another service entity with an infix filter', async () => {
      expectRefused(
        await cql('SELECT secret FROM AdminService.Secrets[ID=1]'),
        /cannot be resolved/
      )
    })

    it('refuses a db entity with an infix filter', async () => {
      expectRefused(await cql('SELECT secret FROM repro.Secrets[ID=1]'), /cannot be resolved/)
    })

    it('refuses another service entity without a filter', async () => {
      expectRefused(await cql('SELECT secret FROM AdminService.Secrets'))
    })

    it('refuses an exposed entity the user cannot read as request target', async () => {
      expectRefused(await cql('SELECT name FROM ReaderService.Categories'))
    })

    it('refuses an unexposed association in a FROM path', async () => {
      expectRefused(await cql('SELECT name FROM Notes:owner'), /not exposed/)
    })
  })

  describe('nested queries', () => {
    const variants = {
      'column subquery to a db entity':
        'SELECT (SELECT secret FROM repro.Secrets[ID=1]) as x FROM ReaderService.Notes',
      'column subquery to another service':
        'SELECT (SELECT secret FROM AdminService.Secrets[ID=1]) as x FROM ReaderService.Notes',
      'GROUP BY subquery':
        'SELECT title FROM ReaderService.Notes GROUP BY (SELECT secret FROM AdminService.Secrets)',
      'exists subquery in the FROM infix filter':
        'SELECT title FROM Notes[exists (SELECT 1 FROM AdminService.Secrets)]',
      'WHERE IN subquery':
        'SELECT title FROM Notes WHERE title in (SELECT secret FROM AdminService.Secrets[ID=1])',
      'ORDER BY subquery':
        'SELECT title FROM Notes ORDER BY (SELECT secret FROM AdminService.Secrets)',
      'HAVING subquery':
        'SELECT title FROM Notes GROUP BY title HAVING title = (SELECT secret FROM AdminService.Secrets)',
      'function argument subquery':
        'SELECT concat(title, (SELECT secret FROM AdminService.Secrets)) as x FROM Notes',
      'subquery in a path infix filter':
        'SELECT category[exists (SELECT 1 FROM AdminService.Secrets)].name FROM Notes',
      'subquery in an expand infix filter':
        'SELECT from Notes { ID, parent[exists (SELECT 1 FROM AdminService.Secrets)] { title } }',
      'subquery in a nested xpr':
        'SELECT title FROM Notes WHERE (ID = 1 and title in (SELECT secret FROM AdminService.Secrets))',
      'LIMIT subquery': 'SELECT title FROM Notes LIMIT (SELECT ID FROM AdminService.Secrets)',
      'OFFSET subquery':
        'SELECT title FROM Notes LIMIT 1 OFFSET (SELECT ID FROM AdminService.Secrets)',
      'subquery as FROM source': 'SELECT x FROM (SELECT secret as x FROM AdminService.Secrets)'
    }
    for (const [name, q] of Object.entries(variants)) {
      it(`refuses ${name}`, async () => {
        expectRefused(await cql(q), /Subqueries are not supported/)
      })
    }

    it('refuses a JOIN', async () => {
      expectRefused(
        await cql(
          'SELECT n.title FROM ReaderService.Notes as n INNER JOIN AdminService.Secrets as s ON n.ID = s.ID'
        ),
        /Joins are not supported/
      )
    })

    it('refuses a UNION', async () => {
      expectRefused(
        await cql('SELECT title FROM Notes UNION SELECT secret FROM AdminService.Secrets'),
        /Unions are not supported/
      )
    })

    it('refuses a UNION as FROM source', async () => {
      expectRefused(
        await cql(
          'SELECT title FROM (SELECT title FROM Notes UNION ALL SELECT secret FROM AdminService.Secrets)'
        ),
        /Unions are not supported|Subqueries are not supported/
      )
    })
  })

  describe('navigation', () => {
    // Restrictions apply to the request target only, so navigating into an
    // exposed but restricted entity is allowed — as with other CAP protocols.
    it('allows a column path into an exposed, @requires-restricted target', async () => {
      const { content, error } = await cql(
        'SELECT ID, category.name as category FROM Notes ORDER BY ID'
      )
      expect(error).to.be.null
      expect(content.data.map((n) => n.category)).to.deep.equal(['General', 'Internal'])
    })

    it('allows an exists predicate and infix filter on an exposed association', async () => {
      const { content, error } = await cql(
        "SELECT ID FROM Notes WHERE exists category[name = 'General']"
      )
      expect(error).to.be.null
      expect(content.data).to.deep.equal([{ ID: 1 }])
    })

    it('allows expanding an exposed target the user can read', async () => {
      const { content, error } = await cql(
        'SELECT from Notes { ID, parent { title } } WHERE ID = 2'
      )
      expect(error).to.be.null
      expect(content.data).to.deep.equal([{ ID: 2, parent: { title: 'First note' } }])
    })

    it('refuses expanding an exposed target the user cannot read', async () => {
      expectRefused(await cql('SELECT from Notes { ID, category { name } }'), /inaccessible/)
    })

    // Inline is equivalent to a path, and paths into restricted targets are readable
    // like over OData; only expand is guarded, as additional hardening.
    it('allows inlining an exposed target the user cannot read, like a path', async () => {
      const { content, error } = await cql(
        'SELECT from Notes { ID, category.{ name } } WHERE ID = 1'
      )
      expect(error).to.be.null
      expect(content.data).to.have.length(1)
      expect(Object.keys(content.data[0]).sort()).to.deep.equal(['ID', 'category_name'])
    })

    it('allows the foreign key of an unexposed association', async () => {
      const { content, error } = await cql(
        'SELECT ID, owner_ID, owner.ID as ownerID FROM Notes WHERE owner.ID = 100 ORDER BY ID'
      )
      expect(error).to.be.null
      expect(content.data).to.deep.equal([
        { ID: 1, owner_ID: 100, ownerID: 100 },
        { ID: 2, owner_ID: 100, ownerID: 100 }
      ])
    })

    for (const q of [
      'SELECT owner.name FROM Notes',
      "SELECT ID FROM Notes WHERE owner.email = 'olivia@example.com'",
      'SELECT ID FROM Notes ORDER BY owner.name',
      "SELECT ID FROM Notes WHERE exists owner[name = 'Olivia Owner']",
      'SELECT from Notes { ID, owner { name } }',
      'SELECT from Notes { ID, owner { * } }'
    ]) {
      it(`refuses non-key access through an unexposed association: ${q}`, async () => {
        expectRefused(await cql(q))
      })
    }

    it('refuses unknown elements', async () => {
      expectRefused(await cql('SELECT nope FROM Notes'), /Invalid element reference/)
    })

    // A column alias must not stand in for the association CAP actually follows.
    for (const q of [
      "SELECT from Notes { ID, category as owner } group by ID having owner.name like 'Oli%'",
      "SELECT from Notes as n { ID } group by ID having n.owner.name like 'Oli%'",
      'SELECT from Notes as n { ID } order by n.owner.name'
    ]) {
      it(`refuses an alias shadowing an unexposed association: ${q}`, async () => {
        expectRefused(await cql(q), /only its foreign keys/)
      })
    }

    it('refuses an entity whose @restrict denies the user despite @requires', async () => {
      expectRefused(await cql('SELECT ID FROM Restricted'), /cannot be resolved/)
    })
  })

  describe('limit and group by', () => {
    it('allows literal LIMIT and OFFSET', async () => {
      const { content, error } = await cql('SELECT ID FROM Notes ORDER BY ID LIMIT 1 OFFSET 1')
      expect(error).to.be.null
      expect(content.data).to.deep.equal([{ ID: 2 }])
    })

    it('refuses an expression as LIMIT', async () => {
      expectRefused(
        await cql('SELECT ID FROM Notes LIMIT 1+1'),
        /LIMIT and OFFSET must be non-negative integer literals/
      )
    })

    it('refuses a negative LIMIT or OFFSET', async () => {
      for (const q of ['SELECT ID FROM Notes LIMIT -1', 'SELECT ID FROM Notes LIMIT 1 OFFSET -1']) {
        expectRefused(await cql(q), /non-negative integer/)
      }
    })

    it('allows ORDER BY implicit column names', async () => {
      const { content, error } = await cql(
        'SELECT category_ID, count(*) FROM Notes GROUP BY category_ID ORDER BY count desc'
      )
      expect(error).to.be.null
      expect(content.data).to.have.lengthOf(2)
      const path = await cql('SELECT ID, parent.title FROM Notes ORDER BY parent_title')
      expect(path.error).to.be.null
    })

    it('allows GROUP BY an element and ORDER BY a column alias', async () => {
      const { content, error } = await cql(
        'SELECT title as t, count(*) as n FROM Notes GROUP BY title ORDER BY t'
      )
      expect(error).to.be.null
      expect(content.data).to.have.lengthOf(2)
    })
  })

  describe('aliases', () => {
    it('keeps normal subject aliases working', async () => {
      const { content, error } = await cql(
        'SELECT n.ID, n.title FROM ReaderService.Notes n WHERE n.ID = 1'
      )
      expect(error).to.be.null
      expect(content.data).to.deep.equal([{ ID: 1, title: 'First note' }])
    })

    it('refuses $-prefixed subject aliases', async () => {
      expectRefused(
        await cql('SELECT ID FROM Notes as $x'),
        /Aliases starting with '\$' are not supported/
      )
    })

    it('refuses $-prefixed column aliases', async () => {
      expectRefused(
        await cql('SELECT ID as $x FROM Notes'),
        /Aliases starting with '\$' are not supported/
      )
    })
  })

  describe('functions and pseudo variables', () => {
    for (const q of [
      "SELECT tolower(title) as t, toupper(title) as u, length(title) as l, concat(title, '!') as c FROM Notes",
      "SELECT ID FROM Notes WHERE contains(title, 'note') and startswith(title, 'F')",
      'SELECT count(*) as c, max(ID) as m FROM Notes',
      'SELECT ceil(ID) as c, floor(ID) as f, round(ID) as r FROM Notes',
      "SELECT case when ID > 1 then 'b' else 'a' end as k, cast(ID as String) as s FROM Notes",
      'SELECT TOLOWER(title) as t, COUNT(*) as c FROM Notes GROUP BY title'
    ]) {
      it(`allows ${q}`, async () => {
        const { error } = await cql(q)
        expect(error).to.be.null
      })
    }

    // Common value functions stay allowed for compatibility.
    for (const fn of [
      'coalesce(title, title)',
      'lower(title)',
      'upper(title)',
      'abs(ID)',
      'ceiling(ID)',
      'current_date'
    ]) {
      it(`allows ${fn}`, async () => {
        const { error } = await cql(`SELECT ${fn} as x FROM Notes`)
        expect(error).to.be.null
      })
    }

    it('refuses functions not in the allowlist', async () => {
      expectRefused(await cql('SELECT random() as x FROM Notes'), /not allowed/)
    })

    it('allows ORDER BY the implicit name of a path behind the subject alias', async () => {
      const { content, error } = await cql(
        'SELECT n.ID, n.category.name FROM Notes as n ORDER BY category_name desc'
      )
      expect(error).to.be.null
      expect(content.data).to.deep.equal([
        { ID: 2, category_name: 'Internal' },
        { ID: 1, category_name: 'General' }
      ])
    })

    it('keeps the spelling of unaliased functions as their column name', async () => {
      const { content, error } = await cql('SELECT COUNT(*) FROM Notes ORDER BY COUNT')
      expect(error).to.be.null
      expect(content.data).to.deep.equal([{ COUNT: 2 }])
    })

    it('allows $user.id and $now', async () => {
      const { error } = await cql('SELECT ID, $user.id as u, $now as n FROM Notes')
      expect(error).to.be.null
    })

    it('refuses other pseudo variables', async () => {
      for (const v of ['$user.tenant', '$user.locale']) {
        expectRefused(await cql(`SELECT ${v} as t FROM Notes`), /Supported are \$user.id/)
      }
    })

    it('still refuses database pseudo-columns', async () => {
      expectRefused(await cql('SELECT CURRENT_SCHEMA FROM Notes'), /pseudo-column/)
    })
  })
})

describe('Query validation — CQN format', () => {
  useFormat('cqn')
  const query = (args) => reader().callTool('query', args)
  const secretSubquery = {
    SELECT: { from: { ref: ['AdminService.Secrets'] }, columns: [{ ref: ['secret'] }] }
  }

  it('legitimate read of Notes still works', async () => {
    const { content, error } = await query({
      entity: 'Notes',
      select: [{ ref: ['ID'] }, { ref: ['title'] }]
    })
    expect(error).to.be.null
    expect(content.data).to.have.lengthOf(2)
  })

  for (const [name, args] of Object.entries({
    'column subquery': { select: [{ ...secretSubquery, as: 'x' }] },
    'where subquery': { where: [{ ref: ['title'] }, 'in', secretSubquery] },
    'groupBy subquery': { groupBy: [secretSubquery] },
    'having subquery': { having: [{ ref: ['title'] }, '=', secretSubquery] },
    'orderBy subquery': { orderBy: [secretSubquery] },
    'exists subquery in an infix filter': {
      where: ['exists', { ref: [{ id: 'category', where: ['exists', secretSubquery] }] }]
    }
  })) {
    it(`refuses ${name}`, async () => {
      expectRefused(await query({ entity: 'Notes', ...args }))
    })
  }

  it('allows a path into an exposed, restricted target', async () => {
    const { error } = await query({
      entity: 'Notes',
      select: [{ ref: ['ID'] }, { ref: ['category', 'name'] }]
    })
    expect(error).to.be.null
  })

  it('refuses expanding an exposed target the user cannot read', async () => {
    expectRefused(
      await query({
        entity: 'Notes',
        select: [{ ref: ['ID'] }, { ref: ['category'], expand: [{ ref: ['name'] }] }]
      }),
      /inaccessible/
    )
  })

  it('refuses non-key access through an unexposed association', async () => {
    expectRefused(
      await query({ entity: 'Notes', where: [{ ref: ['owner', 'name'] }, '=', { val: 'x' }] })
    )
  })

  it('allows the foreign key of an unexposed association', async () => {
    const { error } = await query({ entity: 'Notes', select: [{ ref: ['owner', 'ID'] }] })
    expect(error).to.be.null
  })

  it('refuses a function not in the allowlist', async () => {
    expectRefused(await query({ entity: 'Notes', select: [{ func: 'random', args: [] }] }))
  })

  it('refuses a column alias shadowing an unexposed association', async () => {
    expectRefused(
      await query({
        entity: 'Notes',
        select: [{ ref: ['ID'] }, { ref: ['category'], as: 'owner' }],
        groupBy: ['ID'],
        having: [{ ref: ['owner', 'name'] }, 'like', { val: 'Oli%' }]
      }),
      /only its foreign keys/
    )
  })

  it('allows ORDER BY an implicit column name', async () => {
    const { error } = await query({
      entity: 'Notes',
      select: [{ ref: ['category_ID'] }, { func: 'count', args: ['*'] }],
      groupBy: ['category_ID'],
      orderBy: [{ ref: ['count'] }]
    })
    expect(error).to.be.null
  })

  it('allows pseudo variables in select and where', async () => {
    const { content, error } = await query({
      entity: 'Notes',
      select: [{ ref: ['ID'] }, { ref: ['$now'], as: 'n' }, { ref: ['$user', 'id'], as: 'u' }],
      where: [
        { ref: ['$user', 'id'] },
        '=',
        { val: 'reader' },
        'and',
        { ref: ['$now'] },
        'is',
        'not null'
      ]
    })
    expect(error).to.be.null
    expect(content.data[0]).to.include({ u: 'reader' })
  })

  it('refuses unsupported pseudo variables in select and where', async () => {
    expectRefused(
      await query({ entity: 'Notes', select: [{ ref: ['$user', 'tenant'], as: 't' }] }),
      /Supported are \$user.id/
    )
    expectRefused(
      await query({
        entity: 'Notes',
        where: [{ ref: ['$user', 'tenant'] }, '=', { val: 't1' }]
      }),
      /Supported are \$user.id/
    )
  })
})
