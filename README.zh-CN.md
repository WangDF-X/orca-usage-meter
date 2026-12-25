<p align="right">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<h1 align="center">
  <img src="images/icon.png" alt="" height="72"><br>
  Usage Meter
</h1>

<p align="center">
  <strong>看清每一枚 Token 去了哪里。</strong><br>
  在 Orca 右侧栏查看 Claude Code、Codex、OpenCode 和 Antigravity CLI 的 Token、上下文和预估 API 费用。
</p>

<p align="center">
  <img src="images/screenshot-sidebar.png" alt="Usage Meter 右侧栏：左侧是会话上下文占用，右侧是全局每日 Token 与费用趋势" width="900"><br>
  <sub>截图使用英文界面；插件实际界面会跟随 Orca 的语言设置。</sub>
</p>

## Usage Meter 是什么？

Usage Meter 是一个 Orca 插件，把本机 Agent 的会话记录和数据库整理成一份清晰的用量报告。它回答这些问题：

- 哪个会话用了最多 Token？它的上下文由什么组成？
- 哪个项目、工作区或模型在推高今天的费用？
- Agent 复用了多少缓存？
- 最近 7 天、30 天或 90 天的用量如何变化？
- 我通常在星期几、几点工作？

它支持 **Claude Code**、**Codex**、**OpenCode** 和 **Antigravity CLI**，也可以合并多个目录、机器和 SSH 主机的用量。

所有数据都在本机处理，不会上传；同步价格时也只下载公开价格表。

## 主要功能

- **三个视图回答三个问题：** 会话、项目、全局。
- **会话级细节：** 上下文构成、响应时间、输出速度和模型排行。
- **跟随当前项目：** 自动跟随 Orca 聚焦的工作区，支持时间范围和工作区筛选。
- **全局对比：** 每日 Token 与费用、26 周热力图、工作节奏和排行。
- **本地且私密：** 读取本地记录，只缓存用量元数据，不上传用量。
- **Orca 原生体验：** 右侧栏面板、状态栏今日 Token 和会话选择记忆。

## 安装

**需要 Orca 1.4.248 或更高版本。**

1. 打开 **Settings → Plugins**。
2. 搜索 **Usage Meter**，点击 **Install**。
3. 点击 Orca 右侧栏的柱状图图标打开面板。

如果插件目录中还没有显示，可以改用 Git 地址安装：

**Settings → Plugins → Add plugin → From a Git URL**

```text
https://github.com/WangDF-X/orca-usage-meter
```

不需要安装额外的运行时或依赖，插件直接运行在你的 Orca 主机上。

Usage Meter 使用 Orca 的 **trusted-worker** 权限模式，安装前 Orca 会展示它申请的权限。它只读取本机用量记录和工作区元数据，不会上传用量数据。

## 快速开始

1. **打开面板。** 点击右侧栏的柱状图图标，或点击状态栏中的今日 Token。
2. **选择视图。** 在顶部切换「会话」「项目」或「全局」。
3. **选择时间范围。** 今天、7 天、30 天、90 天、全部历史，或自定义日期。
4. **查看价格。** 点击右上角「价格」，查看当前价格来源或同步公开价格表。
5. **按需刷新。** Agent 完成一轮对话后用量会自动更新，也可以随时手动刷新。

状态栏显示今日 Token。悬停可查看预估费用和缓存命中率，点击可显示或隐藏右侧栏。

## 会话 — 看清一次对话

选择一个会话，查看它的累计 Token、预估费用、缓存命中率和活跃情况。记录支持时，还可以看到：

- **上下文占用：** 最近一次请求的上下文窗口用了多少，以及系统上下文、用户消息、助手消息和工具结果各占多少。
- **性能：** 首 Token 时间、端到端时间、输出速度和每轮耗时。
- **模型排行：** 这个会话用了哪些模型，各占多少。

会话选择器打开时会自动定位到当前聚焦的 Orca 工作区，只列出该工作区里有记录的会话，搜索范围也限定在当前工作区。工作区里已打开的会话会优先显示，远程会话会按需加载上下文和性能数据并显示简短的加载提示，面板也会记住上次选择。

## 项目 — 跟随当前项目

<p align="center">
  <img src="images/screenshot-projects.png" alt="项目页：时间范围、工作区筛选、每日趋势和各工作区用量" width="820">
</p>

项目页自动跟随 Orca 当前聚焦的工作区，并显示该项目的用量：

- **时间范围：** 今天、7 天、30 天、90 天、全部历史，或自定义日期。
- **工作区筛选：** 选择一个工作区后，统计卡、每日趋势和模型只聚焦该工作区；切回「全部工作区」可查看整个项目。
- **统计卡：** Token、预估费用、会话/轮次、缓存命中率和最近活跃时间。
- **每日 Token：** 所选范围内的每日用量，以及有用量的天数。选择“今天”（或自定义单日）时会切换为 24 小时时段分布，显示最近与峰值小时用量。
- **工作区：** 对比项目下各文件夹和工作树的 Token、费用、会话数和最近活跃时间。
- **模型：** 查看项目用量主要来自哪些模型。

