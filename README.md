# openviking-devin-setup

为 **Devin（Windsurf 内置 Devin / Devin CLI）** 一键安装 [OpenViking](https://github.com/volcengine/OpenViking) 长期记忆集成的可复用 Skill。

OpenViking 官方为 Claude Code / Codex / Cursor 等提供了记忆插件，但没有 Devin 适配。本仓库参照官方 Cursor 集成方案，把同等的四层能力移植到了 Devin：

| 能力 | 说明 |
|---|---|
| 会话启动注入 | SessionStart Hook 自动注入用户画像与记忆索引 |
| 逐条自动召回 | UserPromptSubmit Hook 按当前问题检索记忆并注入 `<openviking-context>` |
| URI 防护 | PreToolUse Hook 阻止把 `viking://` 虚拟路径当本地文件读取 |
| 自动对话捕获 | Stop/SessionEnd Hook 从 Devin 本地会话库增量导出对话，写入 OpenViking Session 并 commit 触发长期记忆抽取 |
| MCP 工具 | `find / search / read / remember / add_resource ...` 约 10 个工具，凭据从 `~/.openviking/ovcli.conf` 读取 |
| Rule + Skill | 指导 Agent 正确使用注入记忆与显式记忆操作 |

> 关键差异：Devin 的 Stop Hook 不提供 `transcript_path`，本仓库的 `devin-capture.mjs` 适配器通过读取 Devin 本地 `sessions.db` 重建增量 transcript，再交给 OpenViking 官方捕获脚本。首次运行只从当前轮开始，不回灌历史。

## 环境要求

- **Windows** 或 **macOS**
- Node.js **≥ 22**（捕获适配器依赖内置 `node:sqlite`）
- git（用于拉取 OpenViking 官方运行时）
- 一个可用的 OpenViking 服务（火山引擎云服务或自建）及 API Key

> 安装器自动检测平台，Windows 和 macOS 使用各自正确的路径（见下表）。

## 安装

在目标电脑上：

### 方式一：通过 AI Agent 安装（推荐）

把下面这段提示词完整复制，发送给你的 AI 助手（Devin、Claude Code、Codex、Cursor、Trae 等），它会自动完成本机的安装和配置：

```text
请帮我从 GitHub 仓库安装 OpenViking Devin 集成：
https://github.com/ZhaoYangGG/openviking-devin-setup

操作步骤：
1. 把这个仓库克隆到 Devin 的全局 skills 目录：
   - Windows: %APPDATA%\devin\skills\openviking-devin-setup
   - macOS:   ~/.config/devin/skills/openviking-devin-setup
2. 运行安装器（安装器会自动检测平台）：
   - Windows: node "%APPDATA%\devin\skills\openviking-devin-setup\install.mjs"
   - macOS:   node ~/.config/devin/skills/openviking-devin-setup/install.mjs
3. 检查并引导我填写 ~/.openviking/ovcli.conf 中的 API Key（不要让我把 Key 粘贴到聊天里）
4. 完成后验证 OpenViking MCP、Hook 和自动捕获是否工作正常
5. 如果有报错，对照仓库 README 的故障排查表处理
```

点击仓库页面的「复制提示词」按钮（或在 README 里复制上面文本），粘贴到你的 Agent 对话框即可。Agent 会自动调用仓库里的 `install.mjs` 完成部署。

### 方式二：手动终端安装

不依赖 Agent，在终端中执行：

**Windows (PowerShell):**

```powershell
# 1. 克隆到 Devin 全局 skills 目录
git clone https://github.com/ZhaoYangGG/openviking-devin-setup.git "$env:APPDATA\devin\skills\openviking-devin-setup"

# 2. 运行安装器（幂等，可重复运行升级）
node "$env:APPDATA\devin\skills\openviking-devin-setup\install.mjs"
```

**macOS (bash/zsh):**

```bash
# 1. 克隆到 Devin 全局 skills 目录
git clone https://github.com/ZhaoYangGG/openviking-devin-setup.git ~/.config/devin/skills/openviking-devin-setup

# 2. 运行安装器（幂等，可重复运行升级）
node ~/.config/devin/skills/openviking-devin-setup/install.mjs
```

随后按终端输出的 Next steps 手动完成：填写 API Key → 重启 Devin → 验证。

### 安装器做了什么

两种方式底层都是同一个 `install.mjs`，它会自动完成：

1. 克隆/更新 OpenViking 官方仓库到运行时目录（Windows: `%LOCALAPPDATA%\openviking-integration-source`；macOS: `~/.local/share/openviking-integration-source`）
2. 把官方 Session 前缀 `cc-` 补丁为 `devin-`（Session 命名为 `devin-<会话名>`）
3. 安装适配器到 Devin 配置目录下的 `openviking\`（Windows: `%APPDATA%\devin\openviking\`；macOS: `~/.config/devin/openviking/`）
4. 合并 5 个 Hook 到 Devin 配置目录的 `config.json`（保留你已有的其他 Hook）
5. 合并 `openviking` MCP server 到 Devin 配置目录的 `mcp_config.json`（保留其他 server）
6. 写入全局 Rule（`AGENTS.md`）和 `openviking-memory` Skill
7. 若 `~/.openviking/ovcli.conf` 不存在则创建模板（**绝不覆盖已有凭据**）
8. 全部脚本语法检查 + URI 防护冒烟测试

> **平台路径对照：** Devin 在 Windows 上配置和数据都在 `%APPDATA%\devin`；macOS 上配置在 `~/.config/devin`，数据在 `~/.local/share/devin`。安装器自动选择正确路径。

可选参数：

```bash
node install.mjs --repo-ref <git-ref>   # 固定上游版本
node install.mjs --skip-clone            # 复用已有运行时 checkout
```

## 安装后配置

1. 编辑 `~/.openviking/ovcli.conf`，填入 API Key（不要把 Key 粘贴到聊天中）：

   ```json
   {
     "url": "https://api.vikingdb.cn-beijing.volces.com/openviking",
     "api_key": "你的 API Key"
   }
   ```

   注意 URL **末尾不要加 `/mcp`**，代理会自动追加。

2. 完全重启 Devin/Windsurf 并新建会话。

## 验证

- 在 Devin 中运行 `/hooks`，应看到 5 个 OpenViking Hook
- 让 Devin 列出 MCP server `openviking` 的工具，应有约 10 个
- 新会话开头出现 `<openviking-context>` 注入块
- 一轮对话结束后，`~/.openviking/logs/cc-hooks.log` 出现 `push_turns ok>0`；会话结束出现 `commit ok:true`
- 服务端 `viking://user/<user>/sessions/devin-<会话名>/` 下可以看到 messages.jsonl 与归档

跨会话记忆测试：新会话说一个偏好（如“记住我的测试标记是 XXX”），等回复完成后另开会话询问。

## 故障排查

| 现象 | 处理 |
|---|---|
| 云服务返回 401 | `ovcli.conf` 的 `api_key` 为空或错误 |
| MCP 连接 404 | `url` 末尾多写了 `/mcp`，去掉 |
| 没有捕获记录 | 设 `OPENVIKING_DEBUG=1` 查看 `~/.openviking/logs/cc-hooks.log`；确认 `sessions.db` 存在（Windows: `%APPDATA%\devin\cli\sessions.db`；macOS: `~/.local/share/devin/cli/sessions.db`） |
| 首次 commit 报 Session not found | 已知竞态，适配器已内置 1.5s 延迟重试，后续 commit 会成功 |
| Hook 没触发 | 完全退出并重启 Devin，Hook 只在新会话加载 |
| 想重新设定捕获起点 | 删除 `~/.openviking/devin-capture/<会话名>.json` |

## 仓库结构

```
openviking-devin-setup/
├── SKILL.md                # Devin Skill 定义（安装/升级/排查指引）
├── install.mjs             # 幂等安装器
├── README.md
└── assets/
    ├── uri-guard.mjs       # viking:// URI 防护 Hook
    ├── devin-capture.mjs   # Devin sessions.db → OpenViking 捕获适配器
    ├── agents-rule.md      # 全局 Rule 模板
    └── memory-skill.md     # openviking-memory Skill 模板
```

## 卸载

**Windows:**

1. 从 `%APPDATA%\devin\config.json` 的 `hooks` 中删除含 `openviking` 的条目
2. 从 `%APPDATA%\devin\mcp_config.json` 删除 `mcpServers.openviking`
3. 删除目录：`%APPDATA%\devin\openviking\`、`%APPDATA%\devin\skills\openviking-memory\`、`%APPDATA%\devin\skills\openviking-devin-setup\`、`%LOCALAPPDATA%\openviking-integration-source\`
4. 按需删除 `%APPDATA%\devin\AGENTS.md` 中的 OpenViking 段落；`~/.openviking/` 下的凭据与日志自行决定是否保留

**macOS:**

1. 从 `~/.config/devin/config.json` 的 `hooks` 中删除含 `openviking` 的条目
2. 从 `~/.config/devin/mcp_config.json` 删除 `mcpServers.openviking`
3. 删除目录：`~/.config/devin/openviking/`、`~/.config/devin/skills/openviking-memory/`、`~/.config/devin/skills/openviking-devin-setup/`、`~/.local/share/openviking-integration-source/`
4. 按需删除 `~/.config/devin/AGENTS.md` 中的 OpenViking 段落；`~/.openviking/` 下的凭据与日志自行决定是否保留

## 安全说明

- 本仓库不含任何密钥；API Key 只存在于本机 `~/.openviking/ovcli.conf`
- 对话原文写入你自己的 OpenViking 服务；长期记忆由服务端 commit 后抽取，两者分层存储
- `ov rm` / MCP `forget` 均为不可逆删除，请谨慎使用
