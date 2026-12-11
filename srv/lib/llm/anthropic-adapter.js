'use strict'
/**
 * Adapter for Anthropic Claude (Messages API, official @anthropic-ai/sdk).
 * Same interface as openai-adapter.js.
 *
 * Notes
 *  - The full `response.content` (including thinking blocks) is appended to the history
 *    unchanged. The history is append-only, which is what current Claude models expect
 *    when earlier turns are replayed.
 *  - On the newest models a policy refusal can be handed to a fallback model on the
 *    server side (`fallbacks: "default"`), so the chat doesn't just stop. Other models are
 *    called without it.
 *  - Optional env: ANTHROPIC_EFFORT=low|medium|high|xhigh|max (thinking depth / cost).
 */

const Anthropic = require('@anthropic-ai/sdk').default
const { cleanSchema } = require('./schema')

// Models that accept the server-side refusal fallback ("default" form)
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'])
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

function createAnthropicAdapter(provider, env = process.env) {
  const client = new Anthropic({ apiKey: provider.apiKey, baseURL: provider.baseURL || undefined })
  const useFallback = FALLBACK_MODELS.has(provider.model)
  const effort = env[`${provider.name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_EFFORT`] || env.ANTHROPIC_EFFORT

  return {
    // MCP tool → Claude tool: name/description/input_schema map 1:1
    toolDefinitions: (mcpTools) =>
      mcpTools.map((t) => ({ name: t.name, description: t.description || t.title || t.name, input_schema: cleanSchema(t.inputSchema) })),

    userMessage: (text) => ({ role: 'user', content: text }),

    async complete({ system, messages, tools, maxTokens }) {
      const params = {
        model: provider.model,
        max_tokens: maxTokens,
        system,
        messages,
        tools,
        cache_control: { type: 'ephemeral' }, // caches system prompt + tools across turns
        ...(effort ? { output_config: { effort } } : {}),
      }
      const response = useFallback
        ? await client.beta.messages.create({ ...params, betas: [FALLBACK_BETA], fallbacks: 'default' })
        : await client.messages.create(params)

      const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
      // tool_use.input is already a parsed object
      const toolCalls = response.content
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, args: b.input || {}, argsError: null }))

      return {
        assistantMessage: { role: 'assistant', content: response.content },
        text,
        toolCalls,
        stopReason: response.stop_reason === 'tool_use' ? 'tool_calls' : response.stop_reason,
      }
    },

    // All results of one turn go back together in ONE user message
    toolResultMessages: (results) => [
      {
        role: 'user',
        content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, is_error: !!r.isError })),
      },
    ],
  }
}

module.exports = { createAnthropicAdapter }