<p align="center">
  <img src="images/screenshot-project-workspace.png" alt="项目页按工作区筛选：KPI、趋势和模型只统计所选工作区，表格行高亮" width="820">
</p>

选择工作区后，整个项目报告会切换到该工作区口径，表格中对应行会高亮。再次点击工作区名称即可回到全部工作区。

已归档或删除的工作区仍保留历史。项目页不筛选数据来源，始终对应当前正在开发的项目。

## 全局 — 查看所有用量

<p align="center">
  <img src="images/screenshot-overview.png" alt="全局用量：Token 总量、预估费用、缓存命中率和每日图表" width="820">
</p>

全局页把所有来源和机器合并成一份报告：

- 按日期、数据来源、智能体、模型、机器或 Orca 工作树筛选；
- 在同一张图上对比 Token 和预估费用；
- 查看 26 周活动热力图，以及按星期和小时分布的工作节奏；
- 查看模型排行、项目排行和「日期 × 模型」明细；
- 展开数据来源，查看状态或关闭某个目录。

<p align="center">
  <img src="images/screenshot-cost.png" alt="每日 Token 与费用曲线、Token 构成、智能体和模型排行" width="820">
</p>

图表下方的 **Tokens** 和 **Cost** 开关可以只保留一个指标。构成区显示 Token 混合比例和各智能体占比；排行区可以按费用、Token、日期或名称排序。

<p align="center">
  <img src="images/screenshot-filters.png" alt="全局筛选：Orca 工作树、智能体、模型、机器和缓存 Token" width="820">
</p>

筛选器可以只看 Orca 工作树、指定智能体、部分模型、某台机器，或选择是否包含缓存 Token。

页面最下方的数据来源说明会告诉你这些数字来自哪里。

<p align="center">
  <img src="images/screenshot-activity.png" alt="26 周活动热力图、每日趋势和工作节奏" width="820">
</p>

活动热力图适合看长期习惯；工作节奏按星期和小时展示用量，适合找出自己最常工作的时段。

## 价格与费用估算

<p align="center">
  <img src="images/screenshot-prices.png" alt="价格浮层：当前价格来源和同步价格入口" width="820">
</p>

费用按公开 API 价格估算，可能与实际账单有差异，尤其是未定价模型和自定义模型。

点击右上角的 **价格** 可以：

