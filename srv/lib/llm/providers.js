'use strict'
/**
 * LLM provider registry – lets you plug in ANY LLM provider through env vars.
 *
 * There are only two wire protocols to speak:
 *   - "openai"    → OpenAI Chat Completions with function calling. Spoken by OpenAI and by
 *                   most other providers through an OpenAI-compatible endpoint (Gemini,
 *                   Groq, Mistral, OpenRouter, DeepSeek, Together, Azure OpenAI v1, Ollama,
 *                   LM Studio, vLLM, LiteLLM, SAP AI Core proxies, ...).
 *   - "anthropic" → Anthropic Messages API (Claude), via the official SDK.
 *
 * Configuration
 * -------------
 *   LLM_PROVIDERS=openai,anthropic,gemini,myproxy   providers offered in the UI (order = display order)
 *   LLM_DEFAULT_PROVIDER=anthropic                  pre-selected provider (else: first usable one)
 *
 * Per provider <NAME> (upper-cased, non-alphanumerics → "_"):
 *   <NAME>_API_KEY        API key (not needed for local servers such as Ollama)
 *   <NAME>_MODEL          model id (a preset default is used when omitted, if there is one)
 *   <NAME>_BASE_URL       endpoint (presets below fill it in for well-known providers)
 *   <NAME>_API            "openai" | "anthropic" (default: preset's, else "openai")
 *   <NAME>_API_KEY_HEADER optional: send the key in this header instead of
 *                         "Authorization: Bearer" (e.g. "api-key" for Azure OpenAI)
 *
 * A provider that isn't a preset works as soon as <NAME>_BASE_URL and <NAME>_MODEL are set.
 * Keys stay on the server: the UI only ever sees provider names and model ids.
 */

const { list } = require('../config')

// Well-known providers. Only defaults – every value can be overridden by env vars.
const PRESETS = {
  anthropic: { api: 'anthropic', label: 'Anthropic Claude', model: 'claude-opus-5-5' },
  openai: { api: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1' },
  gemini: { api: 'openai', label: 'Google Gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  groq: { api: 'openai', label: 'Groq', baseURL: 'https://api.groq.com/openai/v1' },
  mistral: { api: 'openai', label: 'Mistral AI', baseURL: 'https://api.mistral.ai/v1' },
  openrouter: { api: 'openai', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1' },
  deepseek: { api: 'openai', label: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1' },
  ollama: { api: 'openai', label: 'Ollama (local)', baseURL: 'http://localhost:11434/v1', keyless: true },
}

const envPrefix = (name) => name.toUpperCase().replace(/[^A-Z0-9]/g, '_')

/** Resolve one provider's settings from presets + env. Never throws. */
function resolveProvider(name, env = process.env) {
  const id = String(name).trim().toLowerCase()
  const preset = PRESETS[id] || {}
  const p = envPrefix(id)
  const cfg = {
    name: id,
    label: env[`${p}_LABEL`] || preset.label || id,
    api: (env[`${p}_API`] || preset.api || 'openai').toLowerCase(),
    apiKey: env[`${p}_API_KEY`],
    apiKeyHeader: env[`${p}_API_KEY_HEADER`],
    model: env[`${p}_MODEL`] || preset.model,
    baseURL: env[`${p}_BASE_URL`] || preset.baseURL,
    keyless: !!preset.keyless || env[`${p}_KEYLESS`] === 'true',
  }
  // Explain what's missing instead of failing later at request time
  const missing = []
  if (!['openai', 'anthropic'].includes(cfg.api)) missing.push(`${p}_API must be openai or anthropic`)
  if (!cfg.apiKey && !cfg.keyless) missing.push(`${p}_API_KEY`)
  if (!cfg.model) missing.push(`${p}_MODEL`)
  if (cfg.api === 'openai' && !cfg.baseURL) missing.push(`${p}_BASE_URL`)
  cfg.available = missing.length === 0
  cfg.reason = missing.length ? `Missing: ${missing.join(', ')}` : null
  return cfg
}

/** All providers listed in LLM_PROVIDERS (or every preset that has a key). */
function listProviders(env = process.env) {
  const names = list(env.LLM_PROVIDERS)
  const candidates = names.length ? names : Object.keys(PRESETS)
  const all = candidates.map((n) => resolveProvider(n, env))
  // Without LLM_PROVIDERS, only show presets that are actually configured
  return names.length ? all : all.filter((p) => p.available)
}

function defaultProviderName(env = process.env) {
  const providers = listProviders(env)
  const wanted = (env.LLM_DEFAULT_PROVIDER || '').toLowerCase()
  return (providers.find((p) => p.name === wanted && p.available) || providers.find((p) => p.available))?.name || null
}

/** Public, secret-free view for the UI. */
const publicInfo = (p) => ({ name: p.name, label: p.label, api: p.api, model: p.model || '', available: p.available, reason: p.reason })

module.exports = { PRESETS, resolveProvider, listProviders, defaultProviderName, publicInfo }
