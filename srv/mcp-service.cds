/**
 * MCP Tools Inspector API (REST, /rest/mcp).
 * Lists the tools of the configured MCP server and invokes the read-only ones.
 * The MCP endpoint and credentials are configured on the server (.env); the browser can't
 * choose them.
 */
@protocol: 'rest'
@path    : '/rest/mcp'
@requires: 'authenticated-user'
service McpService {
  /** Connection info + tools with input schemas and the read-only policy flag (JSON string). */
  action listTools(refresh : Boolean)                   returns LargeString;

  /** Invoke one tool. `arguments` is a JSON object string. Returns the MCP CallToolResult (JSON string). */
  action callTool(name : String, arguments : LargeString) returns LargeString;
}
