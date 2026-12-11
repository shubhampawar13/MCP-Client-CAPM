'use strict'
/**
 * Custom server bootstrap: CORS for the Leave Manager app, which runs on another origin
 * and embeds the AI Chat.
 *
 * CORS_ALLOWED_ORIGINS=http://localhost:4005,https://my-approuter.cfapps...  (comma-separated)
 * In development CAP's own CORS middleware is also active.
 */
const cds = require('@sap/cds')

const origins = new Set((process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean))

cds.on('bootstrap', (app) => {
  if (!origins.size) return
  app.use((req, res, next) => {
    if (origins.has(req.headers.origin)) {
      res.set('access-control-allow-origin', req.headers.origin)
      res.set('vary', 'Origin')
      if (req.method === 'OPTIONS') {
        return res
          .set('access-control-allow-methods', 'GET,POST,OPTIONS')
          .set('access-control-allow-headers', 'Content-Type, Authorization, X-Requested-With')
          .status(204)
          .end()
      }
    }
    next()
  })
})

module.exports = cds.server
