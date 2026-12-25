# Changelog / 更新日志

## 1.1.2 — 2026-12-26

### English

- **Workspace-scoped session picker.** Opening the session picker now shows only sessions recorded in the focused Orca workspace, with search scoped to the same workspace, open sessions listed first, and automatic reload (resetting pagination and clearing stale breadcrumbs on failure) when focus changes. Also fixed out-of-order empty `cwd` rows hiding an older non-empty working directory.
- **Cross-platform Orca Antigravity session discovery & attribution.** Scans Orca-managed isolated `agy-sessions` on macOS, Windows and Linux using the shared `orcaUserDataDir()` helper (honoring `ORCA_USER_DATA_PATH`). Tolerates unreadable or non-directory session folders (`ENOENT` / `ENOTDIR` skipped silently; permission errors warned without stopping sibling scans). Reads repeated protobuf workspace entries so multi-workspace Orca chat sessions attribute to the real project repository instead of `chat-scratch`.
- **Antigravity shared-history deduplication.** Inherited responses across side questions count once globally while remaining visible in each session (PR #3), with a one-time SSH cache reparse via the `response-v2:` key prefix.
- **Projects table layout.** Long workspace names truncate with an ellipsis and show the full name on hover (`title` and `aria-label`). Fixed vertical and horizontal alignment in the `Tokens` column so progress bars stay aligned across rows.
- **Compact footnote & safe GitHub / Issue links.** Shortened the bilingual footer notice and added static, allowlisted GitHub Star and Issue feedback entries (with inline icons) in the footer, the Settings dialog, and error states. All external links open through Orca’s `shell.openExternal` Host API on direct user click with no data appended to URLs, silently respect cancelled consent, and fall back to copying the URL if unavailable.

### 简体中文

- **工作区级会话选择器。** 打开会话选择器现在直接限定在当前聚焦的 Orca 工作区，搜索范围同步限定在该工作区，已打开会话优先显示；切换工作区焦点时自动刷新并重置分页，请求失败时清空旧面包屑。同时修复了时间戳乱序时更新的空 `cwd` 记录遮蔽更早非空 `cwd` 的问题。
- **跨平台 Orca 隔离 Antigravity 会话扫描与归属。** 统一复用 `orcaUserDataDir()`（支持 `ORCA_USER_DATA_PATH`）在 macOS、Windows 和 Linux 上扫描 Orca 托管的 `agy-sessions`；对单个会话目录的 `ENOENT` / `ENOTDIR` 静默跳过，权限错误记录警告且不中断其余目录扫描。解析 `trajectory_metadata_blob` 中重复的 workspace 字段，将多工作区 Orca 聊天会话正确归属到真实项目仓库而非 `chat-scratch`。
- **Antigravity 侧边提问共享历史去重。** 继承自同一历史的响应在全局仅统计一次，同时在各自会话视图中保留（PR #3），并通过 `response-v2:` 前缀触发旧 SSH 缓存一次性重解析。
- **项目页工作区列表排版修复。** 过长的工作区名改为单行省略号截断，悬停时显示完整名称（`title` 与 `aria-label`）；修复 `Tokens` 列的垂直居中与各行进度条左右对齐。
- **精简页脚与合规 GitHub / Issue 反馈入口。** 精简中英文底部说明文案，在页脚、设置弹窗与报错状态新增带简洁图标的静态 GitHub Star 与 Issue 反馈入口。所有外部跳转仅在用户点击时通过 Orca 官方 `shell.openExternal` Host API 调用固定白名单 URL，不携带任何数据，用户取消授权时静默处理，不可用时降级为复制链接。

## 1.1.1 — 2026-12-18

### English

Compliance re-release of 1.1.0. It keeps the 1.1.0 feature set below and fixes the issues that blocked community review.

#### Compliance revision

- Remote SSH sources now come only from hosts explicitly listed in **SSH hosts**; automatic discovery from Orca’s private `profile-state.db`, saved targets and sidecar files was removed. Key or ssh-agent login only.
- Removed paired remote workspace discovery that read Orca private files and invoked the Orca CLI. Projects follows Orca’s public workspace list; a focused remote workspace stays hidden with an authorization prompt when no SSH host is configured, and an authorized remote project with no SSH usage shows a gentle reminder.
- Added SSH setup and authorization reminders in Global, Session and Projects, plus a styled bilingual settings dialog (gear icon) with Chinese-first labels, inline English titles, shaded English descriptions and per-setting tips.
- Documented current gaps and official Orca API dependencies in both READMEs.

#### 1.1.0 features included

- Remote SSH scanning for explicitly configured hosts and `~/.ssh/config` aliases, including custom SSH ports. Remote OpenCode and Antigravity databases are queried on the host with Python 3 and its built-in `sqlite3` module; databases and transcripts are never copied over SSH.
- Remote session details are fetched on demand: Claude, Codex, OpenCode (v1 and v2 schema) and Antigravity provide context usage and performance statistics using the same logic as local sessions, with compact cached results invalidated by remote file state.
- Improved remote session titles: Codex uses `session_index.jsonl` first and falls back to the `threads` table in the newest remote `state_*.sqlite`; Claude uses `sessions-index.json` and transcript title fallbacks. Resolved titles persist in the SSH cache.
- Redesigned session picker as a machine → project → session drill-down, with project/session counts, recent activity, open-session markers, breadcrumb navigation, search across every machine and a context path in results. Switching sessions shows a spinner, the pending title and a host-specific loading hint.
- Projects follows Orca’s workspace list, with host-qualified workspace identities keeping same-named branches from colliding across machines, plus workspace filtering.
- In Projects, choosing Today (or a custom range covering a single day) shows a 24-hour token distribution chart with per-hour tooltips, latest and peak readings, active-hour counts and workspace-filter support.
- Added regression coverage for remote SSH scanning, authorization gating, local/remote detail parity for every supported agent, remote title fallbacks, one-day hourly buckets and the Projects Today chart.

### 简体中文

1.1.0 的合规修订版。保留下方 1.1.0 的功能，并修复社区审核未通过的问题。

#### 合规修订

- 远程 SSH 来源现在只来自用户在 **SSH 主机** 中显式填写的主机；移除了从 Orca 私有 `profile-state.db`、已保存目标和 sidecar 文件自动发现主机的逻辑。仅支持密钥或 ssh-agent 登录。
- 移除了通过读取 Orca 私有文件并调用 Orca CLI 实现的 paired remote workspace 发现。项目页只跟随 Orca 公共工作区列表；未配置 SSH 主机时，聚焦远程工作区会隐藏项目并提示授权；已授权远程项目没有 SSH 用量时会显示温和提醒。
- 全局页、会话选择器和项目页新增 SSH 配置与授权提示；新增带样式的双语设置弹窗（齿轮图标），中文标题在前、英文标题紧随其后，英文说明使用独立背景，并为每个设置提供 tips 说明。
- 中英文 README 新增“待解决的问题与 Orca 官方 API 依赖”章节。

#### 包含的 1.1.0 功能

- 支持用户显式配置的 SSH 主机和 `~/.ssh/config` 别名远程 SSH 用量扫描，并支持自定义 SSH 端口；OpenCode 与 Antigravity 数据库在远端通过 Python 3 和内置 `sqlite3` 模块查询，不会通过 SSH 复制数据库或会话记录。
- 远程会话详情按需读取：Claude、Codex、OpenCode（兼容 v1 和 v2 表结构）以及 Antigravity 在会话页提供上下文占用和性能统计，复用本地会话的计算逻辑；只缓存紧凑结果，并按远端文件状态失效。
- 完善远程会话标题：Codex 优先读取 `session_index.jsonl`，缺失时回退到最新远端 `state_*.sqlite` 的 `threads` 表；Claude 优先读取 `sessions-index.json`，再回退到会话记录标题。解析出的标题会持久化到 SSH 缓存。
- 会话选择器改为“机器 → 项目 → 会话”层级钻取，显示项目/会话数量、最近活跃、已打开标记、面包屑返回，支持跨所有机器搜索并在结果中显示主机与项目位置；切换会话时显示加载动画、待打开会话标题和带主机名的提示。
- 项目页跟随 Orca 工作区列表，支持带主机限定的工作区标识，避免不同机器上同名分支冲突，并支持工作区筛选。
- 项目页选择“今天”（或自定义单日范围）时显示 24 小时 Token 时段分布图，支持每小时悬停提示、最近与峰值用量、活跃小时数以及工作区筛选联动。
- 补充了远程 SSH 扫描、授权拦截、各 Agent 本地/远程明细一致性、远程标题回退、单日小时分桶和项目页今日图表等回归测试。

## 1.1.0 — 2026-12-16

### English

#### Remote hosts and Orca integration

- Automatically discover Linux/macOS SSH hosts and SSH-tunneled remote Orca environments from Orca’s saved targets and environments. No manual `sshHosts` list is required; manually added hosts still work and custom SSH ports are supported.
- Discover paired Orca server projects and workspaces through the Orca CLI, cache them, and merge their worktrees into the projects list.
- The Projects view now follows local and remote workspace switches, including paired Orca server workspaces. Host-qualified workspace identities keep same-named branches such as `main` from colliding across machines.
- Project workspace rows display the remote host name (for example `H20`) instead of the runtime environment UUID.
- Remote scans read Codex, OpenCode and Antigravity summaries over SSH. OpenCode and Antigravity databases are queried on the remote host with Python 3 and its built-in `sqlite3` module; databases are never copied over SSH.

#### Session picker and remote sessions

- Redesigned the session picker as a machine → project → session drill-down, with project/session counts, recent activity, open-session markers, breadcrumb navigation and a per-search context path. Search still spans every machine and shows the host and project for each result.
- Remote sessions now provide context usage and performance statistics in the Session view. Claude, Codex, OpenCode (v1 and v2 schema) and Antigravity reuse the same context timeline and performance logic as local sessions.
- Remote details are fetched only for the selected session and return compact counts or aggregates. Results are cached against the remote file state (including SQLite `-wal` state), so revisiting a session does not spawn another SSH detail read. Regular background scans remain lightweight.
- Improved remote session titles: Codex uses `session_index.jsonl` first and falls back to the `threads` table in the newest remote `state_*.sqlite`; Claude uses `sessions-index.json` first and then transcript `custom-title` / `summary` / first-user-message truncation. Resolved titles are persisted in the SSH cache.
- Switching sessions now shows a spinner and a short host-specific loading hint (for example “Loading session details from H20…”), and displays the pending session title while details are fetched.

#### Projects and other improvements

- In Projects, choosing Today (or a custom range covering a single day) replaces the daily trend with a 24-hour token distribution chart in the style of Session activity. It includes per-hour tooltips, latest and peak readings, active-hour counts and workspace-filter support.
- Added regression coverage for Orca remote workspace discovery, automatic SSH target discovery, local/remote detail parity for all supported agents, remote title fallbacks, one-day hourly buckets and the Projects Today chart.

### 简体中文

#### 远程主机与 Orca 集成

- 自动从 Orca 已保存的 SSH 目标和远程环境中识别 Linux/macOS SSH 主机及 SSH 隧道远程 Orca 环境，无需手动维护 `sshHosts` 列表；仍兼容手动添加主机并支持自定义 SSH 端口。
- 通过 Orca CLI 自动发现 paired Orca server 的项目与工作树配置并缓存，将远程工作区合并到项目列表。
- 项目页现在会自动跟随本地与远程工作区切换（包括 paired Orca server 工作区）。工作区标识带主机限定，避免不同机器上同名的 `main` 等分支相互冲突。
- 项目页的来源标签显示远程主机名（例如 `H20`），不再显示 runtime 环境 UUID。
- SSH 扫描支持读取远程 Codex、OpenCode、Antigravity 用量摘要；OpenCode 与 Antigravity 数据库通过远端 Python 3 和内置 `sqlite3` 模块查询，不会通过 SSH 复制数据库。

#### 会话选择器与远程会话

- 会话选择器重构为“机器 → 项目 → 会话”层级钻取，显示项目/会话数量、最近活跃、已打开标记、面包屑返回；搜索仍然覆盖所有机器，并在结果中显示主机与项目位置。
- 远程会话现在也能在会话页查看上下文占用和性能数据；Claude、Codex、OpenCode（兼容 v1 和 v2 表结构）以及 Antigravity 复用本地会话的上下文时间线与性能计算逻辑。
- 远程详情仅在选中会话时按需读取，只回传紧凑的计数和聚合结果；缓存按远端文件状态（包含 SQLite `-wal` 状态）失效，重复查看同一会话不会再次发起 SSH 明细读取，常规后台扫描保持轻量。
- 完善远程会话标题回退：Codex 优先读取 `session_index.jsonl`，缺失时读取最新远端 `state_*.sqlite` 的 `threads` 表标题；Claude 优先读取 `sessions-index.json`，再回退到会话记录中的 `custom-title`、`summary` 或首条用户消息截断预览。解析结果会持久化到 SSH 缓存。
- 切换会话时新增旋转加载动画和带主机名的简短提示（例如“正在从 H20 读取会话详情…”），并先显示待打开会话的标题。

#### 项目页与其他改进

- 项目页选择“今天”（或自定义范围覆盖单日）时，每日 Token 趋势图改为 24 小时时段分布柱状图，风格与会话活动一致；支持每小时悬停提示、最近与峰值用量、活跃小时数以及工作区筛选联动。
- 补充了 Orca 远程工作区发现、SSH 目标自动发现、各 Agent 本地/远程明细一致性、远程标题回退、单日小时分桶和项目页今日图表等回归测试。

## 1.0.1 — 2026-12-14

### English

- Reduced the plugin package by removing the duplicate Chinese README screenshots.
- Both READMEs now use the same English UI screenshots; the visible UI still follows the Orca language setting.

### 简体中文

- 删除重复的中文 README 截图，减小插件包体积。
- 中英文 README 统一使用英文界面截图；插件实际界面仍会跟随 Orca 的语言设置。

## 1.0.0 — 2026-12-14

### English

- First public release.
- Session, project and global usage views.
- The project view follows Orca’s focused workspace and supports date-range and workspace filters.
- Daily token and cost trends, cache hit rate, model/workspace rankings, activity heatmap and work rhythm.
- Local Claude Code, Codex, OpenCode and Antigravity CLI sources, plus optional SSH hosts.
- Header price popover with price sync, undo, reset and custom overrides.
- Shared source note below all three views.

### 简体中文

- 首个正式版本。
- 提供会话、项目和全局用量三个视图。
- 项目页自动跟随 Orca 当前聚焦的工作区，支持时间范围和工作区筛选。
- 每日 Token / 费用趋势、缓存命中率、模型与工作区排行、活动热力图和工作节奏。
- 支持本机 Claude Code、Codex、OpenCode、Antigravity CLI 数据源，以及可选 SSH 主机。
- 顶栏价格浮层，支持同步、撤销、恢复内置价格和自定义价格覆盖。
- 数据来源说明统一放在三个视图的最下方。
