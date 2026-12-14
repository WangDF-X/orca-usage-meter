<p align="right">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center">
  <img src="images/icon.png" alt="" height="72"><br>
  Usage Meter
</h1>

Track tokens, context usage and estimated API costs for **Claude Code, Codex, OpenCode and Antigravity CLI** in Orca’s right sidebar.

<p align="center">
  <img src="images/screenshot-sidebar.png" alt="Selected session with context usage, alongside Global usage with daily tokens and cost" width="900">
</p>

## Install

In Orca **1.4.248 or later**, open **Settings → Plugins → Add plugin → From a Git URL** and paste:

```text
https://github.com/WangDF-X/orca-usage-meter
```

Open the bar chart icon in the right sidebar. The status bar shows today’s tokens. Hover for estimated cost and cache hit rate, or click to toggle the sidebar.

## Explore usage

- **Selected session** opens first. Search for a session to see its lifetime tokens, cost, activity and model ranking. Open sessions in the current workspace appear first, and the panel remembers your choice. Context usage by turn and response times appear when available.
- **Projects** follows the workspace Orca has focused and shows that project's daily tokens, cost and each workspace's usage over the selected date range. There is no data-source filter, and a removed worktree keeps its history.
- **Global usage** compares tokens and cost on one chart. Filter by date, agent, model, machine or Orca worktree. Explore the 26-week heatmap, model and project rankings, or the sortable **Date × model** table.

Usage updates after an agent finishes a turn. Click **Refresh** to scan immediately.

## Sources and prices

The plugin reads local Claude Code and Codex transcripts and local OpenCode and Antigravity CLI databases. Under **Settings → Plugins → Usage Meter**, you can add Claude Code or Codex folders and Linux or macOS SSH hosts. Open **Sources** in Global usage to check or toggle folders.

Costs use public API rates and may differ from your bill. **Sync prices** downloads the [LiteLLM](https://github.com/BerriAI/litellm) and [models.dev](https://models.dev) price lists. Review the changes and apply only the rows you select. You can undo the update or restore bundled prices.

Usage is processed locally. Price requests send no usage data. The plugin caches usage metadata, not message text or tool output.

<details>
<summary>Custom prices (optional)</summary>

Save `price-overrides.json` in the plugin cache folder and refresh. Rates are in USD per million tokens and take precedence over synced prices.

```json
{
  "v": 1,
  "models": {
    "my-proxy-model": { "provider": "openai", "input": 1, "output": 5, "cacheRead": 0.1, "cacheWrite": { "default": 1 } }
  }
}
```

Cache folder: `%LOCALAPPDATA%\orca-usage-insights` (Windows), `~/Library/Caches/orca-usage-insights` (macOS), or `~/.cache/orca-usage-insights` (Linux).

</details>

## Development

Use Node.js 22.13+ with no additional dependencies.

```sh
node scripts/build.mjs
node --test tests/*.test.mjs
orca plugin dev load .
```

[MIT](LICENSE) · Based on [Usage Insights](https://github.com/Etherll/orca-usage-insights) by Etherll.
