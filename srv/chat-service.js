'use strict'
const cds = require('@sap/cds')
const { chatConfig } = require('./lib/config')
const { withChatSession } = require('./lib/mcp-client')
const { getAdapter } = require('./lib/llm')
const { listProviders, defaultProviderName, publicInfo } = require('./lib/llm/providers')
const { runTurn } = require('./lib/orchestrator')
const guardrails = require('./lib/guardrails')
const sessions = require('./lib/sessions')

const LOG = cds.log('chat-service')

/**
 * Handlers of the AI Chat API. A turn goes:
 *   input guardrail → pick LLM adapter → open MCP session → orchestrator loop → commit history
 */
module.exports = class ChatService extends cds.ApplicationService {
  init() {
    this.on('providers', () =>
      JSON.stringify({ providers: listProviders().map(publicInfo), defaultProvider: defaultProviderName() }),
    )

    this.on('ask', async (req) => {
      const cfg = chatConfig()
      const { sessionId, message, provider, model } = req.data

      // Layer 1 guardrail: runs before any LLM or MCP call
      const input = guardrails.checkInput(message, cfg)
      if (!input.ok && input.error) return req.reject(input.status, input.error)

      let adapter
      try {
        adapter = getAdapter(provider, model)
      } catch (e) {
        return req.reject(e.status || 400, e.message)
      }
      const session = sessions.getSession(sessionId, `${adapter.provider}|${adapter.model}`, cfg)
      const meta = { sessionId: session.id, provider: adapter.provider, model: adapter.model }

      if (!input.ok) {
        // Blocked by the input filter: answer with the standard refusal, no LLM call
        return JSON.stringify({ ...meta, reply: input.refusal, refused: true, toolCalls: [] })
      }
      if (session.messages.length >= cfg.maxSessionMessages) {
        return req.reject(409, 'This conversation is getting long. Please start a new chat.')
      }

      try {
        const result = await withChatSession((mcp) => runTurn({ message: input.text, session, adapter, mcp, cfg }))
        sessions.appendTurn(session, result.newMessages) // commit only after a successful turn
        LOG.info(`turn ${session.id} via ${meta.provider}/${meta.model}: ${result.toolCalls.length} tool call(s)${result.refused ? ', refused' : ''}`)
        return JSON.stringify({ ...meta, reply: result.reply, refused: result.refused, toolCalls: result.toolCalls })
      } catch (e) {
        LOG.error(`turn failed via ${meta.provider}/${meta.model}:`, e.message)
        return req.reject(e.status && e.status < 600 ? e.status : 502, llmErrorMessage(e))
      }
    })

    this.on('reset', (req) => sessions.resetSession(req.data.sessionId))

    return super.init()
  }
}

/** Short, readable error messages for provider errors (auth, rate limits, unknown model). */
function llmErrorMessage(e) {
  if (e.status === 401 || e.status === 403) return `LLM provider rejected the credentials (${e.status}). Check the API key in .env.`
  if (e.status === 404) return `LLM provider returned 404, so the model or base URL is probably wrong: ${e.message}`
  if (e.status === 429) return 'The LLM provider is rate-limiting requests. Please wait a moment and try again.'
  return e.message
}
