/**
 * CQN validation for the MCP query tool, following the rules of the built-in
 * MCP/HCQL protocol adapter in @sap/cds (lib/srv/protocols/utils/validate.js):
 *   1. A single FROM target that is an entity of this service, readable by the user.
 *   2. No subqueries, joins or unions anywhere.
 *   3. References resolve within the service; associations to entities the service
 *      does not expose may only be used for their foreign keys.
 *   4. Functions and pseudo variables from an allowlist; no database pseudo-columns.
 *   5. LIMIT and OFFSET are literal numbers.
 *   6. Expand targets must be readable by the user (hardening beyond CAP, which
 *      enforces restrictions on the request target only).
 *
 * Without `definitions`, references cannot be resolved and only the structural
 * rules (1, 2, 4, 5 and the FROM allowlist) are checked. Function names are
 * normalized to lowercase in place.
 *
 * @param {object} cqn - CQN object with .SELECT
 * @param {object} opts { allowedEntities, serviceName, definitions? }
 * @returns {{ valid, entity?, reason?, message? }}
 */
function validateCqnTargets(cqn, opts, serviceNameLegacy) {
  // Back-compat: (cqn, allowedEntities, serviceName)
  let allowedEntities, serviceName, definitions
  if (opts instanceof Set || Array.isArray(opts)) {
    allowedEntities = opts
    serviceName = serviceNameLegacy
  } else {
    ;({ allowedEntities, serviceName, definitions } = opts)
  }

  const allowed =
    allowedEntities instanceof Set
      ? allowedEntities
      : Array.isArray(allowedEntities)
        ? new Set(allowedEntities)
        : new Set(Object.keys(allowedEntities || {}))

  try {
    new Validator(allowed, serviceName, definitions).query(cqn)
    return { valid: true }
  } catch (e) {
    if (e instanceof Refusal) return e.result
    throw e
  }
}

// The functions of cds.env.protocols.hcql.allows.functions plus further value functions
// that only transform values of the current row, matched case-insensitively because CQL
// keeps the user's spelling. Excludes functions that reveal database identity
// (current_user, session_user, sysuuid).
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
  'weeks_between',
  'months_between',
  'years_between'
])

// Same as cds.env.protocols.hcql.allows.pseudos; $user only as `$user` or `$user.id`.
const ALLOWED_PSEUDOS = new Set(['$user', '$locale', '$now', '$at', '$search'])

// DB pseudo-columns that parse as bare refs `{ref: ['NAME']}` (case-insensitive).
// Unresolvable anyway, but refused upfront for a clearer error message.
const DENIED_REFS = new Set([
  'current_schema',
  'current_database',
  'current_connection',
  'current_transaction_isolation_level',
  'session_user',
  'current_user'
])

// Expression strings reach SQL verbatim: accept known tokens only.
const TOKENS = new Set(
  `
  ( ) , = == != <> < <= > >= + - * / % || & | ^ ~ << >>
  and or not in between like escape exists contains is null empty
  case when then else end distinct all any some
  over partition by order asc desc nulls first last rows range groups
  unbounded preceding following current row exclude no others ties group
`
    .trim()
    .split(/\s+/)
)

// Cheap guard against deeply nested expressions; legitimate queries stay far below.
const MAX_DEPTH = 64

const SUBQUERY = 'Subqueries are not supported.'
const JOIN = 'Joins are not supported.'
const UNION = 'Unions are not supported.'
const MALFORMED = 'Malformed query: invalid expression.'

class Refusal extends Error {
  constructor(result) {
    super(result.message ?? result.reason)
    this.result = { valid: false, ...result }
  }
}

const refuse = (message) => {
  throw new Refusal({ reason: 'unsupported', message })
}

const idOf = (segment) => segment?.id ?? segment
const pathOf = (ref) => ref.map(idOf).join('.')

class Validator {
  constructor(allowed, serviceName, definitions) {
    this.allowed = allowed
    this.serviceName = serviceName
    this.namespace = serviceName + '.'
    this.definitions = definitions
    this.root = null
  }

  isAllowed(name) {
    if (this.allowed.has(name)) return true
    if (this.serviceName && name.startsWith(this.namespace)) {
      return this.allowed.has(name.slice(this.namespace.length))
    }
    return false
  }

  isExposed(target) {
    return !!target?.name?.startsWith(this.namespace) && this.definitions[target.name] === target
  }

  query(cqn) {
    if (cqn?.SET) refuse(UNION)
    const q = cqn?.SELECT
    if (!q || typeof q !== 'object') refuse('Only SELECT statements are allowed.')
    if (q.mixin) refuse('Mixins are not supported.')

    this.subject(q.from)
    const aliases = { __proto__: null }
    this.columns(q.columns, this.root, aliases, 0)
    this.clauses(q, this.root, aliases, 0)
  }

