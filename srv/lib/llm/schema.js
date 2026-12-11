'use strict'

/**
 * MCP tools describe their input as JSON Schema. LLM APIs accept that schema
 * directly as the function's parameters, minus a few meta keys some providers reject.
 */
function cleanSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} }
  const { $schema, $id, ...rest } = schema // eslint-disable-line no-unused-vars
  return { type: 'object', properties: {}, ...rest }
}

module.exports = { cleanSchema }
