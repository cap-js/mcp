const cds = require('@sap/cds')
const { validateCqnTargets } = require('../../lib/utils/validate-targets')

const ALLOWED = ['Books', 'Genres', 'Authors']
const SERVICE = 'CatalogService'
const SUBQUERY = { valid: false, reason: 'unsupported', message: 'Subqueries are not supported.' }
const JOIN = { valid: false, reason: 'unsupported', message: 'Joins are not supported.' }
const UNION = { valid: false, reason: 'unsupported', message: 'Unions are not supported.' }

describe('validateCqnTargets', () => {
  describe('FROM — simple ref', () => {
    it('allows entity in service (local name)', () => {
      const cqn = { SELECT: { from: { ref: ['Books'] } } }
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toEqual({ valid: true })
    })

    it('allows entity in service (qualified name)', () => {
      const cqn = { SELECT: { from: { ref: ['CatalogService.Books'] } } }
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toEqual({ valid: true })
    })

    it('rejects entity from another service', () => {
      const cqn = { SELECT: { from: { ref: ['AdminService.Users'] } } }
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('AdminService.Users')
    })

    it('rejects entity from another service with an infix filter', () => {
      const cqn = { SELECT: { from: { ref: [{ id: 'AdminService.Users', where: [{ val: 1 }] }] } } }
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
      expect(result).toEqual({ valid: false, entity: 'AdminService.Users' })
    })

    it('rejects raw DB entity', () => {
      const cqn = { SELECT: { from: { ref: ['sap.capire.bookshop.Authors'] } } }
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toMatchObject(JOIN)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toMatchObject(UNION)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toMatchObject(SUBQUERY)
    })

    it('rejects subselect from another service', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['CatalogService.Books'] },
          where: [
            { ref: ['author_ID'] },
            'in',
            { SELECT: { from: { ref: ['AdminService.Authors'] }, columns: [{ ref: ['ID'] }] } }
          ]
        }
      }
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toEqual({ valid: true })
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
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
        message: 'LIMIT and OFFSET must be literal numbers.'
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
  })
})
