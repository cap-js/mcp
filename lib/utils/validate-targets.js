/**
 * Unified CQN validation for MCP query tool. Enforces:
 *   1. The outermost FROM target must be accessible; sources of subqueries, derived
 *      tables, joins and unions, and FROM path heads, must also be navigable.
 *   2. Function calls must be in the CAP-advertised allowlist (blocks CURRENT_USER etc.).
 *   3. Bare refs must not be DB pseudo-columns (CURRENT_SCHEMA etc.).
 *   4. Every association a ref navigates (paths, infix filters, exists, expand, inline)
 *      must target an accessible entity; with a model, unresolvable refs are rejected.
 *   5. Search must not reach a non-navigable entity through @cds.search paths.
 *
 * @param {object} cqn - CQN object with .SELECT
 * @param {object} opts { allowedEntities, serviceName, definitions?, rootEntity?, navigableEntities? }
 *   navigableEntities: targets association paths may reach (defaults to allowedEntities)
 * @returns {{ valid, entity?, reason? }}
 */
function validateCqnTargets(cqn, opts, serviceNameLegacy) {
  // Back-compat: (cqn, allowedEntities, serviceName)
  let allowedEntities, serviceName, definitions, rootEntity, navigableEntities
  if (opts instanceof Set || Array.isArray(opts)) {
    allowedEntities = opts
    serviceName = serviceNameLegacy
  } else {
    allowedEntities = opts.allowedEntities
    serviceName = opts.serviceName
    definitions = opts.definitions
    rootEntity = opts.rootEntity
    navigableEntities = opts.navigableEntities
  }

  const allowed = _toSet(allowedEntities)
  const navigable = navigableEntities ? _toSet(navigableEntities) : allowed

  const budget = _checkBudget(cqn)
  if (!budget.valid) return budget

  // Sources of nested queries must be exposed (allowed) and readable unfiltered (navigable)
  const sources = new Set([...allowed].filter((name) => navigable.has(name)))
  const ctx = { allowed, navigable, sources, serviceName, definitions, resolved: new WeakMap() }
  const result = cqn.SET
    ? _validateQuery(cqn, ctx, null)
    : _validateSelect(cqn.SELECT, ctx, null, rootEntity, allowed)
  return result.valid ? OK : result
}

// Structural limits, checked iteratively before the recursive validation so that a
// pathological query can neither exhaust the stack nor make validation expensive.
const MAX_QUERY_DEPTH = 32 // nested SELECTs
const MAX_DEPTH = 256 // nested objects and arrays
const MAX_NODES = 10_000

function _checkBudget(cqn) {
  const tooComplex = (what) => ({ valid: false, entity: what, reason: 'query-too-complex' })
  const stack = [[cqn, 0, 0]]
  let nodes = 0
  while (stack.length) {
    const [node, depth, queries] = stack.pop()
    if (++nodes > MAX_NODES) return tooComplex(`more than ${MAX_NODES} nodes`)
    if (depth > MAX_DEPTH) return tooComplex(`nesting deeper than ${MAX_DEPTH}`)
    if (queries > MAX_QUERY_DEPTH) return tooComplex(`more than ${MAX_QUERY_DEPTH} nested queries`)
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (value && typeof value === 'object') {
        stack.push([value, depth + 1, queries + (key === 'SELECT' ? 1 : 0)])
      }
    }
  }
  return OK
}

function _toSet(entities) {
  return entities instanceof Set
    ? entities
    : Array.isArray(entities)
      ? new Set(entities)
      : new Set(Object.keys(entities || {}))
}

