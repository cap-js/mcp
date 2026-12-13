const cds = require('@sap/cds')
const { getFilteredEntities, getFilteredActions } = require('./utils/tools-shared.js')

function _hasRole(user, role) {
  if (role === 'any') return true
  if (role === 'authenticated-user') return !!(user && user.id !== 'anonymous')
  if (role === 'system-user') return !!user?.is?.('system-user')
  return !!user?.is?.(role)
}

function _matchesToRoles(toRoles, user) {
  // No 'to' clause means 'any' pseudo-role — all users including unauthenticated
  if (!toRoles) return true
  const roles = Array.isArray(toRoles) ? toRoles : [toRoles]
  return roles.some((role) => _hasRole(user, role))
}

// Service-level authorization aligned with CAP's HTTP protocol adapter
//   - @requires on service: normalize to role array
//   - @restrict on service: collect all 'to' roles across privileges
//   - if that yields zero roles, fall through to env fallback:
//       NODE_ENV === 'production' && cds.env.requires.auth.restrict_all_services !== false
//         → ['authenticated-user']
//       otherwise                 → no gate (public)
function checkServiceAccess(srv, user) {
  const def = srv?.definition || srv
  const requires = def?.['@requires']
  const restrict = def?.['@restrict']

  let declaredRoles
  if (requires != null) {
    declaredRoles = Array.isArray(requires) ? requires : [requires]
  } else if (restrict != null) {
    declaredRoles = restrict
      .map((r) => r.to)
      .flat()
      .filter(Boolean)
  }

  const roles = declaredRoles?.length
    ? declaredRoles
    : process.env.NODE_ENV === 'production' &&
        cds.env.requires?.auth?.restrict_all_services !== false
      ? ['authenticated-user']
      : null

  if (!roles) return { ok: true }
  if (roles.some((role) => _hasRole(user, role))) return { ok: true }

  const anonymous = !user || user.id === 'anonymous' || user._is_anonymous
  return { ok: false, code: anonymous ? 401 : 403 }
}

function checkEntityReadAccess(entity, user) {
  // @requires on entity is shorthand for @restrict: [{ grant: '*', to: <roles> }]
  const requires = entity['@requires']
  if (requires) return _matchesToRoles(requires, user)

  const restrict = entity['@restrict']
  if (!restrict) return true

  for (const privilege of restrict) {
    const grants = Array.isArray(privilege.grant) ? privilege.grant : [privilege.grant]
    if (!grants.includes('READ') && !grants.includes('*')) continue
    if (_matchesToRoles(privilege.to, user)) return true
  }
  return false
}

// Filter entities to only those the user can READ
// Filter by entity-level authorization
function getAccessibleEntities(srv, user) {
  const entities = getFilteredEntities(srv)
  const filtered = { ...entities }
  for (let each in entities)
    !(function _check(name, is_root_entity) {
      const entity = entities[name]
      if (!entity) return
      if (is_root_entity && checkEntityReadAccess(entity, user)) return // has access
      else delete filtered[name]
      for (let el in entity.elements) {
        let e = entity.elements[el]
        if (e.isComposition) _check(e.target.slice(srv.name.length + 1))
      }
    })(each, true)
  return filtered
}

// Like checkEntityReadAccess, but only READ grants without a `where` count: CAP applies
// instance filters to a query's target, not to entities reached through its paths.
function _hasUnfilteredReadAccess(entity, user) {
  // CAP enforces @requires and @restrict together, so a filtered @restrict still applies
  const requires = entity['@requires']
  if (requires && !_matchesToRoles(requires, user)) return false

  const restrict = entity['@restrict']
  if (!restrict) return true

  return restrict.some((privilege) => {
    const grants = Array.isArray(privilege.grant) ? privilege.grant : [privilege.grant]
    if (!grants.includes('READ') && !grants.includes('*')) return false
    return privilege.where == null && _matchesToRoles(privilege.to, user)
  })
}

// Entities a user may reach through association paths: everything the service serves
// that the user may read without an instance filter, including autoexposed and text
// entities that aren't listed as tools. Composition children of excluded entities
// (unreadable or @cds.api.ignore) are excluded too, as a path to them would bypass the
// parent's exclusion.
function getNavigableEntities(srv, user) {
  const navigable = new Set()
  const unreadable = []
  for (const name in srv.entities) {
    const entity = srv.entities[name]
    if (name.endsWith('DraftAdministrativeData') || name.endsWith('.drafts')) continue
    if (!entity['@cds.api.ignore'] && _hasUnfilteredReadAccess(entity, user)) navigable.add(name)
    else unreadable.push(entity)
  }
  while (unreadable.length) {
    const entity = unreadable.pop()
    for (const el in entity.elements) {
      const e = entity.elements[el]
      if (!e.isComposition || !e.target?.startsWith(srv.name + '.')) continue
      const child = e.target.slice(srv.name.length + 1)
      if (navigable.delete(child)) unreadable.push(srv.entities[child])
    }
  }
  return navigable
}

// Check if user can execute an action/function based on @requires or @restrict
function checkActionAccess(action, user) {
  const requires = action['@requires']
  if (requires) return _matchesToRoles(requires, user)

  // @restrict on actions: grant is ignored (implicitly '*'), only 'to' applies
  const restrict = action['@restrict']
  if (restrict) {
    return restrict.some((privilege) => _matchesToRoles(privilege.to, user))
  }

  return true
}

// Filter actions/functions to only those the user can execute
// Filter by action-level authorization
function getAccessibleActions(srv, user) {
  return getFilteredActions(srv, (op) => checkActionAccess(op, user))
}

// Check service and entity-level authorization
// Returns { entities, actions } on success or { error } on failure
exports.checkAuthorization = function (srv) {
  const user = cds.context?.user

  const serviceCheck = checkServiceAccess(srv, user)
  if (!serviceCheck.ok) {
    return { error: { code: serviceCheck.code, reason: 'service_authorization' } }
  }

  const entities = getAccessibleEntities(srv, user)
  const actions = getAccessibleActions(srv, user)
  return { entities, actions }
}

exports.getNavigableEntities = getNavigableEntities
