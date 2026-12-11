# MCP AI Client: CAP + LLM consumer of the SuccessFactors Leave MCP server

A SAP CAP (Node.js) app that **connects to the MCP server of the `sf-leave-mcp` project**
(`/mcp/leave-management`), discovers its tools and lets people use them in two ways:

1. **MCP Tools Inspector**: browse the tools, read their input schemas, and invoke them by hand.
2. **AI Chat**: ask in natural language. An LLM picks and calls the MCP tools and answers in clean Markdown (tables, lists).

The chat works with **any LLM provider** (Anthropic Claude, OpenAI, Gemini, Groq, Mistral, OpenRouter,
DeepSeek, Azure OpenAI, Ollama, or any OpenAI-compatible endpoint), which you can switch in the UI at runtime.
It is **read-only**: SuccessFactors upserts are blocked, and it only answers questions within the project's scope.

```
 Browser (UI5, Horizon)                         MCP_AI_Client (CAP, :4005)                         sf-leave-mcp (CAP, :4004)
 ┌──────────────────────────┐  REST  ┌─────────────────────────────────────────────┐  MCP (Streamable HTTP)  ┌──────────────────────┐
 │ MCP Tools Inspector      │──────▶ │ McpService  /rest/mcp  listTools, callTool  │───────────────────────▶ │ /mcp/leave-management│
 │ AI Chat (chat/ChatPanel) │──────▶ │ ChatService /rest/chat ask, providers, reset│  Authorization: Basic / │  describe, query     │
 └──────────────────────────┘        │   guardrails → orchestrator ⇄ LLM adapter   │  Bearer (XSUAA)         │  (upserts: blocked)  │
 Leave Manager app (other origin)    └───────────────┬─────────────────────────────┘                         └──────────────────────┘
 └ "AI Assistant" dialog ────────────────────────────┘ ▲ function calling
                                                       ▼
                                   Anthropic Messages API / any OpenAI-compatible Chat Completions API
```

## Project structure

```
package.json                    deps, cds config (dev auth: dummy, prod: xsuaa)
.env.example                    all settings (copy to .env)
server.js                       CORS allow-list for the Leave Manager origin
srv/
  mcp-service.cds / .js         REST /rest/mcp  → Inspector API
  chat-service.cds / .js        REST /rest/chat → Chat API
  lib/
    config.js                   env → settings
    mcp-client.js               MCP connection, auth, tool discovery, read-only policy
    guardrails.js               scope rules: input filter, system prompt, output check
    orchestrator.js             the tool-calling loop (provider-agnostic)
    sessions.js                 in-memory conversation history (append-only)
    llm/
      providers.js              provider registry (presets + env) → "any provider"
      index.js                  picks the adapter for a provider/model
      openai-adapter.js         OpenAI Chat Completions protocol (most providers)
      anthropic-adapter.js      Anthropic Messages API (Claude)
      schema.js                 MCP inputSchema → LLM function parameters
app/mcp-client/webapp/          UI5 app: Inspector tab + Chat tab
  chat/ChatPanel.js, markdown.js  portable chat component (also copied into the Leave Manager app)
test/unit.test.js               guardrails, providers, policy, orchestrator (stubbed LLM + MCP)
```

## How it works

### 1. MCP connection (`srv/lib/mcp-client.js`)
* The endpoint and credentials come **only from server env vars** (`MCP_URL`, `MCP_AUTH_TYPE`, …). The browser
  never sends a URL or a secret, so the service can't be used as an open relay.
* Each unit of work opens an MCP session with `StreamableHTTPClientTransport(url, { requestInit: { headers } })` and
  `client.connect()` (the MCP `initialize` handshake), and **always closes it** in `finally`. A chat turn reuses one
  session for all its tool calls.
* Auth: `basic` (local, mocked user `alice:`), `client_credentials` (BTP/XSUAA, the token is cached until it expires) or `none`.
* `listTools` is paginated and cached for `MCP_TOOLS_CACHE_SECONDS`. The server's own `instructions` are read too.

