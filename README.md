# openviking-devin-setup

为 **Devin（Windsurf 内置 Devin / Devin CLI）** 一键安装 [OpenViking](https://github.com/volcengine/OpenViking) 长期记忆集成的可复用 Skill。

OpenViking 官方为 Claude Code / Codex / Cursor 等提供了记忆插件，但没有 Devin 适配。本仓库参照官方 Cursor 集成方案，把同等的四层能力移植到了 Devin：

| 能力 | 说明 |
|---|---|
| 会话启动注入 | SessionStart 注入用户画像、记忆索引与 skill 目录；上下文压缩后自动补回画像 |
| 逐条自动召回 | UserPromptSubmit 按当前问题检索记忆并注入 `<openviking-context>` |
| URI 防护 | PreToolUse 阻止把 `viking://` 虚拟路径当本地文件读写，`ov` 命令正常放行 |
| 自动对话捕获 | Stop 增量写入，PreCompact / SessionEnd 写入并 commit，触发长期记忆抽取 |
| 离线重试 | 服务端不可用时写入本地队列，恢复后补发 |
| MCP 工具 | 服务端提供的全部工具，凭据从 `~/.openviking/ovcli.conf` 读取 |
| Rule + Skill | 指导 Agent 正确使用注入记忆与显式记忆操作 |

> 运行时是 OpenViking 官方插件 1.0.10（release v0.6.0），不做修改；本仓库只新增 Devin 宿主模块。Devin 的 Hook 不提供对话内容，所以模块只读 Devin 本地的 `sessions.db`，用消息 ID 去重：压缩上下文不会漏记，也不会重复写入。只捕获用户输入和助手文本，不捕获工具调用。

## 环境要求

- **Windows** 或 **macOS**
- Node.js **≥ 22.13**（读取 `sessions.db` 依赖内置 `node:sqlite`）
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

1. 拉取固定版本的 OpenViking 官方插件，加入 Devin 模块，先在临时目录检查，通过后才改动本机
2. 把 Devin 现有配置备份到 `~/.openviking/backups/devin-<时间>/`
3. 安装运行时到 `~/.openviking/agent-integrations/devin/`
4. 合并 6 个 Hook 到 `config.json`、`openviking` MCP server 到 `mcp_config.json`（保留你已有的其他配置，替换本仓库旧版条目）
5. 写入全局 Rule（`AGENTS.md`）和 OpenViking 官方 Skill
6. 若 `~/.openviking/ovcli.conf` 不存在则创建模板（**绝不覆盖已有凭据**）

> Devin 配置目录：Windows 为 `%APPDATA%\devin`；macOS 为 `~/.config/devin`。

可选参数：

```bash
node install.mjs --repo-ref <git-ref>       # 换用其他上游版本（默认是测试过的版本）
node install.mjs --source <OpenViking 目录>  # 使用本地 checkout
node install.mjs --rollback <备份目录>       # 恢复安装前的 Devin 配置
```

### 从旧版（0.4.4）升级

重新运行 `install.mjs` 即可。已有会话从旧版停下的位置继续，不会重发历史。旧目录（macOS：`~/.local/share/openviking-integration-source`、`~/.config/devin/openviking`；Windows：`%LOCALAPPDATA%\openviking-integration-source`、`%APPDATA%\devin\openviking`）会保留，供仍在运行的旧会话和回滚使用；确认新版正常后可自行删除。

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

- 在 Devin 中运行 `/hooks`，应看到 6 个 OpenViking Hook
- 让 Devin 列出 MCP server `openviking` 的工具
- 新会话开头出现 `<openviking-context>` 注入块
- 一轮对话结束后，`~/.openviking/logs/devin-hooks.log` 出现 `capture` 且 `sent` 大于 0；会话结束出现 `commit` 且 `ok:true`
- 服务端 `viking://user/<user>/sessions/devin-<会话名>/` 下可以看到 messages.jsonl 与归档

跨会话记忆测试：新会话说一个偏好（如“记住我的测试标记是 XXX”），等回复完成后另开会话询问。

## 故障排查

| 现象 | 处理 |
|---|---|
| 云服务返回 401 | `ovcli.conf` 的 `api_key` 为空或错误 |
| MCP 连接 404 | `url` 末尾多写了 `/mcp`，去掉 |
| 没有捕获记录 | 查看 `~/.openviking/logs/devin-hooks.log` 是否有 `store_unreadable`：Node 版本过低，或 `sessions.db` 不在默认位置（可用 `OPENVIKING_DEVIN_SESSIONS_DB` 指定） |
| Hook 没触发 | 完全退出并重启 Devin，Hook 只在新会话加载 |

## 仓库结构

```
openviking-devin-setup/
├── SKILL.md                # Devin Skill 定义（安装/升级/排查指引）
├── install.mjs             # 幂等安装器，带备份与回滚
├── README.md
├── assets/
│   ├── devin/              # Devin 宿主模块（host / decode / store）
│   └── agents-rule.md      # 全局 Rule 模板
└── tests/devin.test.mjs    # 隔离环境端到端测试
```

## 卸载

`<devin>` 在 Windows 上是 `%APPDATA%\devin`，macOS 上是 `~/.config/devin`。

1. 从 `<devin>/config.json` 的 `hooks` 中删除含 `agent-integrations/devin` 的条目
2. 从 `<devin>/mcp_config.json` 删除 `mcpServers.openviking`
3. 删除 `~/.openviking/agent-integrations/devin/` 与 `<devin>/skills/` 下的 `openviking-*`
4. 按需删除 `<devin>/AGENTS.md` 中的 OpenViking 段落；`~/.openviking/` 下的凭据与日志自行决定是否保留

## 安全说明

- 本仓库不含任何密钥；API Key 只存在于本机 `~/.openviking/ovcli.conf`
- 对话原文写入你自己的 OpenViking 服务；长期记忆由服务端 commit 后抽取，两者分层存储
- `ov rm` / MCP `forget` 均为不可逆删除，请谨慎使用
