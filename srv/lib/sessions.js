'use strict'
/**
 * In-memory chat sessions.
 *
 * The conversation history is kept on the server in the provider's own message format
 * (including tool calls, tool results and, for Claude, thinking blocks). It's only ever
 * appended to, never edited. Switching provider or model starts a new history, because
 * message formats differ between providers.
 *
 * Fine for a single instance. For several instances, put this behind Redis or similar.
 */
const crypto = require('crypto')

const store = new Map()

function getSession(sessionId, adapterKey, { sessionTtlMinutes }) {
  sweep(sessionTtlMinutes)
  let s = sessionId && store.get(sessionId)
  if (!s || s.adapterKey !== adapterKey) {
    s = { id: sessionId || crypto.randomUUID(), adapterKey, messages: [], updatedAt: Date.now() }
    store.set(s.id, s)
  }
  return s
}

/** Commit the messages of one finished turn (append-only). */
function appendTurn(session, messages) {
  session.messages.push(...messages)
  session.updatedAt = Date.now()
}

function resetSession(sessionId) {
  return store.delete(sessionId)
}

function sweep(ttlMinutes) {
  const cutoff = Date.now() - ttlMinutes * 60_000
  for (const [id, s] of store) if (s.updatedAt < cutoff) store.delete(id)
}

module.exports = { getSession, appendTurn, resetSession }