// CAP-advertised function allowlist (case-insensitive).
// Sources: OData strict list, standardDatabaseFunctions.js, CQL parser pseudo-funcs.
// Excludes current_user, session_user, sysuuid — leak DB identity.
const ALLOWED_FUNCTIONS = new Set([
  // Aggregates
  'count',
  'countdistinct',
  'sum',
  'avg',
  'average',
  'min',
  'max',
  // String search
  'concat',
  'contains',
  'endswith',
  'indexof',
  'length',
  'startswith',
  'substring',
  'matchespattern',
  // String manipulation
  'tolower',
  'toupper',
  'trim',
  'lower',
  'upper',
  // Date/Time parts
  'date',
  'day',
  'fractionalseconds',
  'hour',
  'maxdatetime',
  'mindatetime',
  'minute',
  'month',
  'second',
  'time',
  'totaloffsetminutes',
  'totalseconds',
  'year',
  // Server date/time (safe)
  'now',
  'current_date',
  'current_time',
  'current_timestamp',
  'current_utcdate',
  'current_utctime',
  'current_utctimestamp',
  // Arithmetic
  'ceiling',
  'floor',
  'round',
  'ceil',
  'abs',
  'mod',
  'power',
  'sqrt',
  // Conditional / null handling
  'case',
  'coalesce',
  'nullif',
  'cast',
  // HANA temporal diff (CAP-advertised)
  'nano100_between',
  'seconds_between',
  'days_between',
  'months_between',
  'years_between'
])

// DB pseudo-columns that parse as bare refs `{ref: ['NAME']}` (case-insensitive)
const DENIED_REFS = new Set([
  'current_schema',
  'current_database',
  'current_connection',
  'current_transaction_isolation_level',
  'session_user',
  'current_user'
])

function _isAllowedEntity(entity, allowed, serviceName) {
  if (allowed.has(entity)) return true
  if (serviceName && entity.startsWith(serviceName + '.')) {
    const localName = entity.slice(serviceName.length + 1)
    if (allowed.has(localName)) return true
  }
  return false
}

const OK = { valid: true }
const _segName = (seg) => (typeof seg === 'string' ? seg : seg?.id)
const _pathOf = (ref) => ref.map(_segName).join('.')
const _unresolved = (ref) => ({ valid: false, entity: _pathOf(ref), reason: 'path-not-resolved' })

function _def(name, ctx) {
  if (!ctx.definitions || typeof name !== 'string') return null
  const { definitions, serviceName } = ctx
  return definitions[name] ?? (serviceName ? definitions[`${serviceName}.${name}`] : null) ?? null
}

// A scope resolves refs: aliases of the query's sources, the default entity for
// unqualified refs, column aliases, and the enclosing query for correlated refs.
function _scope(self, parent = null, aliases = new Map(), columnAliases = new Set()) {
  return { self, parent, aliases, columnAliases }
}

// Only the outermost query's own target gets CAP's instance-based filters; sources of
// nested queries and joins don't, so they must be readable without one.
function _validateSelect(select, ctx, parent = null, rootEntity = null, targets = ctx.sources) {
  if (!select) return OK

  const source = _validateFrom(select.from, ctx, parent, targets)
  if (!source.valid) return source

  const columnAliases = new Set((select.columns || []).map((c) => c?.as).filter(Boolean))
  const scope = _scope(source.self ?? rootEntity, parent, source.aliases, columnAliases)

  for (const list of [
    select.columns,
    select.where,
    select.having,
    select.groupBy,
    select.orderBy
  ]) {
    const result = _validateExprList(list, ctx, scope)
    if (!result.valid) return result
  }

  if (select.search != null && ctx.definitions) {
    const result = _validateSearch(scope.self, ctx)
    if (!result.valid) return result
  }
  return { valid: true, source }
}

// A subquery in an expression: a SELECT or a UNION etc. of them
function _validateQuery(query, ctx, parent) {
  if (query?.SELECT) return _validateSelect(query.SELECT, ctx, parent)
  if (!Array.isArray(query?.SET?.args))
    return { valid: false, entity: 'SET', reason: 'path-not-resolved' }
  for (const arg of query.SET.args) {
    const result = _validateQuery(arg, ctx, parent)
    if (!result.valid) return result
  }
  return OK
}