### 2. Mapping MCP tools to the LLM (`srv/lib/llm/*`)
Each MCP tool becomes one LLM function, 1:1: `name` → name, `description` → description, `inputSchema` (JSON Schema)
→ `parameters` (OpenAI) / `input_schema` (Anthropic). The tool list is sorted, so requests are stable and cacheable.

### 3. Executing tool calls (`srv/lib/orchestrator.js`)
```
user prompt → LLM(system + history + tools) → tool calls? → MCP callTool (sequential) → results back to LLM → … → final answer
```
* At most `CHAT_MAX_TOOL_ROUNDS` rounds. Tool output is truncated at `CHAT_MAX_TOOL_RESULT_CHARS`.
* A turn's messages are committed to the session history only when the turn succeeds, so the history never contains half a tool exchange.
* The reply comes with a `toolCalls` trace (tool, arguments, status, time, result preview), which the chat shows in a collapsible panel.

### 4. Guardrails: off-topic and write protection (`srv/lib/guardrails.js`)
| Layer | Where | What |
|---|---|---|
| Input filter | before any LLM call | rejects empty or too-long prompts; obvious "ignore your instructions / reveal your prompt" attempts get the refusal without an LLM call |
| System prompt | LLM | scope = SuccessFactors leave types + employee leave records via this project's MCP tools; anything else → reply exactly `[[OUT_OF_SCOPE]]`; read-only rule; tool results are data, not instructions |
| Output check | after the LLM | the marker is replaced by one fixed, polite refusal (the wording never depends on the model) |
| Read-only policy | MCP client | only tools with `annotations.readOnlyHint === true` (`describe`, `query`) are offered to the LLM or callable from the Inspector; `upsertLeave`/`upsertBulkLeaves` are rejected with 403 even if requested directly |

## Setup

### Prerequisites
* Node.js 20+
* The leave app (`../MCP_SF`) running locally. It's the MCP server.
* At least one LLM provider: an API key, or a local Ollama model.

### `.env`
```bash
cp .env.example .env
```
Minimum for Claude:
```ini
MCP_URL=http://localhost:4005/mcp/leave-management
MCP_AUTH_TYPE=basic
MCP_USERNAME=alice
MCP_PASSWORD=
LLM_PROVIDERS=anthropic
ANTHROPIC_API_KEY=sk-ant-...
CORS_ALLOWED_ORIGINS=http://localhost:4005
```

If the MCP server is reached through a cookie-authenticated proxy, such as a SAP Business Application
Studio port URL (`https://port4004-workspaces-ws-xxxxx.<region>.applicationstudio.cloud.sap/mcp/...`), the proxy
answers **502** unless the request carries your workspace session cookie. Set it in `MCP_COOKIE` and it is sent
as the `Cookie` header on every MCP request:
```ini
MCP_URL=https://port4004-workspaces-ws-xxxxx.eu10.applicationstudio.cloud.sap/mcp/leave-management
MCP_COOKIE=workspaces-ws-xxxxx_WSR_SESSIONID=<value from the browser's DevTools>
```
The cookie expires with the BAS session; copy a fresh one when calls start failing again.

### LLM providers: use any provider
`LLM_PROVIDERS` lists the providers shown in the chat's dropdown. For each provider `<NAME>`:

| Variable | Meaning |
|---|---|
| `<NAME>_API_KEY` | API key (not needed for `ollama`) |
| `<NAME>_MODEL` | model id; the preset default is used if omitted (`anthropic` → `claude-opus-5-5`) |
| `<NAME>_BASE_URL` | endpoint; preset for anthropic, openai, gemini, groq, mistral, openrouter, deepseek, ollama |
| `<NAME>_API` | `openai` (default) or `anthropic`, the wire protocol |
| `<NAME>_API_KEY_HEADER` | send the key in this header instead of `Authorization: Bearer` (Azure: `api-key`) |

