const { getNavigableEntities } = require('../../lib/auth')

const user = (id, roles = []) => ({ id, is: (role) => roles.includes(role) })

describe('getNavigableEntities', () => {
  const srv = {
    name: 'S',
    entities: {
      Open: { elements: {} },
      Filtered: {
        '@restrict': [
          { grant: 'READ', to: 'authenticated-user', where: 'owner = $user' },
          { grant: '*', to: 'admin' }
        ],
        elements: { items: { isComposition: true, target: 'S.Filtered.items' } }
      },
      'Filtered.items': { elements: {} },
      RolesOnly: { '@requires': 'admin', elements: {} },
      RequiredAndFiltered: {
        '@requires': 'authenticated-user',
        '@restrict': [{ grant: 'READ', to: 'authenticated-user', where: 'owner = $user' }],
        elements: {}
      },
      Ignored: {
        '@cds.api.ignore': true,
        elements: { items: { isComposition: true, target: 'S.Ignored.items' } }
      },
      'Ignored.items': { elements: {} },
      'Open.drafts': { elements: {} }
    }
  }

  it('excludes entities whose only matching READ grants have a where', () => {
    const names = getNavigableEntities(srv, user('bob'))
    expect([...names].sort()).toEqual(['Open'])
  })

  it('excludes composition children of such entities', () => {
    expect(getNavigableEntities(srv, user('bob')).has('Filtered.items')).toBe(false)
  })

  // A path to the child would expose data of the hidden parent
  it('excludes composition children of @cds.api.ignore entities', () => {
    expect(getNavigableEntities(srv, user('alice', ['admin'])).has('Ignored.items')).toBe(false)
  })

  it('applies a filtered @restrict even when @requires matches', () => {
    expect(getNavigableEntities(srv, user('bob')).has('RequiredAndFiltered')).toBe(false)
  })

  it('includes them for a user with an unconditional grant', () => {
    const names = getNavigableEntities(srv, user('alice', ['admin']))
    expect([...names].sort()).toEqual(['Filtered', 'Filtered.items', 'Open', 'RolesOnly'])
  })
})