// Validates a FROM clause and returns the scope it opens: { valid, aliases, self }.
// `targets` holds the entities the FROM target may be. CAP filters only a path's final
// target, so a path's head is checked like a nested source and its hops like assocs.
function _validateFrom(from, ctx, parent, targets) {
  const aliases = new Map()
  if (!from) return { valid: true, aliases, self: null }

  // A $ alias would shadow session variables like $user
  if (typeof from.as === 'string' && from.as.startsWith('$')) {
    return { valid: false, entity: from.as, reason: 'alias-not-allowed' }
  }

  if (from.ref) {
    // ref[0] is a string for plain refs, or { id, where } when an infix filter is present
    const head = from.ref[0]
    const name = _segName(head)
    const isPath = from.ref.length > 1
    if (typeof name !== 'string') return _unresolved(from.ref)
    if (!_isAllowedEntity(name, isPath ? ctx.sources : targets, ctx.serviceName)) {
      return _sourceNotAllowed(isPath ? _pathOf(from.ref) : name, name, ctx)
    }
    let entity = _def(name, ctx)
    if (ctx.definitions && !entity) return { valid: false, entity: name }

    if (head && typeof head === 'object' && Array.isArray(head.where)) {
      const result = _validateExprList(head.where, ctx, _scope(entity, parent))
      if (!result.valid) return result
    }

    // Path expression in FROM (e.g. Books:genre): every navigated target must be accessible
    for (let i = 1; i < from.ref.length && ctx.definitions; i++) {
      const seg = from.ref[i]
      const element = entity?.elements?.[_segName(seg)]
      if (!element?.target) return _unresolved(from.ref)
      if (element['@cds.api.ignore']) {
        return { valid: false, entity: _pathOf(from.ref), reason: 'path-not-allowed' }
      }
      const last = i === from.ref.length - 1
      if (!_isAllowedEntity(element.target, last ? targets : ctx.navigable, ctx.serviceName)) {
        return { valid: false, entity: _pathOf(from.ref), reason: 'path-not-allowed' }
      }
      entity = _def(element.target, ctx)
      if (!entity) return _unresolved(from.ref)
      if (seg && typeof seg === 'object' && Array.isArray(seg.where)) {
        const result = _validateExprList(seg.where, ctx, _scope(entity, parent))
        if (!result.valid) return result
      }
    }

    // CAP accepts the explicit alias, the full name, and the last name part
    const last = _segName(from.ref[from.ref.length - 1])
    for (const alias of [from.as, name, last, last?.split('.').pop()]) {
      if (typeof alias === 'string') aliases.set(alias, entity)
    }
    return { valid: true, aliases, self: entity }
  }

  if (from.join && Array.isArray(from.args)) {
    for (const arg of from.args) {
      const result = _validateFrom(arg, ctx, parent, ctx.sources)
      if (!result.valid) return result
      for (const [alias, entity] of result.aliases) aliases.set(alias, entity)
    }
    const result = _validateExprList(from.on, ctx, _scope(null, parent, aliases))
    if (!result.valid) return result
    return { valid: true, aliases, self: null }
  }

  if (from.SET && Array.isArray(from.SET.args)) {
    let self = null
    for (const arg of from.SET.args) {
      const result = _validateFrom(arg, ctx, null, ctx.sources)
      if (!result.valid) return result
      self ??= result.self
    }
    if (from.as) aliases.set(from.as, self)
    return { valid: true, aliases, self }
  }

  if (from.SELECT) {
    const result = _validateSelect(from.SELECT, ctx, null, null, ctx.sources)
    if (!result.valid) return result
    const self = _derivedEntity(from.SELECT, result.source, ctx)
    if (from.as) aliases.set(from.as, self)
    return { valid: true, aliases, self }
  }

  return { valid: false, entity: 'FROM', reason: 'path-not-resolved' }
}

