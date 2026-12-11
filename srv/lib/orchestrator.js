'use strict'
/**
 * LLM orchestration: one chat turn = prompt → tool calls → tool results → answer.
 *
 *   user prompt
 *      │  guardrails.checkInput           (layer 1: deterministic input checks)
 *      ▼
 *   LLM(system prompt + history + tools)  (layer 2: scope rules in the system prompt)
 *      │  wants tools? ── yes ──► execute each call on the MCP server (read-only, policy-checked)
 *      │                          append results, ask the LLM again (max N rounds)
 *      ▼  no
 *   guardrails.checkOutput                (layer 3: marker → fixed refusal)
 *      ▼
 *   { reply (Markdown), toolCalls trace }
 *
 * Provider-agnostic: `adapter` hides the OpenAI vs Anthropic message formats.
 * Testable: `mcp` and `adapter` are injected, so tests can use stubs.
 */

const guardrails = require('./guardrails')

/**
 * @param {object} p
 * @param {string}  p.message   user prompt (already checked by guardrails.checkInput)
 * @param {object}  p.session   { messages: [] } – committed history (provider-native)
 * @param {object}  p.adapter   LLM adapter (see llm/openai-adapter.js for the interface)
 * @param {object}  p.mcp       { tools, instructions, callTool(name, args) }
 * @param {object}  p.cfg       chatConfig()
 * @returns {Promise<{ reply: string, refused: boolean, toolCalls: object[], newMessages: object[], stopReason?: string }>}
 */
async function runTurn({ message, session, adapter, mcp, cfg }) {
  // Map the MCP tools onto the provider's function-calling format, sorted by name so the
  // tool list is identical on every call (better prompt caching)
  const mcpTools = [...mcp.tools].sort((a, b) => a.name.localeCompare(b.name))
  const tools = adapter.toolDefinitions(mcpTools)
  const allowed = new Set(mcpTools.map((t) => t.name))
  const system = guardrails.buildSystemPrompt({ serverInstructions: mcp.instructions, toolNames: [...allowed] })

  // Messages of this turn are collected separately and only committed if the turn succeeds,
  // so a failed turn never leaves half a tool exchange in the history
  const turn = [adapter.userMessage(message)]
  const trace = []

  for (let round = 0; round < cfg.maxToolRounds; round++) {
    const res = await adapter.complete({ system, messages: [...session.messages, ...turn], tools, maxTokens: cfg.maxTokens })
    turn.push(res.assistantMessage)

    if (!res.toolCalls.length) {
      // Final answer: run the output guardrail
      let { reply, refused } = guardrails.checkOutput(res.text)
      if (res.stopReason === 'max_tokens') reply += '\n\n_(The answer was cut off because it was too long. Ask for fewer records or columns.)_'
      if (res.stopReason === 'refusal' && !res.text) reply = guardrails.REFUSAL_MESSAGE
      return { reply, refused, toolCalls: trace, newMessages: turn, stopReason: res.stopReason }
    }

    // Execute the requested tool calls in order. The MCP server asks for describe → query
    // to be sequential, so we don't parallelise.
    const results = []
    for (const call of res.toolCalls) {
      results.push(await executeToolCall(call, { allowed, mcp, cfg, trace }))
    }
    turn.push(...adapter.toolResultMessages(results))
  }

  // Too many rounds: don't commit (the history would end in an open tool exchange)
  const err = new Error(`The question needed more than ${cfg.maxToolRounds} tool steps. Please ask something more specific.`)
  err.status = 422
  err.toolCalls = trace
  throw err
}

/** Runs one tool call against MCP and turns the outcome into a tool result for the LLM. */
async function executeToolCall(call, { allowed, mcp, cfg, trace }) {
  const started = Date.now()
  const entry = { name: call.name, args: call.args, ok: false }
  let content, isError = true
  try {
    if (call.argsError) throw new Error(call.argsError)
    // Second line of defence: the model may only call tools it was offered
    if (!allowed.has(call.name)) throw new Error(`Tool '${call.name}' is not available. This assistant is read-only.`)
    const result = await mcp.callTool(call.name, call.args)
    content = toolResultText(result)
    isError = !!result.isError
    entry.ok = !isError
  } catch (e) {
    content = e.message
    entry.error = e.message
  }
  if (content.length > cfg.maxToolResultChars) {
    content = content.slice(0, cfg.maxToolResultChars) + `\n…[truncated ${content.length - cfg.maxToolResultChars} characters; narrow the query]`
  }
  entry.ms = Date.now() - started
  entry.preview = content.slice(0, 1500)
  trace.push(entry)
  return { id: call.id, name: call.name, content, isError }
}

/** MCP CallToolResult → plain text for the LLM (text parts, else structured content). */
function toolResultText(result) {
  const texts = (result?.content || []).filter((c) => c.type === 'text').map((c) => c.text)
  if (texts.length) return texts.join('\n')
  if (result?.structuredContent) return JSON.stringify(result.structuredContent)
  return JSON.stringify(result?.content ?? result ?? null)
}

module.exports = { runTurn, toolResultText }