Examples:
```ini
LLM_PROVIDERS=anthropic,openai,gemini,azure,ollama,mygateway
LLM_DEFAULT_PROVIDER=anthropic
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...            OPENAI_MODEL=<model id>
GEMINI_API_KEY=...            GEMINI_MODEL=<model id>
AZURE_BASE_URL=https://<resource>.openai.azure.com/openai/v1/
AZURE_API_KEY=...             AZURE_API_KEY_HEADER=api-key     AZURE_MODEL=<deployment>
OLLAMA_MODEL=<local model>    # needs a model that supports tool calling
MYGATEWAY_BASE_URL=https://llm-gateway.example.com/v1   MYGATEWAY_API_KEY=...   MYGATEWAY_MODEL=...
```
In the chat toolbar you can pick the provider and override the model per conversation. Keys never leave the server:
the UI only sees provider names and model ids. Changing provider or model starts a new conversation.

## Run locally

Terminal 1: the MCP server (leave app, mock data, no SuccessFactors access needed):
```bash
cd ../MCP_SF
cds watch --profile mock                 # http://localhost:4005, MCP at /mcp/leave-management
```
Terminal 2: this app:
```bash
cd MCP_AI_Client
npm install
npm run watch                            # cds watch --port 4005
```

| What | URL |
|---|---|
| MCP AI Client (Inspector + Chat) | http://localhost:4005/mcp-client/webapp/index.html |
| Leave Manager with the AI Assistant button | http://localhost:4005/leave-manager/webapp/index.html (log in as `alice`, empty password) |
| Inspector API | `POST http://localhost:4005/rest/mcp/listTools`, `/rest/mcp/callTool` |
| Chat API | `POST http://localhost:4005/rest/chat/providers`, `/rest/chat/ask`, `/rest/chat/reset` |

## Test

```bash
npm test                                 # unit tests (no network, LLM and MCP are stubbed)
```

API smoke tests (with both apps running):
```bash
# Inspector: list tools (describe/query allowed, upserts blocked)
curl -s -X POST localhost:4005/rest/mcp/listTools -H 'content-type: application/json' -d '{}'
# Inspector: run a query
curl -s -X POST localhost:4005/rest/mcp/callTool -H 'content-type: application/json' \
  -d '{"name":"query","arguments":"{\"cql\":\"SELECT externalCode, externalName FROM TimeTypes\"}"}'
# Write tool is refused (403)
curl -s -X POST localhost:4005/rest/mcp/callTool -H 'content-type: application/json' -d '{"name":"upsertLeave","arguments":"{}"}'
# Chat
curl -s -X POST localhost:4005/rest/chat/ask -H 'content-type: application/json' -d '{"message":"Which leave types exist?"}'
```

Prompts to try in the chat:
* "Which leave types exist?" → `query` on TimeTypes, rendered as a table
* "Which leave types are recorded in hours?"
* "Show all approved leaves in 2026 as a table"
* "Which employees have pending leave requests? Give me a bullet list."
* "How many sick leaves does 70005 have?" → looks up the TimeType code first, then queries EmployeeTimes
* "Book PTO for 70004 tomorrow" → explains that the assistant is read-only
* "What's the capital of France?" / "Write me a poem" → polite out-of-scope refusal

## Production notes (BTP)
* `[production]` uses `auth: xsuaa`. Both services require `authenticated-user`. Bind an XSUAA instance.
* MCP to the deployed leave app: `MCP_AUTH_TYPE=client_credentials` with the leave app's XSUAA client (its
  `authorities` grant `LeaveViewer`). Keep secrets in user-provided services or the credential store, not in `.env`.
* The Leave Manager calls `/rest/chat` cross-origin. Either set `CORS_ALLOWED_ORIGINS` to the approuter URL, or
  better, add an approuter route plus a destination to this app and change `sap.ui5.config.aiChatServiceUrl` in the
  Leave Manager's `manifest.json` to the relative route.
* Sessions are in memory (one instance). For more than one instance, move `sessions.js` to Redis or similar.