// Entities the user may query only as the outermost target get a dedicated reason;
// anything else is reported as unknown, so its existence isn't revealed.
function _sourceNotAllowed(entity, name, ctx) {
  if (_isAllowedEntity(name, ctx.allowed, ctx.serviceName)) {
    return { valid: false, entity, reason: 'source-not-allowed' }
  }
  return { valid: false, entity }
}

// Shape of a derived table, so outer refs into it are still resolved. Columns that
// select an association keep its target, or navigating it from outside would go unchecked.
// Uses the refs resolved while validating the select, so nested derived tables cost one pass.
function _derivedEntity(select, source, ctx) {
  if (!ctx.definitions) return null
  const elements = {}
  const columns = select.columns
  const all = !columns || columns.some((c) => c === '*' || c?.ref?.[0] === '*')
  if (all && source.self?.elements) {
    for (const name in source.self.elements) elements[name] = source.self.elements[name]
  }
  for (const column of columns || []) {
    if (!column || typeof column !== 'object') continue
    const name = column.as ?? (column.ref ? _segName(column.ref[column.ref.length - 1]) : null)
    if (!name) continue
    elements[name] = (column.ref && ctx.resolved.get(column)?.element) || {}
  }
  return { elements }
}

// CAP's search also matches through association paths annotated with @cds.search (or
// derived from @Common.Text), and expands a path ending in an association to the
// target's own searchable elements. CAP filters none of those targets, so each must be
// navigable. Elements CAP can't resolve are skipped, as CAP skips them too.
function _validateSearch(entity, ctx, prefix = [], seen = new Set()) {
  if (!entity || seen.has(entity)) return OK
  seen.add(entity)
  for (const key in entity) {
    if (!key.startsWith('@cds.search.') || !entity[key]) continue
    const ref = key.slice('@cds.search.'.length).split('.')
    if (ref.length === 1 && !entity.elements?.[ref[0]]?.isAssociation) continue
    let element = entity
    for (let i = 0; i < ref.length; i++) {
      const next = element.elements?.[ref[i]] ?? element._target?.elements?.[ref[i]]
      if (!next) break
      const denied = {
        valid: false,
        entity: [...prefix, ...ref].join('.'),
        reason: 'search-not-allowed'
      }
      if (next['@cds.api.ignore']) return denied
      if (next.target) {
        if (!_isAllowedEntity(next.target, ctx.navigable, ctx.serviceName)) return denied
        if (i === ref.length - 1) {
          const target = next._target ?? _def(next.target, ctx)
          const result = _validateSearch(target, ctx, [...prefix, ...ref], seen)
          if (!result.valid) return result
        }
      }
      element = next
    }
  }
  return OK
}

const SESSION_VARIABLES = new Set([
  '$user',
  '$now',
  '$at',
  '$from',
  '$to',
  '$valid',
  '$locale',
  '$tenant'
])

// Resolves a ref in scope; every association it navigates must target an accessible
// entity. Refs that can't be resolved are rejected: an unknown path can't be told
// apart from a bypass.
function _checkRef(ref, ctx, scope) {
  if (!ctx.definitions || !ref.length) return OK // no model: only legacy checks apply
  const head = _segName(ref[0])
  if (typeof head !== 'string') return _unresolved(ref)

  let entity = null
  let i = 0
  if (head === '$self') {
    entity = scope.self
    i = 1
  } else if (ref.length > 1 && typeof ref[0] === 'string') {
    for (let s = scope; s && !entity; s = s.parent) entity = s.aliases.get(head) ?? null
    if (entity) i = 1
  }
  if (!entity && typeof ref[0] === 'string' && SESSION_VARIABLES.has(head)) return OK
  if (!entity) {
    // Unqualified ref: the query's own entity, or the first join source that has it
    entity = scope.self ?? [...scope.aliases.values()].find((e) => e?.elements?.[head]) ?? null
  }
  if (i === ref.length) return { valid: true, element: entity }

  let element = null
  for (; i < ref.length; i++) {
    const seg = ref[i]
    const name = _segName(seg)
    element = typeof name === 'string' ? (entity?.elements?.[name] ?? null) : null
    if (!element) {
      // e.g. ORDER BY cnt for a column selected as cnt
      if (ref.length === 1 && scope.columnAliases.has(name)) return OK
      return _unresolved(ref)
    }
    if (element['@cds.api.ignore']) {
      return { valid: false, entity: _pathOf(ref), reason: 'path-not-allowed' }
    }
    if (element.target) {
      if (!_isAllowedEntity(element.target, ctx.navigable, ctx.serviceName)) {
        return { valid: false, entity: _pathOf(ref), reason: 'path-not-allowed' }
      }
      entity = _def(element.target, ctx)
      if (!entity) return _unresolved(ref)
      if (seg && typeof seg === 'object' && Array.isArray(seg.where)) {
        const result = _validateExprList(seg.where, ctx, _scope(entity, scope))
        if (!result.valid) return result
      }
    } else if (element.elements) {
      entity = element // structured element
    } else if (i < ref.length - 1) {
      return _unresolved(ref)
    }
  }
  return { valid: true, element, target: element?.target ? entity : null }
}

