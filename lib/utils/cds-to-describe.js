const cds = require('@sap/cds')

const { resolveI18n } = require('./tools-shared')

function getDescription(obj, locale) {
  locale = locale || cds.context?.locale || 'en'

  const title = cds.i18n.labels.at(obj)
  const description = resolveI18n(obj['@description'], locale)
  const doc = obj.doc

  const parts = [title, description, doc].filter(Boolean)
  if (parts.length > 0) return parts.join('. ')
}

function parseBound(bound) {
  if (typeof bound === 'number' || typeof bound === 'string')
    return { value: bound, exclusive: false }
  if (typeof bound === 'object' && bound?.['='] === '_') return { value: null, exclusive: false }
  if (typeof bound === 'object' && 'val' in bound) return { value: bound.val, exclusive: true }
  return { value: null, exclusive: false }
}

function parseAssertRange(range) {
  if (!Array.isArray(range) || range.length !== 2) return null

  const min = parseBound(range[0])
  const max = parseBound(range[1])

  const left = min.value === null ? '(-∞' : (min.exclusive ? '(' : '[') + min.value
  const right = max.value === null ? '+∞)' : max.value + (max.exclusive ? ')' : ']')

  return {
    min: min.value,
    minExclusive: min.exclusive,
    max: max.value,
    maxExclusive: max.exclusive,
    text: `${left}, ${right}`
  }
}

function describeParameter(param, model, renderTypeRef, depth = 0) {
  let definition = param
  const seen = new Set()
  while (typeof definition.type === 'string' && !seen.has(definition.type)) {
    seen.add(definition.type)
    const typeDef = model.definitions[definition.type]
    if (!typeDef) break
    definition = { ...typeDef, ...definition, type: typeDef.type }
  }

  const output = {
    type: renderTypeRef(param, model),
    notNull: definition.notNull || definition['@mandatory'] || false,
    description: getDescription(definition) || null
  }
  if (definition.enum) {
    output.enum = Object.fromEntries(
      Object.entries(definition.enum).map(([key, { val }]) => [key, val])
    )
  }
  if (definition['@assert.range']) {
    const range = parseAssertRange(definition['@assert.range'])
    output.range = range?.text || definition['@assert.range']
  }
  if (definition['@assert.format']) output.format = definition['@assert.format']

  if (depth >= (cds.env.mcp?.type_depth_limit ?? 20)) return output
  if (definition.items) {
    output.items = describeParameter(definition.items, model, renderTypeRef, depth + 1)
  } else if (definition.elements) {
    output.elements = Object.fromEntries(
      Object.entries(definition.elements).map(([name, element]) => [
        name,
        describeParameter(element, model, renderTypeRef, depth + 1)
      ])
    )
  }
  return output
}

module.exports = { getDescription, parseAssertRange, describeParameter }
