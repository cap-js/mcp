const cds = require('@sap/cds')
const { validateCqnTargets } = require('../../lib/utils/validate-targets')

const ALLOWED = ['Books', 'Genres', 'Authors']
const SERVICE = 'CatalogService'
const SUBQUERY = {
  valid: false,
  reason: 'unsupported',
  message: expect.stringMatching(/^Subqueries are not supported\./)
}
const JOIN = {
  valid: false,
  reason: 'unsupported',
  message: expect.stringMatching(/^Joins are not supported\./)
}
const UNION = {
  valid: false,
  reason: 'unsupported',
  message: expect.stringMatching(/^Unions are not supported\./)
}

describe('validateCqnTargets', () => {
  let bookshop
  beforeAll(async () => {
    const csn = await cds.load(__dirname + '/../bookshop/srv')
    bookshop = cds.linked(cds.compile.for.nodejs(csn)).definitions
  })
  const run = (cqn) =>
    validateCqnTargets(cqn, {
      allowedEntities: ALLOWED,
      serviceName: SERVICE,
      definitions: bookshop
    })

  it('refuses every query without a model', () => {
    const cqn = { SELECT: { from: { ref: ['Books'] } } }
    expect(validateCqnTargets(cqn, { allowedEntities: ALLOWED, serviceName: SERVICE })).toEqual({
      valid: false,
      reason: 'unsupported',
      message: 'Query validation requires the service model.'
    })
  })

  describe('FROM — simple ref', () => {
    it('allows entity in service (local name)', () => {
      const cqn = { SELECT: { from: { ref: ['Books'] } } }
      expect(run(cqn)).toEqual({ valid: true })
    })

    it('allows entity in service (qualified name)', () => {
      const cqn = { SELECT: { from: { ref: ['CatalogService.Books'] } } }
      expect(run(cqn)).toEqual({ valid: true })
    })

    it('rejects entity from another service', () => {
      const cqn = { SELECT: { from: { ref: ['AdminService.Users'] } } }
      const result = run(cqn)
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('AdminService.Users')
    })

    it('rejects entity from another service with an infix filter', () => {
      const cqn = { SELECT: { from: { ref: [{ id: 'AdminService.Users', where: [{ val: 1 }] }] } } }
      const result = run(cqn)
      expect(result).toEqual({ valid: false, entity: 'AdminService.Users' })
    })

    it('rejects raw DB entity', () => {
      const cqn = { SELECT: { from: { ref: ['sap.capire.bookshop.Authors'] } } }
      const result = run(cqn)
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('sap.capire.bookshop.Authors')
    })
  })

  describe('FROM — JOIN', () => {
    it('rejects JOIN even with both entities in service', () => {
      const cqn = {
        SELECT: {
          from: {
            join: 'inner',
            args: [
              { ref: ['CatalogService.Books'], as: 'b' },
              { ref: ['CatalogService.Genres'], as: 'g' }
            ],
            on: [{ ref: ['b', 'genre_ID'] }, '=', { ref: ['g', 'ID'] }]
          }
        }
      }
      expect(run(cqn)).toMatchObject(JOIN)
    })

    it('rejects JOIN when one entity is from another service', () => {
      const cqn = {
        SELECT: {
          from: {
            join: 'inner',
            args: [
              { ref: ['CatalogService.Books'], as: 'b' },
              { ref: ['AdminService.Authors'], as: 'a' }
            ],
            on: [{ ref: ['b', 'author_ID'] }, '=', { ref: ['a', 'ID'] }]
          }
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(JOIN)
    })

    it('rejects LEFT JOIN with external entity', () => {
      const cqn = {
        SELECT: {
          from: {
            join: 'left',
            args: [
              { ref: ['Books'], as: 'b' },
              { ref: ['OtherService.Stuff'], as: 's' }
            ],
            on: [{ ref: ['b', 'ID'] }, '=', { ref: ['s', 'ID'] }]
          }
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(JOIN)
    })
  })

  describe('FROM — UNION / SET', () => {
    it('rejects UNION even of same-service entities', () => {
      const cqn = {
        SELECT: {
          from: {
            SET: {
              op: 'union',
              all: true,
              args: [
                { SELECT: { from: { ref: ['CatalogService.Books'] }, columns: [{ ref: ['ID'] }] } },
                { SELECT: { from: { ref: ['CatalogService.Genres'] }, columns: [{ ref: ['ID'] }] } }
              ]
            }
          }
        }
      }
      expect(run(cqn)).toMatchObject(UNION)
    })

    it('rejects UNION with external entity', () => {
      const cqn = {
        SELECT: {
          from: {
            SET: {
              op: 'union',
              all: true,
              args: [
                { SELECT: { from: { ref: ['CatalogService.Books'] }, columns: [{ ref: ['ID'] }] } },
                { SELECT: { from: { ref: ['AdminService.Authors'] }, columns: [{ ref: ['ID'] }] } }
              ]
            }
          }
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(UNION)
    })
  })

  describe('WHERE — subselect', () => {
    it('rejects subselect even from same service', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['CatalogService.Books'] },
          where: [
            { ref: ['genre_ID'] },
            'in',
            { SELECT: { from: { ref: ['CatalogService.Genres'] }, columns: [{ ref: ['ID'] }] } }
          ]
        }
      }
      expect(run(cqn)).toMatchObject(SUBQUERY)
    })

    it('rejects subselect from another service', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['CatalogService.Books'] },
          where: [
            { ref: ['authorID'] },
            'in',
            { SELECT: { from: { ref: ['AdminService.Authors'] }, columns: [{ ref: ['ID'] }] } }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })

    it('rejects deeply nested subselect', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          where: [
            { ref: ['ID'] },
            'in',
            {
              SELECT: {
                from: { ref: ['Genres'] },
                where: [
                  { ref: ['ID'] },
                  'in',
                  { SELECT: { from: { ref: ['Evil.Service.Hack'] }, columns: [{ ref: ['ID'] }] } }
                ]
              }
            }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })
  })

  describe('columns — subselect and expand', () => {
    it('rejects subselect in columns', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          columns: [
            { ref: ['ID'] },
            { SELECT: { from: { ref: ['OtherService.Secret'] }, columns: [{ ref: ['data'] }] } }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })

    it('allows expand with no subselect', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          columns: [
            { ref: ['ID'] },
            { ref: ['genre'], expand: [{ ref: ['name'] }, { ref: ['ID'] }] }
          ]
        }
      }
      expect(run(cqn)).toEqual({ valid: true })
    })

    it('rejects subselect nested in expand', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          columns: [
            {
              ref: ['genre'],
              expand: [
                { ref: ['name'] },
                { SELECT: { from: { ref: ['Hacker.Entity'] }, columns: [{ ref: ['x'] }] } }
              ]
            }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })

    it('rejects deeply nested expand with subselect', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          columns: [
            {
              ref: ['genre'],
              expand: [
                {
                  ref: ['children'],
                  expand: [{ SELECT: { from: { ref: ['Evil.Deep'] }, columns: [{ ref: ['x'] }] } }]
                }
              ]
            }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })
  })

  describe('having — subselect', () => {
    it('rejects subselect in having', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          having: [
            { func: 'count', args: ['*'] },
            '>',
            { SELECT: { from: { ref: ['Other.Counts'] }, columns: [{ ref: ['n'] }] } }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })
  })

  describe('xpr — nested expressions', () => {
    it('rejects subselect inside xpr in where', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          where: [
            {
              xpr: [
                { ref: ['ID'] },
                'in',
                { SELECT: { from: { ref: ['Bad.Entity'] }, columns: [{ ref: ['ID'] }] } }
              ]
            }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })
  })

  describe('function args', () => {
    it('rejects subselect in function args', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          columns: [
            {
              func: 'concat',
              args: [
                { ref: ['title'] },
                { SELECT: { from: { ref: ['Ext.Defaults'] }, columns: [{ ref: ['val'] }] } }
              ]
            }
          ]
        }
      }
      const result = run(cqn)
      expect(result).toMatchObject(SUBQUERY)
    })
  })

  describe('with a service model', () => {
    // Reader-only view of the cross-service fixture: Notes is readable, the
    // exposed Categories entity is not; Notes.owner targets an unexposed entity.
    let definitions
    beforeAll(async () => {
      const csn = await cds.load(__dirname + '/fixtures/cross-service/srv/services.cds')
      definitions = cds.linked(cds.compile.for.nodejs(csn)).definitions
    })

    const check = (q) =>
      validateCqnTargets(typeof q === 'string' ? cds.parse.cql(q) : q, {
        allowedEntities: new Set(['Notes']),
        serviceName: 'ReaderService',
        definitions
      })
    const secrets = {
      SELECT: { from: { ref: ['AdminService.Secrets'] }, columns: [{ ref: ['secret'] }] }
    }
    const notes = (props) => ({ SELECT: { from: { ref: ['ReaderService.Notes'] }, ...props } })

    it('allows a plain read', () => {
      expect(check('SELECT ID, title FROM ReaderService.Notes')).toEqual({ valid: true })
    })

    it.each([
      ['FROM infix filter on a db entity', 'SELECT secret FROM repro.Secrets[ID=1]'],
      ['FROM infix filter on another service', 'SELECT secret FROM AdminService.Secrets[ID=1]']
    ])('rejects %s', (_, q) => {
      expect(check(q)).toMatchObject({ valid: false, entity: expect.stringContaining('Secrets') })
    })

    it.each([
      ['column', notes({ columns: [{ ...secrets, as: 'x' }] })],
      ['where', notes({ where: [{ ref: ['title'] }, 'in', secrets] })],
      ['having', notes({ having: [{ ref: ['title'] }, '=', secrets] })],
      ['groupBy', notes({ groupBy: [secrets] })],
      ['orderBy', notes({ orderBy: [secrets] })],
      ['limit rows', notes({ limit: { rows: secrets } })],
      ['limit offset', notes({ limit: { rows: { val: 1 }, offset: secrets } })],
      [
        'function args',
        notes({ columns: [{ func: 'concat', args: [{ ref: ['title'] }, secrets] }] })
      ],
      ['xpr', notes({ where: [{ xpr: [{ ref: ['title'] }, 'in', secrets] }] })],
      ['list', notes({ where: [{ ref: ['title'] }, 'in', { list: [secrets] }] })],
      [
        'FROM infix filter',
        { SELECT: { from: { ref: [{ id: 'Notes', where: ['exists', secrets] }] } } }
      ],
      [
        'path infix filter',
        notes({ columns: [{ ref: [{ id: 'category', where: ['exists', secrets] }, 'name'] }] })
      ],
      [
        'last path infix filter',
        notes({ where: ['exists', { ref: [{ id: 'parent', where: ['exists', secrets] }] }] })
      ],
      ['expand', notes({ columns: [{ ref: ['parent'], expand: [{ ...secrets, as: 'x' }] }] })],
      [
        'expand where',
        notes({ columns: [{ ref: ['parent'], expand: ['*'], where: ['exists', secrets] }] })
      ],
      ['FROM', { SELECT: { from: secrets } }],
      [
        'CQL column',
        'SELECT (SELECT secret FROM AdminService.Secrets[ID=1]) as x FROM ReaderService.Notes'
      ],
      [
        'CQL group by',
        'SELECT title FROM ReaderService.Notes GROUP BY (SELECT secret FROM AdminService.Secrets)'
      ],
      [
        'CQL FROM infix exists',
        'SELECT title FROM Notes[exists (SELECT 1 FROM AdminService.Secrets)]'
      ],
      [
        'CQL where in',
        'SELECT title FROM Notes WHERE title in (SELECT secret FROM AdminService.Secrets[ID=1])'
      ]
    ])('rejects a subquery in %s', (_, q) => {
      expect(check(q)).toEqual(SUBQUERY)
    })

    it('rejects nesting beyond the depth cap', () => {
      let xpr = [{ ref: ['ID'] }, '=', { val: 1 }]
      for (let i = 0; i < 100; i++) xpr = [{ xpr }]
      expect(check(notes({ where: xpr }))).toMatchObject({
        message: expect.stringMatching(/maximum depth/)
      })
    })

    it('rejects unknown expression tokens', () => {
      const result = check(notes({ where: [{ ref: ['ID'] }, '= 1; drop table x', { val: 1 }] }))
      expect(result).toMatchObject({ message: expect.stringMatching(/Invalid expression token/) })
    })

    it('accepts compound operator tokens of the structured format', () => {
      expect(check(notes({ where: [{ ref: ['title'] }, 'is', 'not null'] }))).toEqual({
        valid: true
      })
    })

    it('rejects non-literal limits', () => {
      expect(check('SELECT ID FROM Notes LIMIT 1+1')).toMatchObject({
        message: 'LIMIT and OFFSET must be non-negative integer literals.'
      })
    })

    it('allows navigation into an exposed, restricted target', () => {
      expect(check('SELECT category.name FROM Notes WHERE exists category[name > 1]')).toEqual({
        valid: true
      })
    })

    it('rejects expand into an exposed, restricted target', () => {
      expect(check('SELECT from Notes { category { name } }')).toEqual({
        valid: false,
        entity: 'category',
        reason: 'expand-not-allowed'
      })
    })

    it('allows inline into an exposed, restricted target, like a path', () => {
      expect(check('SELECT from Notes { category.{ name } }')).toEqual({ valid: true })
    })

    it('allows only foreign keys of an unexposed association', () => {
      expect(check('SELECT owner.ID, owner_ID, owner FROM Notes')).toEqual({ valid: true })
      expect(check('SELECT owner.name FROM Notes')).toMatchObject({
        message: expect.stringMatching(/'owner' targets an entity not exposed/)
      })
      expect(check('SELECT ID FROM Notes:owner')).toMatchObject({
        message: expect.stringMatching(/not exposed/)
      })
    })

    it('rejects $-prefixed aliases', () => {
      for (const q of ['SELECT ID FROM Notes as $x', 'SELECT ID as $x FROM Notes']) {
        expect(check(q)).toMatchObject({
          message: expect.stringMatching(/Aliases starting with '\$'/)
        })
      }
    })

    it('resolves subject and column aliases', () => {
      expect(check('SELECT n.title as t FROM Notes as n WHERE n.ID = 1 ORDER BY t')).toEqual({
        valid: true
      })
    })

    it('rejects references that do not resolve', () => {
      expect(check('SELECT toString FROM Notes')).toMatchObject({
        message: expect.stringMatching(/Invalid element/)
      })
      expect(check('SELECT ID FROM Notes ORDER BY t')).toMatchObject({
        message: expect.stringMatching(/Invalid element/)
      })
    })

    // CAP resolves the first segment of a path as an element, so a column alias must not
    // stand in for it: here `owner` would be checked as Categories but read from Owners.
    it.each([
      "SELECT from Notes { ID, category as owner } group by ID having owner.name like 'O%'",
      'SELECT from Notes { ID, category as owner } order by owner.name',
      "SELECT from Notes as n { ID } group by ID having n.owner.name like 'O%'",
      'SELECT from Notes as n { ID } order by n.owner.name'
    ])('rejects a column alias shadowing an unexposed association: %s', (q) => {
      expect(check(q)).toMatchObject({ message: expect.stringMatching(/only its foreign keys/) })
    })

    it('rejects alias paths through crafted column properties', () => {
      const q = notes({
        columns: [{ ref: ['ID'] }, { val: 1, as: 'owner', elements: { email: {} } }],
        groupBy: [{ ref: ['ID'] }],
        having: [{ ref: ['owner', 'email'] }, '=', { val: 'x' }]
      })
      expect(check(q)).toMatchObject({ message: expect.stringMatching(/only its foreign keys/) })
    })

    it('resolves implicit column names in ORDER BY and HAVING', () => {
      for (const q of [
        'SELECT category_ID, count(*) FROM Notes GROUP BY category_ID ORDER BY count desc',
        'SELECT category_ID, count(*) FROM Notes GROUP BY category_ID HAVING count > 1',
        'SELECT ID, parent.title FROM Notes ORDER BY parent_title'
      ]) {
        expect(check(q)).toEqual({ valid: true })
      }
    })

    it('rejects negative and non-integer LIMIT and OFFSET', () => {
      for (const limit of [
        { rows: { val: -1 } },
        { rows: { val: 1 }, offset: { val: -1 } },
        { rows: { val: 1.5 } }
      ]) {
        expect(check(notes({ limit }))).toMatchObject({
          message: 'LIMIT and OFFSET must be non-negative integer literals.'
        })
      }
    })

    it('accepts parameters only as plain references', () => {
      expect(check('SELECT ID FROM Notes WHERE ID = :id and title = ?')).toEqual({ valid: true })
      for (const p of [
        { param: true, xpr: [secrets] },
        { param: true, list: [{ val: 1 }] },
        { param: true, func: 'current_user' },
        { param: true, ref: ['a', 'b'] }
      ]) {
        expect(check(notes({ where: [{ ref: ['ID'] }, '=', p] }))).toMatchObject({ valid: false })
      }
    })

    it.each([
      { '#': '' },
      { '#': 1 },
      { '#': {} },
      { '#': 'open', val: 'open' },
      { '#': 'open', ref: ['owner', 'email'] },
      { '#': 'open', func: 'toupper', args: [{ val: 'open' }] },
      { '#': 'open', xpr: [{ val: 'open' }] },
      { '#': 'open', list: [{ val: 'open' }] },
      { '#': 'open', args: [] }
    ])('rejects a malformed or mixed enum expression: %j', (token) => {
      expect(check(notes({ where: [{ ref: ['title'] }, '=', token] }))).toMatchObject({
        valid: false,
        message: /Malformed/
      })
    })

    it('rejects a subquery carrying an enum symbol', () => {
      expect(
        check(notes({ where: [{ ref: ['title'] }, '=', { '#': 'open', ...secrets }] }))
      ).toEqual(SUBQUERY)
    })

    it('rejects mixed or misplaced expression kinds', () => {
      for (const x of [
        { func: 'toupper', ref: ['owner', 'email'] },
        { func: 'toupper', list: [{ val: 1 }] },
        { ref: ['title'], args: [{ val: 1 }] }
      ]) {
        expect(check(notes({ columns: [x] }))).toMatchObject({ message: /Malformed/ })
      }
    })

    it('rejects infix filters on segments that are not resolved', () => {
      for (const ref of [
        [{ id: '$self', where: [{ val: 1 }] }, 'ID'],
        [{ id: 'n', where: [{ val: 1 }] }, 'ID'],
        [{ id: '$now', where: [{ val: 1 }] }]
      ]) {
        const q = notes({ columns: [{ ref }] })
        q.SELECT.from.as = 'n'
        expect(check(q)).toMatchObject({ valid: false })
      }
    })

    it('accepts built-in cast types only', () => {
      expect(check('SELECT cast(ID as String(10)) as s FROM Notes')).toEqual({ valid: true })
      expect(check('SELECT cast(ID as cds.Decimal(10, 2)) as d FROM Notes')).toEqual({
        valid: true
      })
      for (const cast of [
        { type: 'cds.NotAType' },
        { type: 'cds.Association' },
        { type: 'Composition' },
        { type: 'cds.String) AS c, (SELECT secret FROM repro_Secrets' },
        { _type: 'cds.String' },
        { type: 'cds.String', length: '10) --' }
      ]) {
        expect(check(notes({ columns: [{ ref: ['ID'], cast }] }))).toMatchObject({ valid: false })
      }
    })

    it('accepts known sort and nulls options only', () => {
      expect(check('SELECT ID FROM Notes ORDER BY ID desc nulls last')).toEqual({ valid: true })
      for (const o of [{ sort: 'desc; drop' }, { nulls: 'first --' }]) {
        expect(check(notes({ orderBy: [{ ref: ['ID'], ...o }] }))).toMatchObject({ valid: false })
      }
    })

    it('allows trim with a trim specification', () => {
      expect(check("SELECT trim(both ' ' from title) as t FROM Notes")).toEqual({ valid: true })
    })

    it('names the cause for non-key access in inline projections and infix filters', () => {
      for (const q of [
        'SELECT from Notes { ID, owner.{ name } }',
        "SELECT ID FROM Notes WHERE exists owner[name = 'x']"
      ]) {
        expect(check(q)).toMatchObject({ message: expect.stringMatching(/foreign key/) })
      }
    })
  })

  describe('@cds.api.ignore elements', () => {
    // Books.price and Authors.secret are hidden from the API; Books.author and
    // Authors.books lead to them through paths, filters and nested projections.
    let definitions
    beforeAll(async () => {
      const csn = cds.compile(`
        service S {
          entity Books {
            key ID : Integer; title : String; @cds.api.ignore price : Decimal;
            author : Association to Authors; hidden : Association to Hidden;
          }
          @cds.api.ignore entity Hidden { key ID : Integer; secret : String; }
          entity Authors {
            key ID : Integer; name : String; @cds.api.ignore secret : String;
            books : Association to many Books on books.author = $self;
          }
        }`)
      definitions = cds.linked(cds.compile.for.nodejs(csn)).definitions
    })
    const parse = (q) => (typeof q === 'string' ? cds.parse.cql(q) : q)
    const check = (cqn) =>
      validateCqnTargets(cqn, {
        allowedEntities: new Set(['Books', 'Authors']),
        serviceName: 'S',
        definitions
      })
    const INVALID = { valid: false, message: expect.stringMatching(/^Invalid element reference/) }

    it.each([
      ['in columns', 'SELECT ID, price FROM S.Books'],
      ['in where', 'SELECT ID FROM S.Books WHERE price > 0'],
      ['in order by', 'SELECT ID FROM S.Books ORDER BY price'],
      ['in having', 'SELECT ID FROM S.Books GROUP BY ID HAVING max(price) > 0'],
      ['in a function argument', 'SELECT ID, round(price) as p FROM S.Books'],
      ['at the end of a path', 'SELECT ID, author.secret FROM S.Books'],
      ['in an infix filter', "SELECT ID, author[secret = 'x'].name FROM S.Books"],
      ['in an exists filter', "SELECT ID FROM S.Books WHERE exists author[secret = 'x']"],
      ['in an expand', 'SELECT ID, author { secret } FROM S.Books'],
      ['in a FROM infix filter', 'SELECT ID FROM S.Books[price > 0]'],
      ['in a FROM path filter', "SELECT name FROM S.Books[1=1]:author[secret = 'x']"],
      // The alias would only be a fallback: CAP resolves the name to the element.
      ['shadowed by an alias', 'SELECT title as price FROM S.Books ORDER BY price']
    ])('refuses an ignored element %s', (_, q) => {
      expect(check(parse(q))).toMatchObject(INVALID)
    })

    it.each([
      ['a path', 'SELECT ID, hidden.secret FROM S.Books'],
      ['an exists filter', "SELECT ID FROM S.Books WHERE exists hidden[secret = 'x']"],
      ['an inline projection', 'SELECT ID, hidden.{ secret } FROM S.Books']
    ])('allows only foreign keys of an ignored entity in %s', (_, q) => {
      expect(check(parse(q))).toMatchObject({
        valid: false,
        message: expect.stringMatching(/foreign key/)
      })
    })

    it('allows the foreign key of an ignored entity', () => {
      expect(check(parse('SELECT ID, hidden.ID FROM S.Books'))).toEqual({ valid: true })
    })

    it.each([
      ['an explicit wildcard', 'SELECT * FROM S.Books'],
      ['no columns', 'SELECT FROM S.Books'],
      ['a wildcard next to other columns', 'SELECT *, author.name FROM S.Books']
    ])('excludes ignored elements from %s', (_, q) => {
      const cqn = parse(q)
      expect(check(cqn)).toEqual({ valid: true })
      expect(cqn.SELECT.excluding).toEqual(['price'])
    })

    it('excludes ignored elements from a nested wildcard', () => {
      const cqn = parse('SELECT ID, author { * } FROM S.Books')
      expect(check(cqn)).toEqual({ valid: true })
      expect(cqn.SELECT.excluding).toBeUndefined()
      expect(cqn.SELECT.columns[1].excluding).toEqual(['secret'])
    })

    it('keeps the excluding clause of the query', () => {
      const cqn = parse('SELECT from S.Books { * } excluding { title }')
      expect(check(cqn)).toEqual({ valid: true })
      expect(cqn.SELECT.excluding).toEqual(['title', 'price'])
    })

    it('leaves explicit columns untouched', () => {
      const cqn = parse('SELECT ID, title FROM S.Books')
      expect(check(cqn)).toEqual({ valid: true })
      expect(cqn.SELECT.excluding).toBeUndefined()
    })

    it.each([
      ['a subject alias', 'SELECT b.author.name FROM S.Books as b ORDER BY author_name'],
      ['$self', 'SELECT $self.author.name FROM S.Books ORDER BY author_name']
    ])('derives implicit column names without %s', (_, q) => {
      expect(check(parse(q))).toEqual({ valid: true })
    })

    it('keeps the spelling of unaliased functions as their column name', () => {
      const cqn = parse('SELECT COUNT(*) FROM S.Books ORDER BY COUNT')
      expect(check(cqn)).toEqual({ valid: true })
      expect(cqn.SELECT.columns[0]).toMatchObject({ func: 'count', as: 'COUNT' })
    })

    it('refuses a malformed excluding clause', () => {
      const cqn = { SELECT: { from: { ref: ['S.Books'] }, excluding: [{ ref: ['price'] }] } }
      expect(check(cqn)).toMatchObject({
        valid: false,
        message: expect.stringMatching(/Malformed/)
      })
    })
  })
})