// Anything else is rejected: an expression the walker doesn't descend into could hide a
// subquery or path. ('#' is an enum symbol, param a bind parameter.)
const EXPRESSION_KINDS = [
  'ref',
  'val',
  'func',
  'xpr',
  'list',
  'SELECT',
  'SET',
  'expand',
  'inline',
  '#',
  'param'
]

function _validateExprList(list, ctx, scope) {
  if (!Array.isArray(list)) return OK

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    if (!EXPRESSION_KINDS.some((kind) => kind in item)) {
      return {
        valid: false,
        entity: JSON.stringify(item).slice(0, 80),
        reason: 'path-not-resolved'
      }
    }

    // Function allowlist
    if (typeof item.func === 'string') {
      const fn = item.func.toLowerCase()
      if (!ALLOWED_FUNCTIONS.has(fn)) {
        return { valid: false, entity: `function '${item.func}'`, reason: 'function-not-allowed' }
      }
    }

    // Pseudo-column denylist (bare single-segment ref)
    if (Array.isArray(item.ref) && item.ref.length === 1 && typeof item.ref[0] === 'string') {
      if (DENIED_REFS.has(item.ref[0].toLowerCase())) {
        return { valid: false, entity: item.ref[0], reason: 'pseudo-column-not-allowed' }
      }
    }

    const nested = Array.isArray(item.expand) ? item.expand : item.inline
    if (Array.isArray(item.ref)) {
      const res = _checkRef(item.ref, ctx, scope)
      ctx.resolved.set(item, res)
      if (!res.valid) {
        return res.reason === 'path-not-allowed' && nested
          ? { ...res, reason: 'expand-not-allowed' }
          : res
      }
      if (Array.isArray(nested)) {
        // expand/inline refs are relative to the navigated target (or structured element)
        const target = res.target ?? (res.element?.elements ? res.element : null)
        if (ctx.definitions && !target) return _unresolved(item.ref)
        const inner = _scope(target)
        for (const list of [nested, item.where, item.orderBy]) {
          const result = _validateExprList(list, ctx, inner)
          if (!result.valid) return result
        }
      }
    } else if (Array.isArray(nested)) {
      const result = _validateExprList(nested, ctx, _scope(null))
      if (!result.valid) return result
    }

    if (item.SELECT || item.SET) {
      const result = _validateQuery(item, ctx, scope)
      if (!result.valid) return result
    }

    for (const sub of [item.xpr, item.list]) {
      const result = _validateExprList(sub, ctx, scope)
      if (!result.valid) return result
    }

    if (item.args) {
      const args = Array.isArray(item.args) ? item.args : Object.values(item.args)
      const result = _validateExprList(args, ctx, scope)
      if (!result.valid) return result
    }
  }

  return OK
}

module.exports = { validateCqnTargets, ALLOWED_FUNCTIONS, DENIED_REFS }
