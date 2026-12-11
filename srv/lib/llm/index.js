'use strict'
/**
 * Picks the adapter for a provider. Adapters are cached per provider+model, so the
 * SDK clients (and their HTTP connection pools) are reused.
 */
const { resolveProvider, defaultProviderName } = require('./providers')
const { createOpenAIAdapter } = require('./openai-adapter')
const { createAnthropicAdapter } = require('./anthropic-adapter')
const { httpError } = require('../mcp-client')

const cache = new Map()

/**
 * @param {string} [name]  provider name from the UI (falls back to LLM_DEFAULT_PROVIDER)
 * @param {string} [model] optional model override from the UI
 */
function getAdapter(name, model) {
  const providerName = (name || defaultProviderName() || '').toLowerCase()
  if (!providerName) throw httpError(503, 'No LLM provider is configured. Set LLM_PROVIDERS and the provider\'s <NAME>_API_KEY / <NAME>_MODEL in .env')
  const provider = resolveProvider(providerName)
  if (model) provider.model = String(model).trim()
  if (!provider.model || (!provider.apiKey && !provider.keyless) || (provider.api === 'openai' && !provider.baseURL)) {
    throw httpError(400, `LLM provider '${providerName}' is not usable. ${provider.reason || ''}`.trim())
  }
  const key = `${provider.name}|${provider.model}`
  if (!cache.has(key)) {
    const adapter = provider.api === 'anthropic' ? createAnthropicAdapter(provider) : createOpenAIAdapter(provider)
    cache.set(key, { ...adapter, provider: provider.name, model: provider.model })
  }
  return cache.get(key)
}

module.exports = { getAdapter }
