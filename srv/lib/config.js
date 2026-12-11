'use strict'
/**
 * Central place for all environment-driven settings.
 *
 * Everything that changes between machines (MCP endpoint, credentials, LLM keys,
 * limits) is read from environment variables here. In development CAP loads `.env`
 * from the project root automatically, so nothing secret lives in code or package.json.
 */

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d)
const list = (v, d = []) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : d)

function mcpConfig(env = process.env) {
  return {
    // The MCP endpoint of the SuccessFactors leave app (@cap-js/mcp)
    url: env.MCP_URL || 'http://localhost:4005/mcp/leave-management',
    // basic | client_credentials | none
    authType: (env.MCP_AUTH_TYPE || 'basic').toLowerCase(),
    username: env.MCP_USERNAME ?? 'alice',
    password: env.MCP_PASSWORD ?? '',
    clientId: env.MCP_CLIENT_ID,
    clientSecret: env.MCP_CLIENT_SECRET,
    tokenUrl: env.MCP_TOKEN_URL,
    cookie: env.MCP_COOKIE,
    // How long the discovered tool list is cached (seconds)
    toolsCacheSeconds: num(env.MCP_TOOLS_CACHE_SECONDS, 60),
    // Optional explicit allow-list. Empty = every tool the server marks readOnlyHint: true
    allowedTools: list(env.MCP_ALLOWED_TOOLS),
  }
}

function chatConfig(env = process.env) {
  return {
    maxToolRounds: num(env.CHAT_MAX_TOOL_ROUNDS, 6), // LLM ⇄ tool iterations per user message
    maxInputChars: num(env.CHAT_MAX_INPUT_CHARS, 2000), // longest accepted user prompt
    maxToolResultChars: num(env.CHAT_MAX_TOOL_RESULT_CHARS, 20000), // tool output passed back to the LLM
    maxTokens: num(env.LLM_MAX_TOKENS, 8000), // max output tokens per LLM call
    sessionTtlMinutes: num(env.CHAT_SESSION_TTL_MINUTES, 30),
    maxSessionMessages: num(env.CHAT_MAX_SESSION_MESSAGES, 80),
  }
}

module.exports = { mcpConfig, chatConfig, list, num }
