'use strict'
const cds = require('@sap/cds')
const mcp = require('./lib/mcp-client')

const LOG = cds.log('mcp-service')

/** Handlers of the MCP Tools Inspector API. Thin: all MCP logic lives in lib/mcp-client.js. */
module.exports = class McpService extends cds.ApplicationService {
  init() {
    this.on('listTools', async (req) => {
      try {
        return JSON.stringify(await mcp.discover({ refresh: !!req.data.refresh }))
      } catch (e) {
        return fail(req, e)
      }
    })

    this.on('callTool', async (req) => {
      const { name } = req.data
      if (!name) return req.reject(400, 'Missing tool name')
      let args = {}
      try {
        args = req.data.arguments ? JSON.parse(req.data.arguments) : {}
      } catch (e) {
        return req.reject(400, `arguments is not valid JSON: ${e.message}`)
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) return req.reject(400, 'arguments must be a JSON object')
      try {
        return JSON.stringify(await mcp.callTool(name, args))
      } catch (e) {
        return fail(req, e)
      }
    })

    return super.init()
  }
}

function fail(req, e) {
  LOG.error(e.message)
  return req.reject(e.status || 502, e.message)
}
