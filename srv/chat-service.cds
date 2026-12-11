/**
 * AI Chat API (REST, /rest/chat).
 * Natural-language questions are answered by an LLM that calls the MCP tools.
 * The LLM provider and model can be picked per request from the configured providers.
 */
@protocol: 'rest'
@path    : '/rest/chat'
@requires: 'authenticated-user'
service ChatService {
  /** Configured LLM providers (no secrets) and the default one (JSON string). */
  action providers()                                                            returns LargeString;

  /**
   * One chat turn. Omit sessionId to start a new conversation; the response returns the
   * sessionId to send with the next turn. Returns
   * { sessionId, reply (Markdown), refused, toolCalls[], provider, model } as a JSON string.
   */
  action ask(sessionId : String, message : String, provider : String, model : String) returns LargeString;

  /** Forget a conversation. */
  action reset(sessionId : String)                                              returns Boolean;
}
