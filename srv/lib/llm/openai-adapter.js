'use strict'
/**
 * Adapter for every provider that speaks the OpenAI Chat Completions protocol
 * (OpenAI, Gemini, Groq, Mistral, OpenRouter, DeepSeek, Azure OpenAI v1, Ollama, ...).
 *
 * All adapters share one small interface, so the orchestrator never needs to know
 * which provider it's talking to:
 *   toolDefinitions(mcpTools)  → provider-native tool list
 *   userMessage(text)          → provider-native user message
 *   complete({ system, messages, tools, maxTokens })
 *                              → { assistantMessage, text, toolCalls: [{ id, name, args, argsError }], stopReason }
 *   toolResultMessages(results)→ provider-native messages carrying tool results
 */

const { OpenAI } = require('openai')
const { cleanSchema } = require('./schema')

function createOpenAIAdapter(provider) {
  // Some gateways (e.g. Azure OpenAI) want the key in a custom header instead of a Bearer token
  const client = new OpenAI({
    apiKey: provider.apiKeyHeader ? 'unused' : provider.apiKey || 'not-needed',
    baseURL: provider.baseURL,
    defaultHeaders: provider.apiKeyHeader ? { [provider.apiKeyHeader]: provider.apiKey } : undefined,
  })
  // api.openai.com's newer models only accept max_completion_tokens; most compatible
  // servers only know max_tokens.
  const tokenParam = /api\.openai\.com/.test(provider.baseURL || '') ? 'max_completion_tokens' : 'max_tokens'

  return {
    // MCP tool → OpenAI function: name/description/inputSchema map 1:1
    toolDefinitions: (mcpTools) =>
      mcpTools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description || t.title || t.name, parameters: cleanSchema(t.inputSchema) },
      })),

    userMessage: (text) => ({ role: 'user', content: text }),

    async complete({ system, messages, tools, maxTokens }) {
      const response = await client.chat.completions.create({
        model: provider.model,
        // The system prompt is sent on every call but never stored in history
        messages: [{ role: 'system', content: system }, ...messages],
        tools: tools.length ? tools : undefined,
        tool_choice: tools.length ? 'auto' : undefined,
        [tokenParam]: maxTokens,
      })
      const choice = response.choices?.[0]
      const msg = choice?.message || {}
      const toolCalls = (msg.tool_calls || [])
        .filter((c) => c.type === 'function' || c.function)
        .map((c) => {
          // The model produces arguments as a JSON string – parse it, never pattern-match it
          let args = {}, argsError = null
          try { args = c.function.arguments ? JSON.parse(c.function.arguments) : {} } catch (e) { argsError = `Invalid JSON arguments: ${e.message}` }
          return { id: c.id, name: c.function.name, args, argsError }
        })
      return {
        // Keep only the standard fields, so the history can be replayed to any compatible server
        assistantMessage: { role: 'assistant', content: msg.content ?? '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) },
        text: typeof msg.content === 'string' ? msg.content : '',
        toolCalls,
        stopReason: choice?.finish_reason === 'length' ? 'max_tokens' : choice?.finish_reason === 'content_filter' ? 'refusal' : choice?.finish_reason || 'stop',
      }
    },

    // One "tool" message per call, linked by tool_call_id
    toolResultMessages: (results) =>
      results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content })),
  }
}

module.exports = { createOpenAIAdapter }
