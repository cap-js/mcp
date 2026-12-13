const { validateCqnTargets } = require('../../lib/utils/validate-targets')

const ALLOWED = ['Books', 'Genres', 'Authors']
const SERVICE = 'CatalogService'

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

    it('rejects raw DB entity', () => {
      const cqn = { SELECT: { from: { ref: ['sap.capire.bookshop.Authors'] } } }
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('sap.capire.bookshop.Authors')
    })
  })

  describe('FROM — JOIN', () => {
    it('allows JOIN with both entities in service', () => {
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toEqual({ valid: true })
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('AdminService.Authors')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('OtherService.Stuff')
    })
  })

  describe('FROM — UNION / SET', () => {
    it('allows UNION of same-service entities', () => {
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toEqual({ valid: true })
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('AdminService.Authors')
    })
  })

  describe('WHERE — subselect', () => {
    it('allows subselect from same service', () => {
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
      expect(validateCqnTargets(cqn, ALLOWED, SERVICE)).toEqual({ valid: true })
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('AdminService.Authors')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('Evil.Service.Hack')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('OtherService.Secret')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('Hacker.Entity')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('Evil.Deep')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('Other.Counts')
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
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('Bad.Entity')
    })
  })

  describe('function args', () => {
    it('rejects subselect in function args', () => {
      const cqn = {
        SELECT: {
          from: { ref: ['Books'] },
          columns: [
            {
              func: 'coalesce',
              args: [
                { ref: ['title'] },
                { SELECT: { from: { ref: ['Ext.Defaults'] }, columns: [{ ref: ['val'] }] } }
              ]
            }
          ]
        }
      }
      const result = validateCqnTargets(cqn, ALLOWED, SERVICE)
      expect(result.valid).toBe(false)
      expect(result.entity).toBe('Ext.Defaults')
    })
  })

  // Path resolution needs a model; these synthetic definitions cover shapes the
  // bookshop model lacks (structured elements, an unlisted target behind a struct).
  describe('association paths (with definitions)', () => {
    const definitions = {
      'S.Books': {
        elements: {
          ID: {},
          title: {},
          author: { target: 'S.Authors' },
          genre: { target: 'S.Genres' },
          address: { elements: { city: {}, country: { target: 'S.Countries' } } },
          secret: { '@cds.api.ignore': true }
        }
      },
      'S.Authors': { elements: { ID: {}, name: {}, books: { target: 'S.Books' } } },
      'S.Genres': { elements: { ID: {}, name: {} } },
      'S.Countries': { elements: { code: {} } }
    }
    const check = (SELECT, navigableEntities) =>
      validateCqnTargets(
        { SELECT },
        { allowedEntities: ['Books', 'Genres'], serviceName: 'S', definitions, navigableEntities }
      )
    const from = { ref: ['S.Books'] }

    it('allows a path to an allowed entity', () => {
      expect(check({ from, columns: [{ ref: ['genre', 'name'] }] })).toEqual({ valid: true })
    })

    it('rejects a path to an entity that is not allowed', () => {
      const result = check({ from, columns: [{ ref: ['author', 'name'] }] })
      expect(result).toMatchObject({
        valid: false,
        reason: 'path-not-allowed',
        entity: 'author.name'
      })
    })

    it('uses navigableEntities for path targets when given', () => {
      const columns = [{ ref: ['author', 'name'] }]
      expect(check({ from, columns }, ['Books', 'Genres', 'Authors'])).toEqual({ valid: true })
    })

    it('keeps FROM targets restricted to allowedEntities', () => {
      const result = check({ from: { ref: ['S.Authors'] } }, ['Books', 'Genres', 'Authors'])
      expect(result.valid).toBe(false)
    })

    it('descends into structured elements', () => {
      expect(check({ from, columns: [{ ref: ['address', 'city'] }] })).toEqual({ valid: true })
      const result = check({ from, columns: [{ ref: ['address', 'country', 'code'] }] })
      expect(result).toMatchObject({ valid: false, reason: 'path-not-allowed' })
    })

    it('allows inline on a structured element', () => {
      const columns = [{ ref: ['address'], inline: [{ ref: ['city'] }] }]
      expect(check({ from, columns })).toEqual({ valid: true })
    })

    it('rejects @cds.api.ignore elements', () => {
      const result = check({ from, columns: [{ ref: ['secret'] }] })
      expect(result).toMatchObject({ valid: false, reason: 'path-not-allowed' })
    })

    it('rejects refs that cannot be resolved', () => {
      for (const ref of [['nope'], ['genre', 'nope'], ['title', 'nope'], ['x', 'author', 'name']]) {
        expect(check({ from, columns: [{ ref }] })).toMatchObject({
          valid: false,
          reason: 'path-not-resolved'
        })
      }
    })

    it('resolves $self and skips other $ variables', () => {
      expect(check({ from, where: [{ ref: ['$user', 'id'] }, '=', { val: 'x' }] })).toEqual({
        valid: true
      })
      const result = check({ from, columns: [{ ref: ['$self', 'author', 'name'] }] })
      expect(result).toMatchObject({ valid: false, reason: 'path-not-allowed' })
    })

    it('resolves join aliases, also in the ON condition', () => {
      const join = {
        join: 'inner',
        args: [
          { ref: ['S.Books'], as: 'b' },
          { ref: ['S.Genres'], as: 'g' }
        ],
        on: [{ ref: ['b', 'genre', 'ID'] }, '=', { ref: ['g', 'ID'] }]
      }
      expect(check({ from: join, columns: [{ ref: ['g', 'name'] }] })).toEqual({ valid: true })
      const result = check({ from: join, columns: [{ ref: ['b', 'author', 'name'] }] })
      expect(result).toMatchObject({ valid: false, reason: 'path-not-allowed' })
    })

    it('checks paths through an association selected in a derived table', () => {
      const derived = { SELECT: { from, columns: [{ ref: ['author'] }] }, as: 'x' }
      const result = check({ from: derived, columns: [{ ref: ['x', 'author', 'name'] }] })
      expect(result.valid).toBe(false)
    })

    it('checks expand targets and the refs nested in them', () => {
      const ok = [{ ref: ['genre'], expand: [{ ref: ['name'] }] }]
      expect(check({ from, columns: ok })).toEqual({ valid: true })
      const denied = [{ ref: ['author'], expand: ['*'] }]
      expect(check({ from, columns: denied })).toMatchObject({ reason: 'expand-not-allowed' })
    })

    it('skips path checks for callers that pass no definitions', () => {
      const cqn = { SELECT: { from, columns: [{ ref: ['author', 'name'] }] } }
      expect(validateCqnTargets(cqn, ['Books'], 'S')).toEqual({ valid: true })
    })
  })

  describe('nested queries and structure (with definitions)', () => {
    const definitions = {
      'S.Books': {
        elements: { ID: {}, title: {}, author: { target: 'S.Authors', isAssociation: true } }
      },
      'S.Authors': { elements: { ID: {}, name: {}, books: { target: 'S.Books' } } }
    }
    const opts = (extra) => ({
      allowedEntities: ['Books', 'Authors'],
      navigableEntities: ['Books'],
      serviceName: 'S',
      definitions,
      ...extra
    })
    const from = { ref: ['S.Books'] }
    const sub = (entity) => ({ SELECT: { from: { ref: [entity] }, columns: [{ ref: ['ID'] }] } })

    it('checks every arm of a union used as an expression', () => {
      const where = [
        { ref: ['ID'] },
        'in',
        { SET: { op: 'union', args: [sub('S.Books'), sub('S.Authors')] } }
      ]
      expect(validateCqnTargets({ SELECT: { from, where } }, opts())).toMatchObject({
        valid: false,
        entity: 'S.Authors',
        reason: 'source-not-allowed'
      })
      const ok = [
        { ref: ['ID'] },
        'in',
        { SET: { op: 'union', args: [sub('S.Books'), sub('S.Books')] } }
      ]
      expect(validateCqnTargets({ SELECT: { from, where: ok } }, opts())).toEqual({ valid: true })
    })

    it('rejects expression shapes it does not know', () => {
      const where = [{ ref: ['ID'] }, 'in', { UNKNOWN: sub('S.Authors') }]
      expect(validateCqnTargets({ SELECT: { from, where } }, opts())).toMatchObject({
        valid: false,
        reason: 'path-not-resolved'
      })
    })

    // Each level used to validate its inner query twice, doubling the work per level
    it('validates nested derived tables in linear time', () => {
      let lookups = 0
      const counted = new Proxy(definitions, {
        get: (target, key) => (lookups++, target[key])
      })
      let query = { SELECT: { from, columns: [{ ref: ['ID'] }] } }
      for (let i = 0; i < 25; i++) {
        query = { SELECT: { from: { ...query, as: `x${i}` }, columns: [{ ref: [`x${i}`, 'ID'] }] } }
      }
      expect(validateCqnTargets(query, opts({ definitions: counted }))).toEqual({ valid: true })
      expect(lookups).toBeLessThan(100)
    })

    it('rejects queries that exceed the structural budget', () => {
      let query = sub('S.Books')
      for (let i = 0; i < 40; i++)
        query = { SELECT: { from, where: [{ ref: ['ID'] }, 'in', query] } }
      expect(validateCqnTargets(query, opts())).toMatchObject({ reason: 'query-too-complex' })
      const wide = { SELECT: { from, where: Array(20_000).fill({ val: 1 }) } }
      expect(validateCqnTargets(wide, opts())).toMatchObject({ reason: 'query-too-complex' })
    })

    it('checks the targets of searchable association paths, recursively', () => {
      const search = [{ val: 'x' }]
      const defs = {
        'S.Books': { '@cds.search.title': true, elements: { title: {} } },
        'S.Genres': {
          '@cds.search.book': true,
          elements: { book: { target: 'S.Books', isAssociation: true } }
        },
        'S.Authors': {
          '@cds.search.genre': true,
          elements: { genre: { target: 'S.Genres', isAssociation: true } }
        }
      }
      defs['S.Genres'].elements.book._target = defs['S.Books']
      defs['S.Authors'].elements.genre._target = defs['S.Genres']
      const check = (navigableEntities) =>
        validateCqnTargets(
          { SELECT: { from: { ref: ['S.Authors'] }, search } },
          opts({ definitions: defs, allowedEntities: ['Authors'], navigableEntities })
        )
      expect(check(['Genres', 'Books'])).toEqual({ valid: true })
      expect(check(['Genres'])).toMatchObject({
        valid: false,
        entity: 'genre.book',
        reason: 'search-not-allowed'
      })
    })
  })
})
