'use strict'
/**
 * MCP client: connects this CAP app to the SuccessFactors Leave MCP server.
 *
 * How the connection works
 * ------------------------
 * 1. The endpoint and credentials come from server-side env vars (see config.js).
 *    The browser never sends a URL or a secret, so this service can't be used as an
 *    open relay to arbitrary hosts.
 * 2. For each unit of work we open a fresh MCP session:
 *      new StreamableHTTPClientTransport(url, { requestInit: { headers } })
 *      client.connect(transport)  → MCP `initialize` handshake
 *    and we always close it in `finally`. A chat turn reuses one session for all
 *    of its tool calls; the Inspector opens one per request.
 * 3. Auth header:
 *      basic              → Authorization: Basic base64(user:password)   (local @cap-js/mcp, mocked users)
 *      client_credentials → Authorization: Bearer <token>                (BTP / XSUAA), token cached until expiry
 *      none               → no Authorization header
 *
 * Read-only policy
 * ----------------
 * This assistant must never write to SuccessFactors. A tool is callable only if the MCP
 * server marks it `annotations.readOnlyHint === true` (describe, query) and it is
 * in MCP_ALLOWED_TOOLS when that list is set. The check is enforced here, in the one
 * place every call goes through, so neither the LLM nor the Inspector can get around it.
 */

const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client')
const { mcpConfig } = require('./config')

const CLIENT_INFO = { name: 'mcp-ai-client', version: '1.0.0' }

// ---------------------------------------------------------------------------
// OAuth2 client_credentials token (cached until shortly before it expires)
// ---------------------------------------------------------------------------
let tokenCache = { key: null, token: null, expiresAt: 0 }

async function getClientCredentialsToken({ clientId, clientSecret, tokenUrl }) {
  if (!clientId || !clientSecret || !tokenUrl) {
    throw httpError(500, 'MCP_AUTH_TYPE=client_credentials requires MCP_CLIENT_ID, MCP_CLIENT_SECRET and MCP_TOKEN_URL')
  }
  const key = `${tokenUrl}|${clientId}`
  if (tokenCache.key === key && Date.now() < tokenCache.expiresAt) return tokenCache.token

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.access_token) {
    throw httpError(502, `Token request failed (${response.status}): ${payload?.error_description || payload?.error || response.statusText}`)
  }
  const ttl = Number(payload.expires_in) || 300
  tokenCache = { key, token: payload.access_token, expiresAt: Date.now() + (ttl - 60) * 1000 }
  return payload.access_token
}

async function buildHeaders(cfg) {
  const headers = {}
  if (cfg.authType === 'basic') {
    headers.Authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`
  } else if (cfg.authType === 'client_credentials') {
    headers.Authorization = `Bearer ${await getClientCredentialsToken(cfg)}`
  } else if (cfg.authType !== 'none') {
    throw httpError(500, `Unsupported MCP_AUTH_TYPE '${cfg.authType}'. Use basic, client_credentials or none`)
  }
  if (cfg.cookie) headers.Cookie = cfg.cookie
  return headers
}

// ---------------------------------------------------------------------------
// Session helper: connect → run → always close
// ---------------------------------------------------------------------------

/**
 * Opens an MCP session, runs `work(session)` and closes the session again.
 * `session` exposes only what the rest of the app needs.
 */
async function withMcpSession(work, cfg = mcpConfig()) {
  const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
    requestInit: { headers: await buildHeaders(cfg) },
  })
  const client = new Client(CLIENT_INFO)
  try {
    await client.connect(transport) // MCP initialize handshake
  } catch (err) {
    await safeClose(client)
    throw httpError(502, `Cannot connect to MCP server at ${cfg.url}: ${err.message}`)
  }
  try {
    return await work({
      instructions: () => client.getInstructions?.() || '',
      listTools: () => listAllTools(client),
      callTool: (name, args) => callToolChecked(client, cfg, name, args),
    })
  } finally {
    await safeClose(client)
  }
}

async function safeClose(client) {
  try { await client.close() } catch { /* already closed */ }
}

/** listTools is paginated in MCP; follow nextCursor until the end. */
async function listAllTools(client) {
  const tools = []
  let cursor
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined)
    tools.push(...(page.tools || []))
    cursor = page.nextCursor
  } while (cursor)
  return tools
}

// ---------------------------------------------------------------------------
// Read-only policy
// ---------------------------------------------------------------------------

/** True when this assistant may call the tool (read-only and, if configured, allow-listed). */
function isToolAllowed(tool, cfg = mcpConfig()) {
  if (!tool || tool.annotations?.readOnlyHint !== true) return false
  return cfg.allowedTools.length === 0 || cfg.allowedTools.includes(tool.name)
}

/** Why a tool is blocked, for the Inspector UI. */
function blockedReason(tool, cfg = mcpConfig()) {
  if (tool.annotations?.readOnlyHint !== true) return 'Write operation: blocked (this client is read-only)'
  if (cfg.allowedTools.length && !cfg.allowedTools.includes(tool.name)) return 'Not in MCP_ALLOWED_TOOLS'
  return null
}

// Tool list cache: avoids a listTools round-trip on every call-policy check
let toolsCache = { url: null, at: 0, tools: null, instructions: '' }

async function getToolsCached(session, cfg) {
  const fresh = toolsCache.url === cfg.url && Date.now() - toolsCache.at < cfg.toolsCacheSeconds * 1000
  if (!fresh) {
    toolsCache = { url: cfg.url, at: Date.now(), tools: await session.listTools(), instructions: session.instructions() }
  }
  return toolsCache
}

async function callToolChecked(client, cfg, name, args) {
  const tools = toolsCache.url === cfg.url && toolsCache.tools ? toolsCache.tools : await listAllTools(client)
  const tool = tools.find((t) => t.name === name)
  if (!tool) throw httpError(404, `Unknown MCP tool '${name}'`)
  if (!isToolAllowed(tool, cfg)) throw httpError(403, `Tool '${name}' is not allowed: ${blockedReason(tool, cfg)}`)
  return client.callTool({ name, arguments: args || {} })
}

// ---------------------------------------------------------------------------
// Public API used by the CAP services
// ---------------------------------------------------------------------------

/** Discover tools (+ server instructions), annotated with the read-only policy. */
async function discover({ refresh = false } = {}) {
  const cfg = mcpConfig()
  if (refresh) toolsCache.at = 0
  return withMcpSession(async (session) => {
    const { tools, instructions } = await getToolsCached(session, cfg)
    return {
      url: cfg.url,
      instructions,
      tools: tools.map((t) => ({ ...t, allowed: isToolAllowed(t, cfg), blockedReason: blockedReason(t, cfg) })),
    }
  }, cfg)
}

/** Call one tool (Inspector). */
async function callTool(name, args) {
  const cfg = mcpConfig()
  return withMcpSession(async (session) => {
    await getToolsCached(session, cfg) // make sure the policy check has the tool list
    return session.callTool(name, args)
  }, cfg)
}

/**
 * Opens one session for a whole chat turn and hands the orchestrator:
 *   tools         – only the allowed (read-only) tools
 *   instructions  – the MCP server's own usage instructions
 *   callTool()    – policy-checked tool execution
 */
async function withChatSession(work) {
  const cfg = mcpConfig()
  return withMcpSession(async (session) => {
    const { tools, instructions } = await getToolsCached(session, cfg)
    return work({ tools: tools.filter((t) => isToolAllowed(t, cfg)), instructions, callTool: session.callTool })
  }, cfg)
}

function httpError(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

module.exports = { discover, callTool, withChatSession, isToolAllowed, blockedReason, httpError }