  subject(from) {
    if (!from || typeof from !== 'object') refuse('Malformed query: missing FROM clause.')
    if (from.SELECT) refuse(SUBQUERY)
    if (from.SET) refuse(UNION)
    if (from.join || from.args) refuse(JOIN)
    if (!Array.isArray(from.ref) || !from.ref.length)
      refuse('Malformed query: invalid FROM clause.')
    this.alias(from.as)
    this.subjectAlias = from.as

    const [head, ...tail] = from.ref
    const name = idOf(head)
    if (typeof name !== 'string' || !this.isAllowed(name)) {
      throw new Refusal({ entity: String(name) })
    }
    if (!this.definitions) {
      for (const segment of from.ref) this.segment(segment, null, 0)
      return
    }

    const local = name.startsWith(this.namespace) ? name.slice(this.namespace.length) : name
    let target = this.definitions[this.namespace + local]
    if (target?.kind !== 'entity' || !target.elements) throw new Refusal({ entity: name })
    this.root = target.elements
    this.segment(head, this.root, 0)

    for (const segment of tail) {
      const element = this.element(target.elements, idOf(segment))
      const next = element?.isAssociation && element._target
      if (!next) refuse(`Invalid FROM path: ${pathOf(from.ref)}`)
      if (!this.isExposed(next) || !this.isAllowed(next.name)) {
        refuse(`Query target is not exposed by this service: ${pathOf(from.ref)}`)
      }
      target = next
      this.root = target.elements
      this.segment(segment, this.root, 0)
    }
  }

  // Infix clauses and arguments of a path segment
  segment(segment, scope, depth) {
    if (!segment || typeof segment !== 'object') return
    this.clauses(segment, scope, undefined, depth)
    if (segment.args && typeof segment.args === 'object') {
      for (const arg of Object.values(segment.args)) this.expr(arg, scope, undefined, depth + 1)
    }
  }

  // Projection aliases are visible in having, groupBy and orderBy only.
  clauses(x, scope, aliases, depth) {
    if (x.where != null) this.xpr(x.where, scope, undefined, depth)
    if (x.having != null) this.xpr(x.having, scope, aliases, depth)
    if (x.groupBy != null) this.xpr(x.groupBy, scope, aliases, depth)
    if (x.orderBy != null) this.xpr(x.orderBy, scope, aliases, depth)
    if (x.search != null) this.xpr(x.search, scope, undefined, depth)
    if (x.limit != null) {
      if (typeof x.limit !== 'object' || Array.isArray(x.limit)) refuse(MALFORMED)
      for (const each of [x.limit.rows, x.limit.offset]) {
        if (each == null) continue
        if (each.SELECT) refuse(SUBQUERY)
        if (typeof each.val !== 'number' || Object.keys(each).length !== 1) {
          refuse('LIMIT and OFFSET must be literal numbers.')
        }
      }
    }
  }

  xpr(list, scope, aliases, depth) {
    if (!Array.isArray(list)) refuse(MALFORMED)
    for (const x of list) this.expr(x, scope, aliases, depth + 1)
  }

  columns(columns, scope, aliases, depth, dangling) {
    if (columns == null) return
    if (!Array.isArray(columns)) refuse(MALFORMED)
    for (const c of columns) {
      // A wildcard would read beyond the foreign keys of a non-exposed target.
      if (
        dangling &&
        (c === '*' || (Array.isArray(c?.ref) && c.ref.some((r) => idOf(r) === '*')))
      ) {
        refuse(
          'Wildcards are not supported on associations to entities not exposed by this service.'
        )
      }
      const projected = this.expr(c, scope, undefined, depth + 1)
      if (typeof c?.as === 'string') aliases[c.as] = projected || c
    }
  }

  expr(x, scope, aliases, depth) {
    if (depth > MAX_DEPTH) refuse(`Query nesting exceeds the maximum depth of ${MAX_DEPTH}.`)
    if (typeof x === 'string') {
      // The structured format's schema offers compound operators like 'not null'.
      if (!x.split(/\s+/).every((t) => TOKENS.has(t.toLowerCase()))) {
        refuse(`Invalid expression token: ${x}`)
      }
      return
    }
    if (!x || typeof x !== 'object' || Array.isArray(x)) refuse(MALFORMED)
    if (x.SELECT) refuse(SUBQUERY)
    if (x.SET) refuse(UNION)
    if (x.join) refuse(JOIN)
    this.alias(x.as)
    if (x.param) return

    if ('func' in x) {
      const fn = typeof x.func === 'string' ? x.func.toLowerCase() : ''
      if (!ALLOWED_FUNCTIONS.has(fn)) {
        throw new Refusal({ entity: `function '${x.func}'`, reason: 'function-not-allowed' })
      }
      // The database layer maps portable functions like tolower by their lowercase name only.
      x.func = fn
      if (x.args !== undefined) {
        if (!Array.isArray(x.args)) refuse(`Function ${x.func} expects positional arguments.`)
        this.xpr(x.args, scope, aliases, depth)
      }
      if (x.xpr !== undefined) this.xpr(x.xpr, scope, aliases, depth) // window suffix
      return
    }

    if (['ref', 'val', 'list', 'xpr'].filter((k) => k in x).length !== 1) refuse(MALFORMED)
    if ('ref' in x) return this.ref(x, scope, aliases, depth)
    if ('xpr' in x) this.xpr(x.xpr, scope, aliases, depth)
    if ('list' in x) this.xpr(x.list, scope, aliases, depth)
  }

