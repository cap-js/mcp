/**
 * CQN validation for the MCP query tool:
 *   1. A single FROM target that is an entity of this service, readable by the user.
 *   2. No subqueries, joins or unions anywhere.
 *   3. References resolve within the service; associations to entities the service
 *      does not expose, or hides with @cds.api.ignore, may only be used for their
 *      foreign keys.
 *   4. Functions and pseudo variables from an allowlist; no database pseudo-columns.
 *   5. LIMIT and OFFSET are non-negative integer literals.
 *   6. Expand targets must be readable by the user (hardening beyond CAP, which
 *      enforces restrictions on the request target only).
 *   7. Elements annotated with @cds.api.ignore cannot be referenced.
 *
 * Modifies the query in place: function names are lowercased, and wildcards
 * exclude @cds.api.ignore elements.
 *
 * @param {object} cqn - CQN object with .SELECT
 * @param {object} opts { allowedEntities, serviceName, definitions }
 * @returns {{ valid, entity?, reason?, message? }}
 */
const cds = require('@sap/cds')

function validateCqnTargets(cqn, { allowedEntities, serviceName, definitions } = {}) {
  const allowed =
    allowedEntities instanceof Set
      ? allowedEntities
      : Array.isArray(allowedEntities)
        ? new Set(allowedEntities)
        : new Set(Object.keys(allowedEntities || {}))

  try {
    // References can only be checked against a model, so there is no weaker mode without one.
    if (!definitions) refuse('Query validation requires the service model.')
    new Validator(allowed, serviceName, definitions).query(cqn)
    return { valid: true }
  } catch (e) {
    if (e instanceof Refusal) return e.result
    throw e
  }
}

// CAP's portable functions plus value functions that only transform values of the
// current row, matched case-insensitively because CQL keeps the user's spelling.
// Excludes functions that reveal database identity (current_user, session_user, sysuuid).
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

// $user only as `$user` or `$user.id`.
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
  both leading trailing from
