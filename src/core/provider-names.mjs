// Agent names for the panel and worker, keyed by the `provider` column of a usage record.
export const PROVIDER_LABELS = Object.freeze({ claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity CLI' })

export function providerLabel(provider, fallback = provider) {
  return Object.hasOwn(PROVIDER_LABELS, provider) ? PROVIDER_LABELS[provider] : fallback
}
