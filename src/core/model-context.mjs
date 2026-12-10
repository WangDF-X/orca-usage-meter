// Model maximum context window lookup. Pure: no Node built-ins or Orca imports.
// Priority: catalog entry's explicit contextWindow (e.g. user price-overrides.json) > known model rules.
import { normalizeModelId, resolveModel } from './catalog.mjs';

const EXPLICIT_1M = /\[1m\]/i;

// Rules are ordered from most specific to most general, matched against the normalized model ID
// (lowercased, provider prefix and date suffix stripped).
const CONTEXT_WINDOW_RULES = [
  // Gemini 2.x / 3.x / 4.x models have a 1M token context window.
  [/^gemini-(?:[2-9]|[1-9]\d)/, 1_000_000],
  [/^gemini-(?:pro|flash)/, 1_000_000],

  // Claude 4.6+ / 5.x / Mythos / Fable support 1M context; earlier Claude 3/4/4.5 default to 200K.
  [/^claude-(?:opus|sonnet)-4-(?:[6-9]|[1-9]\d)/, 1_000_000],
  [/^claude-(?:opus|sonnet|mythos|fable)-[5-9]/, 1_000_000],
  [/^claude-mythos-/, 1_000_000],
  [/^claude-/, 200_000],

  // OpenAI GPT / o-series
  [/^gpt-4\.1\b/, 1_000_000],
  [/^gpt-(?:5\.[4-9]|6)/, 1_000_000],
  [/^gpt-5\b/, 400_000],
  [/^gpt-4o\b/, 128_000],
  [/^o[134](?:-|$)/, 200_000],

  // Other common OpenCode models
  [/^deepseek-(?:v[4-9]|flash)/, 1_000_000],
  [/^deepseek-/, 128_000],
  [/^qwen3\.[7-9]/, 1_000_000],
  [/^qwen3/, 256_000],
  [/^minimax-m[1-9]/, 1_000_000],
  [/^grok-[34]/, 256_000],
];

export function catalogContextWindow(model, catalog) {
  if (!model || !catalog) return null;
  const entry = resolveModel(model, catalog);
  return Number.isSafeInteger(entry?.contextWindow) && entry.contextWindow > 0 ? entry.contextWindow : null;
}

export function resolveModelContextWindow(model, catalog = null, { tokens = 0 } = {}) {
  const fromCatalog = catalogContextWindow(model, catalog);
  if (fromCatalog) return fromCatalog;
  if (typeof model !== 'string') return null;
  const raw = model.trim().toLowerCase();
  if (!raw) return null;
  if (EXPLICIT_1M.test(raw)) return 1_000_000;
  // Strip any leading provider channel prefix (e.g. 'ag/', 'opencode-go/', 'openrouter/').
  const bare = normalizeModelId(raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw);
  for (const [pattern, limit] of CONTEXT_WINDOW_RULES) {
    if (pattern.test(bare)) return tokens > limit ? null : limit;
  }
  return null;
}