`
    .trim()
    .split(/\s+/)
)

// Cheap guard against deeply nested expressions; legitimate queries stay far below.
const MAX_DEPTH = 64

const SUBQUERY =
  'Subqueries are not supported. Use path expressions (author.name) or exists with an infix filter (exists author[name = ...]) instead, or run separate queries.'
const JOIN =
  'Joins are not supported. Follow associations with path expressions (author.name) instead, or run separate queries.'
const UNION = 'Unions are not supported. Run separate queries instead.'
const MALFORMED = 'Malformed query: invalid expression.'
const DESCRIBE = 'Use the describe tool to see the available elements.'
const SORT = new Set(['asc', 'desc'])
const NULLS = new Set(['first', 'last'])
const CAST_KEYS = new Set(['type', 'length', 'precision', 'scale', 'srid'])
// Scalar built-in types only: the database layer fails on anything else, some with a TypeError.
const CAST_TYPES = new Set(
  Object.keys(cds.builtin.types).filter(
    (t) => t.startsWith('cds.') && !['cds.Association', 'cds.Composition', 'cds.Map'].includes(t)
  )
)
// Stands in for columns without an element, e.g. count(*), so their aliases resolve as scalars.
const SCALAR = Object.freeze({})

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
    this.foreignKeyScopes = new WeakSet()
  }

  isAllowed(name) {
    if (this.allowed.has(name)) return true
    if (this.serviceName && name.startsWith(this.namespace)) {
      return this.allowed.has(name.slice(this.namespace.length))
    }
    return false
  }

  // Entities hidden with @cds.api.ignore aren't in the API, so paths can't navigate into them either.
  isExposed(target) {
    return (
      !!target?.name?.startsWith(this.namespace) &&
      this.definitions[target.name] === target &&
      !target['@cds.api.ignore']
    )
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
    this.excludeIgnored(q, this.root, q.columns)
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
    const local = name.startsWith(this.namespace) ? name.slice(this.namespace.length) : name
    let target = this.definitions[this.namespace + local]
    if (target?.kind !== 'entity' || !target.elements) throw new Refusal({ entity: name })
    this.root = target.elements
    this.segment(head, this.root, 0)

    for (const segment of tail) {
      const element = this.visible(target.elements, idOf(segment), from.ref)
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
        // A negative LIMIT means no limit on some databases.
        if (!Number.isInteger(each.val) || each.val < 0 || Object.keys(each).length !== 1) {
          refuse('LIMIT and OFFSET must be non-negative integer literals.')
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
      // Function names are lowercased below; the alias keeps the result column as spelled.
      if (typeof c?.func === 'string' && c.as === undefined && c.func !== c.func.toLowerCase()) {
        c.as = c.func
      }
      const projected = this.expr(c, scope, undefined, depth + 1) || SCALAR
      const name = typeof c?.as === 'string' ? c.as : this.implicitName(c, scope)
      if (name && !(name in aliases)) aliases[name] = projected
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
    this.modifiers(x)
    if (x.param) {
      const extra = Object.keys(x).filter((k) => !['param', 'ref', 'as'].includes(k))
      const name = Array.isArray(x.ref) && x.ref.length === 1 && x.ref[0]
      if (extra.length || typeof name !== 'string') refuse(MALFORMED)
      return
    }

    const kinds = ['func', 'ref', 'val', 'list', 'xpr', '#'].filter((k) => k in x)
    if ('args' in x && !('func' in x)) refuse(MALFORMED)
    if ('func' in x) {
      if (kinds.some((k) => k !== 'func' && k !== 'xpr')) refuse(MALFORMED)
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

    if (kinds.length !== 1) refuse(MALFORMED)
    if ('#' in x && (typeof x['#'] !== 'string' || !x['#'])) refuse(MALFORMED)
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
    // Segments that are dropped below would carry infix filters nobody checks.
    let stripped = false
    if (head === '$self') {
      if (typeof ref[0] !== 'string') refuse(MALFORMED)
      scope = this.root
      ref = ref.slice(1)
      stripped = true
      if (!ref.length) refuse(`Invalid element reference: ${pathOf(x.ref)}. ${DESCRIBE}`)
    } else if (head[0] === '$') {
      const n = ref.length
      if (
        !ALLOWED_PSEUDOS.has(head) ||
        !ref.every((r) => typeof r === 'string') ||
        !(n === 1 || (n === 2 && head === '$user' && ref[1] === 'id'))
      ) {
        refuse(
          `Invalid pseudo variable: ${pathOf(x.ref)}. Supported are $user.id, $locale, $now, $at and $search.`
        )
      }
      if (x.expand || x.inline) refuse(MALFORMED)
      return
    } else if (
      ref.length > 1 &&
      scope === this.root &&
      head === this.subjectAlias &&
      !this.element(scope, head)
    ) {
      if (typeof ref[0] !== 'string') refuse(MALFORMED)
      ref = ref.slice(1)
      stripped = true
    }

    const nested = x.expand ?? x.inline

    let element, dangling
    for (let i = 0; i < ref.length; ++i) {
      const id = idOf(ref[i])
      // Elements take precedence over column aliases, as in CAP's query compiler;
      // otherwise an alias could stand in for an association that CAP then follows.
      const next =
        this.visible(scope, id, x.ref) ||
        (i === 0 && !stripped && ref.length === 1 && aliases?.[id])
      if (!next && dangling) {
        refuse(
          `Association '${pathOf(ref.slice(0, i))}' targets an entity not exposed by this service; only its foreign keys can be used.`
        )
      }
      if (!next && this.foreignKeyScopes.has(scope)) {
        refuse(
          `'${id}' is not a foreign key: associations to entities not exposed by this service can only be used for their foreign keys.`
        )
      }
      if (!next) refuse(`Invalid element reference: ${pathOf(x.ref)}. ${DESCRIBE}`)
      element = next
      const target = element !== SCALAR && element.isAssociation && element._target
      dangling = !!target && !this.isExposed(target)
      if (target) {
        scope = dangling ? element.foreignKeys : target.elements
        if (dangling && scope) this.foreignKeyScopes.add(scope)
      } else if (element === SCALAR) scope = undefined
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
    if (nested !== undefined) {
      this.clauses(x, scope, nestedAliases, depth)
      this.excludeIgnored(x, scope, nested)
    }
    return element
  }

  // Ignored elements are refused, not skipped: with an alias of the same name as fallback,
  // CAP would still resolve the reference to the ignored element.
  visible(scope, id, ref) {
    const element = this.element(scope, id)
    if (element?.['@cds.api.ignore']) {
      refuse(`Invalid element reference: ${pathOf(ref)}. ${DESCRIBE}`)
    }
    return element
  }

  // Explicit or implicit wildcards (no columns) would otherwise return ignored elements.
  excludeIgnored(owner, scope, columns) {
    if (owner.excluding !== undefined) {
      if (!Array.isArray(owner.excluding) || !owner.excluding.every((e) => typeof e === 'string')) {
        refuse(MALFORMED)
      }
    }
    const wildcard =
      !columns?.length ||
      columns.some((c) => c === '*' || (c?.ref?.length === 1 && c.ref[0] === '*'))
    if (!wildcard || !scope) return
    const ignored = []
    for (const name in scope) if (scope[name]?.['@cds.api.ignore']) ignored.push(name)
    if (ignored.length) owner.excluding = [...new Set([...(owner.excluding || []), ...ignored])]
  }

  // The result column name CAP derives for an unaliased column, e.g. count for count(*)
  // and author_name for author.name or b.author.name; ORDER BY and HAVING can refer to it.
  implicitName(c, scope) {
    if (!c || typeof c !== 'object') return
    if (typeof c.func === 'string') return c.func
    if (!Array.isArray(c.ref) || !c.ref.every((r) => typeof idOf(r) === 'string')) return
    let ref = c.ref
    const head = idOf(ref[0])
    if (
      ref.length > 1 &&
      scope === this.root &&
      (head === '$self' || (head === this.subjectAlias && !this.element(scope, head)))
    ) {
      ref = ref.slice(1)
    }
    return ref.map(idOf).join('_')
  }

  // Looks up an element without falling back to Object.prototype members.
  element(scope, id) {
    if (!scope || typeof id !== 'string' || id === '__proto__') return undefined
    if (Object.hasOwn(Object.prototype, id) && !Object.hasOwn(scope, id)) return undefined
    const element = scope[id]
    return element && typeof element === 'object' ? element : undefined
  }

  // Keys that reach SQL as written: sort order, nulls ordering and cast types.
  modifiers(x) {
    if (x.sort !== undefined && !(typeof x.sort === 'string' && SORT.has(x.sort.toLowerCase()))) {
      refuse(MALFORMED)
    }
    if (
      x.nulls !== undefined &&
      !(typeof x.nulls === 'string' && NULLS.has(x.nulls.toLowerCase()))
    ) {
      refuse(MALFORMED)
    }
    if (x.cast !== undefined) {
      const c = x.cast
      if (!c || typeof c !== 'object' || Array.isArray(c)) refuse(MALFORMED)
      for (const [k, v] of Object.entries(c)) {
        if (!CAST_KEYS.has(k)) refuse(MALFORMED)
        const known = typeof v === 'string' && CAST_TYPES.has(v.startsWith('cds.') ? v : 'cds.' + v)
        if (k === 'type' ? !known : !Number.isInteger(v)) {
          refuse(MALFORMED)
        }
      }
    }
  }

  alias(as) {
    if (typeof as === 'string' && as.startsWith('$')) {
      refuse(`Aliases starting with '$' are not supported: ${as}`)
    }
  }
}

module.exports = { validateCqnTargets, ALLOWED_FUNCTIONS, ALLOWED_PSEUDOS, DENIED_REFS }
