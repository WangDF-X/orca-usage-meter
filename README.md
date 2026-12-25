<p align="right">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center">
  <img src="images/icon.png" alt="" height="72"><br>
  Usage Meter
</h1>

<p align="center">
  <strong>See where every token goes.</strong><br>
  Token, context and estimated API cost insights for Claude Code, Codex, OpenCode and Antigravity CLI — right inside Orca’s sidebar.
</p>

<p align="center">
  <img src="images/screenshot-sidebar.png" alt="Usage Meter in Orca: session context usage beside global daily token and cost trends" width="900"><br>
  <sub>Screenshots use the English UI. The live panel follows Orca’s language setting.</sub>
</p>

## What is Usage Meter?

Usage Meter is an Orca plugin that turns local agent transcripts and databases into a clear usage report. It answers questions like:

- Which session used the most tokens, and what was the context made of?
- Which project, workspace or model is driving today’s cost?
- How much cache are my agents reusing?
- How does my usage change over the last 7, 30 or 90 days?
- When during the week do I actually work?

It supports **Claude Code**, **Codex**, **OpenCode** and **Antigravity CLI**, and can combine usage from multiple folders, machines and SSH hosts.

Everything runs locally. Usage data is never uploaded, and price sync only downloads public price lists.

## Highlights

- **Three views for three questions:** Session, Projects and Global.
- **Session-level detail:** context composition, response time, throughput and model ranking.
- **Project-aware:** follows Orca’s focused workspace, with date-range and workspace filters.
- **Global comparison:** daily tokens and cost, 26-week heatmap, work rhythm and rankings.
- **Local and private:** reads local records, caches metadata only, and sends no usage data.
- **Orca-native:** sidebar panel, status-bar token count and remembered session selection.

## Install

**Requires Orca 1.4.248 or later.**

1. Open **Settings → Plugins**.
2. Search for **Usage Meter** and choose **Install**.
3. Open the bar-chart icon in Orca’s right sidebar.

If Usage Meter is not in the plugin directory yet, install it from Git:

**Settings → Plugins → Add plugin → From a Git URL**

```text
https://github.com/WangDF-X/orca-usage-meter
```

No separate runtime or dependencies are needed. The plugin runs on your Orca host.

Usage Meter uses Orca’s **trusted-worker** profile, so Orca shows its permissions before installation. It reads local usage records and workspace metadata; no usage data is uploaded.

## Quick tour

1. **Open the panel.** Click the bar-chart icon in the right sidebar, or click today’s token count in the status bar.
2. **Pick a view.** Use **Session**, **Projects** or **Global** at the top.
3. **Choose a date range.** Today, 7, 30 or 90 days, all history, or a custom range.
4. **Check prices.** Open **Prices** in the top-right corner to see the current price source or sync public price lists.
5. **Refresh when needed.** Usage also updates automatically after an agent finishes a turn.

The status bar shows today’s tokens. Hover it for estimated cost and cache hit rate; click it to show or hide the sidebar.

## Session — understand one conversation

Choose a session to see its lifetime totals: tokens, estimated cost, cache hit rate and activity. When the transcript supports it, you also get:

- **Context usage:** how full the latest request was, broken down into system context, user messages, assistant messages and tool results.
- **Performance:** average first-token time, end-to-end time, throughput and turn duration.
- **Model ranking:** which models that session used and how much each contributed.

The session picker opens on the focused Orca workspace and lists only sessions recorded in that workspace, with search scoped to the same workspace. Sessions already open in the workspace appear first, remote sessions load context and performance on demand with a short loading hint, and the panel remembers your last choice.

## Projects — follow the project you are working in

<p align="center">
  <img src="images/screenshot-projects.png" alt="Projects view with a date range, workspace filter, daily trend and per-workspace usage" width="820">
</p>

The Projects view follows the workspace Orca has focused and shows that project’s usage:

- **Date range:** today, 7, 30 or 90 days, all history, or a custom range.
- **Workspace filter:** choose one workspace to scope the cards, daily trend and models, or switch back to **All workspaces**.
- **KPI cards:** tokens, estimated cost, sessions/turns, cache hit rate and last activity.
- **Daily tokens:** the project’s usage over the selected range, with the number of active days. With **Today** (or a custom single day) selected, it becomes a 24-hour token distribution with latest and peak hour details.
- **Workspaces:** compare tokens, cost, sessions and last activity across folders and worktrees.
- **Models:** see which models drive the project’s usage.

<p align="center">
  <img src="images/screenshot-project-workspace.png" alt="Projects view filtered to one workspace, with the selected row highlighted" width="820">
</p>

Selecting a workspace updates the whole project report and highlights the matching row. Click the workspace name again to return to all workspaces.

Archived or removed worktrees keep their history. The project view does not filter by data source; it always reflects the project you are currently working in.

## Global — see everything

<p align="center">
  <img src="images/screenshot-overview.png" alt="Global usage with token totals, estimated cost, cache hit rate and a daily chart" width="820">
</p>

Global combines all sources and machines into one report:

- filter by date, source, agent, model, machine or Orca worktree;
- compare tokens and estimated cost on one daily chart;
- explore the 26-week activity heatmap and work rhythm by weekday and hour;
- rank models, projects and **Date × model** rows;
- open a source to see its status or turn a folder off.

<p align="center">
  <img src="images/screenshot-cost.png" alt="Daily token and cost chart with token mix, agents and model ranking" width="820">
</p>

Use the **Tokens** and **Cost** toggles under the chart to focus on one metric. The composition section shows the token mix and each agent’s share; the ranking section can sort by cost, tokens, date or name.

<p align="center">
  <img src="images/screenshot-filters.png" alt="Global filters for Orca worktrees, agents, models and machines" width="820">
</p>

Filters let you narrow the report to Orca worktrees, a specific agent, selected models, a machine, or to include/exclude cache tokens.

<p align="center">
  <img src="images/screenshot-activity.png" alt="26-week activity heatmap, daily trend and work rhythm" width="820">
</p>

The activity heatmap shows long-term habits; the work-rhythm view groups usage by weekday and hour.

The data-source note at the bottom of the page explains where the numbers come from.

## Prices and cost estimates

<p align="center">
  <img src="images/screenshot-prices.png" alt="Prices popover with the current price source and a Sync prices action" width="820">
</p>

Costs are estimates based on public API list prices. They can differ from your actual bill, especially for unpriced or custom models.

Open **Prices** in the top-right corner to:

- see whether prices are bundled or synced, and when they were updated;
- **Sync prices** from [LiteLLM](https://github.com/BerriAI/litellm) and [models.dev](https://models.dev);
- review changes before applying them;
- **Undo** an update or **Reset** to bundled prices.

<details>
<summary>Use custom prices (optional)</summary>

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

## Understanding the numbers

| Reading | What it means |
| --- | --- |
| **Tokens** | Input + output + cache tokens, depending on the cache setting. |
| **Input / output** | Prompt tokens and generated tokens. |
| **Cache read / write** | Tokens reused from prompt cache and tokens written to it. |
| **Cache hit rate** | How much of the readable prompt came from cache. Higher usually means cheaper turns. |
| **Est. cost** | Estimated cost at public list prices. Unpriced models are marked. |
| **Sessions / turns** | Distinct agent sessions and the total number of recorded turns. |
| **Context** | How much of the model’s context window the latest request used, and what filled it. |
| **First token / TPS** | Time to first token and output throughput for supported transcripts. |
| **Active days** | Days with recorded usage inside the selected range. |
| **Work rhythm** | Usage by weekday and hour, useful for seeing when you work. |

## Data sources and privacy

Usage Meter reads:

- **Claude Code** and **Codex** transcripts;
- **OpenCode** and **Antigravity CLI** databases on this machine and on SSH hosts;
- **Linux or macOS SSH hosts** that you add explicitly under **Settings → Plugins → Usage Meter** → **SSH hosts**, using a `~/.ssh/config` alias or `user@host`;
- optional extra folders for local transcripts under the same settings.

SSH scanning is opt-in: Usage Meter only connects to hosts and aliases listed in **SSH hosts**. When no SSH host is configured or a remote host cannot be read, the panel reminds you to add or authorize it there; key or ssh-agent login is required. Projects follows Orca’s workspace list; if Orca focuses a remote workspace while no SSH host is authorized, that project stays hidden and the page shows a reminder until you add a host. Remote usage and sessions appear in Global and Session.

Remote session details, title fallbacks and OpenCode/Antigravity reads use the host’s Python 3 and its built-in `sqlite3` module. OpenCode reads only new or changed assistant messages; databases and transcripts are not copied over SSH.

Open **Sources** in Global usage to check a source’s status or turn a folder off.

Usage is processed locally. Price requests only download public price lists; no usage data is sent. The plugin caches usage metadata, not message text or tool output.

## Known gaps and Orca API dependencies

Usage Meter uses only Orca’s public plugin APIs, public Host API calls and the user’s own local files or explicit SSH authorization. It does not read Orca’s private profile files or start SSH connections without `sshHosts`.

Things still waiting on official Orca APIs or deliberate follow-up work:

- **Per-host remote authorization prompts.** `workspace.list` exposes a remote `hostId` such as `runtime:<environment>` or `ssh:<connection>`, but not the mapping to the `~/.ssh/config` alias used in **SSH hosts**. Enabling any SSH host therefore unlocks remote project rows in Projects. A focused remote project on another, unconfigured host can show Orca’s workspace metadata with no scanned usage; the project page adds a reminder when no SSH usage is found for it. The session picker matches remote workspace records by path among SSH-scanned hosts, so identical paths on different remote hosts cannot be distinguished. Exact per-host authorization prompts and host filtering need a public host-mapping API.
- **Paired remote workspace discovery.** Projects uses only `workspace.list`. Paired-server workspaces that Orca does not list there cannot be discovered without reading Orca’s private state, which the plugin no longer does. This needs a public API for remote/paired workspaces.
- **Remote usage and session details.** Orca has no public API for remote agent transcripts, SQLite usage databases, titles or session context yet. Until it does, remote reads run over the user’s own SSH login: key or ssh-agent only, Linux/macOS host, and Python 3 with `sqlite3` for OpenCode/Antigravity data and session details. Passwords are not supported.
- **Settings typography.** Orca renders contributed setting titles and descriptions as plain single-line text without locale or styling hooks. The plugin panel provides a styled bilingual settings dialog (gear icon): Chinese titles are followed inline by smaller English titles, English descriptions sit on their own shaded line, and each setting has a tips button; the native Orca settings page keeps both languages in plain text.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| **No usage appears** | Open **Sources**, check that the folder is detected and enabled, then click **Refresh**. |
| **An agent is missing** | Make sure that agent has local transcripts or is added as an extra folder. Disabled sources stay listed but are left out. |
| **OpenCode or Antigravity CLI on an SSH host is missing** | Confirm the remote host has `python3` with the `sqlite3` module and check the host’s status in **Sources**. |
| **SSH source stays loading** | Check that the host is listed under **Settings → Plugins → Usage Meter** → **SSH hosts** and that key or ssh-agent login works. The remote machine must be Linux or macOS; passwords are not supported. |
| **Total does not change with the range** | The project may have no usage outside the shorter range. The Tokens card also shows a daily average. |
| **Cost looks different from the bill** | Costs are estimates at public list prices. Unpriced models are marked; add custom prices if needed. |
| **I only want input/output tokens** | Open **Filters** in Global usage and turn off **Include cache tokens**. |
| **The panel is missing** | Confirm the plugin is enabled in **Settings → Plugins**, then click the bar-chart icon in the right sidebar. |

## Compatibility

- **Orca:** 1.4.248 or later.
- **Platforms:** Windows, macOS and Linux.
- **Agents:** Claude Code, Codex, OpenCode and Antigravity CLI; each is optional.
- **Remote sources:** SSH hosts must run Linux or macOS; key or ssh-agent login only. Remote session details, title fallbacks and OpenCode/Antigravity reads need Python 3 with `sqlite3` on the host.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release notes.

[MIT](LICENSE) · Based on [Usage Insights](https://github.com/Etherll/orca-usage-insights) by Etherll.
