# Plannotator for ZCode

为 ZCode Desktop 和 ZCode CLI 提供可视化计划评审、代码评审、文档批注和 Plannotator Inbox。

本插件只是对 `plannotator` 可执行文件的声明：ZCode 的钩子负责打开评审窗口，斜杠命令运行同一个 CLI。

## 环境要求

- ZCode Desktop 或 ZCode CLI。
- `plannotator` 可执行文件。Plannotator 安装脚本会把它放到 `~/.local/bin`（macOS/Linux）或 `%LOCALAPPDATA%\plannotator`（Windows）。ZCode Desktop 是 GUI 进程；如果它读不到该 PATH，请使用 Plannotator 安装脚本，它会把钩子和 MCP 服务器以绝对路径写入 `~/.zcode/cli/config.json`，并以同一路径复制斜杠命令。

## 提供的能力

| 能力 | 方式 |
| --- | --- |
| 计划评审 | `ExitPlanMode` 上的 `PermissionRequest` 打开计划窗口，并在用户批准或请求修改前保持当前回合。请求修改会结束当前回合，拒绝消息会带上评审反馈，模型可以看到。 |
| 规划上下文 | `EnterPlanMode` 上的 `PreToolUse` 在开启时注入 Plannotator 的规划上下文。 |
| 代码评审 | `/plannotator-review` |
| 批注文件、目录、HTML 或 URL | `/plannotator-annotate` |
| 批注上一条回复 | `/plannotator-last`（由 `Stop` 钩子提供） |
| Inbox | `/plannotator-inbox` 以及 `plannotator-inbox` MCP 服务器 |

## 安装

推荐使用 Plannotator 安装脚本：当 `${ZCODE_HOME:-~/.zcode}` 目录存在，且其中有 `cli/config.json` 或 PATH 上有 `zcode` 时，它会识别 ZCode，并在用户作用域写入命令、钩子和 MCP 服务器，同时把本插件复制到 Plannotator 数据目录。

如需通过 ZCode 安装插件，请在市场（例如 `zai-org/zcode-plugins`）中发布；本地市场需要在插件目录旁提供 `marketplace.json`，并把本目录作为插件的 `source`。ZCode 会运行本地目录和官方市场插件中的钩子；市场安装从 PATH 运行 `plannotator`，安装脚本复制的命令使用其绝对路径。

## 钩子同步执行

ZCode 会忽略 `async`，钩子在当前回合内执行。计划评审钩子会在整个评审期间保持回合（最长 96 小时）；`Stop` 钩子只追加一行回复缓存，毫秒级完成。

## 网络访问

插件本身不发起网络请求。`plannotator` 可执行文件可能检查更新、在用户请求时打开分享链接，或抓取用户要求批注的 URL，行为与其他 agent 一致。

## 本地文件

- `~/.plannotator/`（或 `$PLANNOTATOR_DATA_DIR`）：计划、草稿、历史、Inbox，以及 `zcode-last/messages.jsonl`（`Stop` 钩子写入的最近 200 条回复 / 14 天，并限制文件大小）。
- `~/.zcode/commands/plannotator-*.md`：安装脚本写入的斜杠命令。
- `~/.zcode/cli/config.json`：安装脚本写入的钩子和 `plannotator-inbox` MCP 服务器。
- 不会改动 `~/.zcode/skills/`。

## 卸载

运行 `plannotator uninstall`，它会移除安装脚本写入的钩子、MCP 条目、命令和插件源。通过 ZCode 界面安装的插件请在 **设置 → 插件管理** 中卸载。
