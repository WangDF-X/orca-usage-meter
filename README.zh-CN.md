<p align="right">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<h1 align="center">
  <img src="images/icon.png" alt="" height="72"><br>
  Usage Meter
</h1>

在 Orca 右侧栏查看 **Claude Code、Codex、OpenCode 和 Antigravity CLI** 的 Token 用量、上下文占用和预估 API 费用。

<p align="center">
  <img src="images/screenshot-sidebar-zh.png" alt="左侧为所选会话的上下文占用，右侧为全局每日用量与费用趋势" width="900">
</p>

## 安装

在 Orca **1.4.248 或更高版本**中，打开 **Settings → Plugins → Add plugin → From a Git URL**，粘贴以下地址：

```text
https://github.com/WangDF-X/orca-usage-meter
```

点击右侧栏的柱状图图标打开面板。状态栏显示今日 Token 用量，悬停可查看预估费用和缓存命中率，点击可显示或隐藏右侧栏。

## 查看用量

- **所选会话**：默认打开这一页。搜索并选择会话，即可查看累计用量、费用、活跃时段和模型排行。当前工作区已打开的会话优先显示，面板会记住上次选择。记录支持时，还能查看每轮上下文占用和响应耗时。
- **项目**：自动跟随 Orca 当前聚焦的工作区，按所选时间范围显示该项目的每日 Token、费用和各工作区用量。项目页不筛选数据来源，已删除的工作区仍保留历史。
- **全局用量**：在同一张图上对比 Token 用量和费用，可按日期、智能体、模型、机器或 Orca 工作树筛选。下方提供 26 周热力图、模型与项目排行，以及可排序的「日期 × 模型」明细表。

智能体完成一轮对话后，用量会自动更新。点击右上角的刷新按钮可立即重新扫描。

## 数据来源与价格

插件读取本机的 Claude Code 和 Codex 会话记录，以及 OpenCode 和 Antigravity CLI 数据库。在 **Settings → Plugins → Usage Meter** 中，可为 Claude Code 和 Codex 添加额外目录或 Linux、macOS SSH 主机。展开全局页的「数据来源」即可查看状态或启停目录。

费用按公开 API 价格估算，可能与实际账单不同。点击「同步价格」可获取 [LiteLLM](https://github.com/BerriAI/litellm) 和 [models.dev](https://models.dev) 的最新价格，预览差异后只应用勾选的条目。支持撤销更新或恢复内置价格。

用量在本机统计，同步价格时不会上传用量数据。插件仅缓存用量元数据，不缓存消息正文或工具输出。

<details>
<summary>自定义价格（可选）</summary>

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

## 开发

使用 Node.js 22.13 或更高版本，无需安装额外依赖。

```sh
node scripts/build.mjs
node --test tests/*.test.mjs
orca plugin dev load .
```

[MIT](LICENSE) · 基于 Etherll 的 [Usage Insights](https://github.com/Etherll/orca-usage-insights) 开发。