- 查看当前使用内置价格还是已同步价格，以及更新时间；
- 从 [LiteLLM](https://github.com/BerriAI/litellm) 和 [models.dev](https://models.dev) **同步价格**；
- 预览变更后只应用勾选的条目；
- **撤销**更新，或**重置**为内置价格。

<details>
<summary>使用自定义价格（可选）</summary>

将 `price-overrides.json` 保存到插件缓存目录后刷新。价格单位为美元/百万 Token，优先于同步价格。

```json
{
  "v": 1,
  "models": {
    "my-proxy-model": { "provider": "openai", "input": 1, "output": 5, "cacheRead": 0.1, "cacheWrite": { "default": 1 } }
  }
}
```

缓存目录：Windows 为 `%LOCALAPPDATA%\orca-usage-insights`，macOS 为 `~/Library/Caches/orca-usage-insights`，Linux 为 `~/.cache/orca-usage-insights`。

</details>

## 这些数字是什么意思？

| 指标 | 含义 |
| --- | --- |
| **Token** | 输入 + 输出 + 缓存 Token，取决于缓存设置。 |
| **输入 / 输出** | Prompt Token 和生成 Token。 |
| **缓存读取 / 写入** | 从 prompt cache 复用的 Token，以及写入缓存的 Token。 |
| **缓存命中率** | 可读取的 Prompt 中有多少来自缓存。通常越高越省。 |
| **预估费用** | 按公开价格计算的估算值；未定价模型会被标记。 |
| **会话 / 轮次** | 不同 Agent 会话数和记录的总轮次。 |
| **上下文** | 最近一次请求占用了模型上下文窗口的多少，以及由什么组成。 |
| **首 Token / TPS** | 首 Token 时间和输出速度，适用于支持的记录。 |
| **活跃天数** | 所选范围内有用量记录的天数。 |
| **工作节奏** | 按星期和小时分布的用量，用来看自己的工作习惯。 |

## 数据来源与隐私

Usage Meter 会读取：

- **Claude Code** 和 **Codex** 的会话记录；
- 本机和 SSH 主机上的 **OpenCode**、**Antigravity CLI** 数据库；
- **Linux / macOS SSH 主机**：在 **Settings → Plugins → Usage Meter** 的 **SSH hosts** 中显式添加，填写 `~/.ssh/config` 别名或 `user@host`；
- 在相同位置添加的本地会话记录额外目录。

SSH 扫描是显式开启的：Usage Meter 只会连接 **SSH hosts** 中列出的主机和别名。未配置 SSH 主机或无法读取远程主机时，面板会提示前往该设置添加主机并完成授权；仅支持密钥或 ssh-agent 登录。项目页跟随 Orca 的工作区列表；如果 Orca 聚焦到远程工作区但尚未授权任何 SSH 主机，该远程项目会隐藏并显示提示，直到添加主机后才显示。远程用量和会话会显示在全局页与会话页。

远程会话详情、标题回退以及 OpenCode/Antigravity 数据读取使用主机上的 Python 3 和内置 `sqlite3` 模块；OpenCode 只读取新增或有变化的助手消息，数据库和会话记录都不会通过 SSH 复制。

展开全局页的 **数据来源**，可以查看状态或关闭某个目录。

用量在本机处理。同步价格时只下载公开价格表，不会发送任何用量数据。插件只缓存用量元数据，不缓存消息正文或工具输出。

## 待解决的问题与 Orca 官方 API 依赖

Usage Meter 只使用 Orca 公开的插件 API、公开的 Host API，以及用户自己的本地文件或显式 SSH 授权，不读取 Orca 私有配置，也不会在未配置 `sshHosts` 时主动建立 SSH 连接。

目前仍需等待官方 API 或后续处理的事项：

- **按主机精确提示远程授权。** `workspace.list` 只返回远程 `hostId`（如 `runtime:<environment>` 或 `ssh:<connection>`），没有返回它与 **SSH hosts** 中 `~/.ssh/config` 别名的对应关系。因此只要配置了任意 SSH 主机，项目页就会显示 Orca 列出的远程项目；如果聚焦的是另一台未配置主机的远程项目，会看到 Orca 的工作区元数据但没有扫描到的用量，项目页会在未找到该项目的 SSH 用量时显示温和提示。会话选择器在匹配远程工作区时，会按路径在已扫描的 SSH 主机记录中筛选，因此不同远程主机上完全相同的路径暂时无法区分。要做到按主机精确提示和筛选，需要官方开放主机映射 API。
- **配对远程工作区发现。** 项目页只使用 `workspace.list`；Orca 未列出的 paired-server 工作区，在不读取 Orca 私有状态的前提下无法发现，插件也不再读取这些私有状态。需要官方提供远程/配对工作区的公开 API。
- **远程用量与会话明细。** Orca 目前没有开放远程 Agent 记录、SQLite 用量数据库、标题或会话上下文的 API。在官方开放之前，远程读取通过用户自己的 SSH 登录完成：仅支持密钥或 ssh-agent、Linux/macOS 主机，OpenCode/Antigravity 数据和会话详情需要远端 Python 3 与 `sqlite3`，不支持密码登录。
- **设置页中英文排版。** Orca 原生设置页只把插件提供的设置标题和说明渲染为单行纯文本，没有多语言字段或样式钩子。插件面板里提供了重新排版的双语设置弹窗（齿轮图标）：中文标题后紧跟较小字号的英文标题，英文说明另起一行并使用独立背景，每个设置旁还有 tips 说明按钮；Orca 原生设置页仍以纯文本同时展示中英文。

## 常见问题

| 现象 | 可以尝试 |
| --- | --- |
| **看不到用量** | 打开「数据来源」，确认目录已被识别并启用，然后点击刷新。 |
| **某个 Agent 没出现** | 确认它有本地会话记录，或把目录添加到额外目录。被关闭的来源仍会列出，但不计入统计。 |
| **SSH 主机上的 OpenCode 或 Antigravity CLI 没出现** | 确认远端有带 `sqlite3` 模块的 `python3`，并在「数据来源」中查看该主机状态。 |
| **SSH 来源一直加载** | 确认主机已列在 **Settings → Plugins → Usage Meter** 的 **SSH hosts** 中，并且密钥或 ssh-agent 登录正常。远端需要是 Linux 或 macOS，暂不支持密码登录。 |
| **切换时间范围后总量没变** | 这个项目在更早日期可能没有用量。Tokens 卡同时显示日均值，方便看出范围变化。 |
| **费用和账单不一致** | 费用是按公开价格计算的估算值；未定价模型会被标记，也可以添加自定义价格。 |
| **只统计输入/输出 Token** | 在全局页打开「筛选」，关闭「包含缓存 Token」。 |
| **找不到面板** | 确认插件已在 **Settings → Plugins** 中启用，然后点击右侧栏的柱状图图标。 |

## 兼容性

- **Orca：** 1.4.248 或更高版本。
- **平台：** Windows、macOS 和 Linux。
- **Agent：** Claude Code、Codex、OpenCode、Antigravity CLI；每个都是可选的。
- **远程来源：** SSH 主机需要 Linux 或 macOS，只支持密钥或 ssh-agent 登录。远程会话详情、标题回退以及 OpenCode/Antigravity 数据读取需要远端有带 `sqlite3` 的 Python 3。

## 更新日志

版本记录见 [CHANGELOG.md](CHANGELOG.md)。

[MIT](LICENSE) · 基于 Etherll 的 [Usage Insights](https://github.com/Etherll/orca-usage-insights) 开发。