  ref(x, scope, aliases, depth) {
    const valid = (r) => typeof idOf(r) === 'string' && idOf(r).length > 0
    if (!Array.isArray(x.ref) || !x.ref.length || !x.ref.every(valid)) {
      refuse('Malformed query: expected a non-empty reference path.')
    }
    if (x.expand !== undefined && x.inline !== undefined) refuse(MALFORMED)

    let ref = x.ref
    const head = idOf(ref[0])
    if (ref.length === 1 && DENIED_REFS.has(head.toLowerCase())) {
      throw new Refusal({ entity: head, reason: 'pseudo-column-not-allowed' })
    }
    if (head === '$self') {
      scope = this.root
      ref = ref.slice(1)
      if (!ref.length) refuse(`Invalid element reference: ${pathOf(x.ref)}`)
    } else if (head[0] === '$') {
      const n = ref.length
      if (
        !ALLOWED_PSEUDOS.has(head) ||
        !(n === 1 || (n === 2 && head === '$user' && ref[1] === 'id'))
      ) {
        refuse(`Invalid pseudo variable: ${pathOf(x.ref)}`)
      }
      if (x.expand || x.inline) refuse(MALFORMED)
      return
    } else if (
      ref.length > 1 &&
      scope === this.root &&
      head === this.subjectAlias &&
      !this.element(scope, head)
    ) {
      ref = ref.slice(1)
    }

    const nested = x.expand ?? x.inline

    // Without a model, only the structure of infix filters and nested columns can be checked.
    if (!this.definitions) {
      for (const segment of ref) this.segment(segment, null, depth)
      this.columns(nested, null, { __proto__: null }, depth)
      this.clauses(x, null, undefined, depth)
      return
    }

    let element, dangling
    for (let i = 0; i < ref.length; ++i) {
      const id = idOf(ref[i])
      const next = (i === 0 && aliases?.[id]) || this.element(scope, id)
      if (!next && dangling) {
        refuse(
          `Association '${pathOf(ref.slice(0, i))}' targets an entity not exposed by this service; only its foreign keys can be used.`
        )
      }
      if (!next) refuse(`Invalid element reference: ${pathOf(x.ref)}`)
      element = next
      const target = element.isAssociation && element._target
      dangling = !!target && !this.isExposed(target)
      if (target) scope = dangling ? element.foreignKeys : target.elements
      else scope = element.elements || element.items?.elements
      // The last segment's infix clauses are checked below, with nested projection aliases.
      if (i < ref.length - 1) this.segment(ref[i], scope, depth)
    }

    let nestedAliases
    if (nested !== undefined) {
      // Hardening, not a boundary: CAP enforces restrictions on the request target only,
      // so paths and inline (author.name, author.{name}) stay as readable as over OData.
      if (x.expand !== undefined && element.isAssociation && !this.isAllowed(element.target)) {
        throw new Refusal({ entity: pathOf(x.ref), reason: 'expand-not-allowed' })
      }
      if (!scope) refuse(`Invalid traversal of scalar element reference: ${pathOf(x.ref)}`)
      nestedAliases = { __proto__: null }
      this.columns(nested, scope, nestedAliases, depth, dangling)
    }
    this.segment(ref.at(-1), scope, depth)
    if (nested !== undefined) this.clauses(x, scope, nestedAliases, depth)
    return element
  }

  // Looks up an element without falling back to Object.prototype members.
  element(scope, id) {
    if (!scope || typeof id !== 'string' || id === '__proto__') return undefined
    if (Object.hasOwn(Object.prototype, id) && !Object.hasOwn(scope, id)) return undefined
    const element = scope[id]
    return element && typeof element === 'object' ? element : undefined
  }

  alias(as) {
    if (typeof as === 'string' && as.startsWith('$')) {
      refuse(`Aliases starting with '$' are not supported: ${as}`)
    }
  }
}

module.exports = { validateCqnTargets, ALLOWED_FUNCTIONS, ALLOWED_PSEUDOS, DENIED_REFS }
