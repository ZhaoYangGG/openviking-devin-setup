---
name: openviking-devin-setup
description: Install or upgrade the OpenViking long-term-memory integration for Devin on Windows or macOS — hooks (auto profile injection, per-prompt recall, viking:// URI guard, auto conversation capture), MCP server, global rule, and memory skill. Use when the user asks to set up, reinstall, upgrade, or troubleshoot OpenViking integration for Devin/Windsurf.
---

# OpenViking → Devin Setup

Installs OpenViking's official hook plugin (1.0.10, from release v0.6.0) for Devin, plus the one part upstream does not have: a `devin` host module.

```
openviking-devin-setup/
├── SKILL.md
├── install.mjs             # idempotent installer, with backup and rollback
├── assets/
│   ├── devin/              # hosts/devin: host.mjs, decode.mjs, store.mjs
│   └── agents-rule.md      # global always-on rule
└── tests/devin.test.mjs
```

## What gets installed

`<devin>` is `~/.config/devin` (Windows: `%APPDATA%\devin`).

| Layer | Location | Purpose |
|---|---|---|
| Runtime | `~/.openviking/agent-integrations/devin/` | Official `agent-hook-plugin`, unmodified, with `hosts/devin` added |
| Hooks | `<devin>/config.json` | SessionStart profile, UserPromptSubmit recall, PreToolUse `viking://` guard, Stop capture, PreCompact and SessionEnd capture + commit |
| MCP | `<devin>/mcp_config.json` | `openviking` stdio server; credentials come from `ovcli.conf`, never from the MCP config |
| Rule, skills | `<devin>/AGENTS.md`, `<devin>/skills/` | How to use injected context and the OpenViking tools |
| Credentials | `~/.openviking/ovcli.conf` | Template only if absent; an existing file is never touched |

## Install / upgrade

Needs Node.js >= 22.13 (`node:sqlite`), git, and access to github.com.

```bash
node "<this-skill-dir>/install.mjs"
```

- `--repo-ref <ref>` installs another upstream release. The default is the one this adapter was tested with; run the tests before moving it.
- `--source <dir>` uses a local OpenViking checkout.
- `--rollback <backup-dir>` restores the Devin configuration. Every install prints its backup directory, under `~/.openviking/backups/`.

Upgrading from the 0.4.4 version: sessions continue where the old adapter stopped, and history is not sent again. Keep `~/.local/share/openviking-integration-source` and `<devin>/openviking` until every old Devin session is closed, because running sessions still use them and a rollback needs them.

## After installing

1. Put the API key into `~/.openviking/ovcli.conf`. NEVER ask the user to paste it into chat. The Volcengine URL is `https://api.vikingdb.cn-beijing.volces.com/openviking`, without a trailing `/mcp`.
2. Fully restart Devin and open a NEW session.
3. Check that `/hooks` lists 6 OpenViking hooks, a new session starts with an `<openviking-context>` block, and `~/.openviking/logs/devin-hooks.log` gets a `capture` line with `sent` > 0 after a turn.

## Troubleshooting

| Symptom | Fix |
|---|---|
| 401 | `api_key` empty or wrong in `ovcli.conf` |
| MCP 404 | The URL in `ovcli.conf` must not end with `/mcp` |
| Nothing captured | Look for `store_unreadable` in `devin-hooks.log`: Node too old, or `sessions.db` moved (`OPENVIKING_DEVIN_SESSIONS_DB` overrides the path) |
| Hooks not firing | Restart Devin completely; hooks load with a session |

## Design notes

- Devin's hook payloads carry no transcript. `store.mjs` reads `sessions.db` read-only, from `sessions.main_chain_id` up through `parent_node_id`, and follows a compaction summary's `summarized_from` to the turns it replaced.
- A message's `message_id` is its turn id. Devin copies messages when it rebuilds a context but keeps that id, so nothing is sent twice.
- Only typed prompts and assistant text are captured, not tool calls or their output.
- State: `~/.openviking/hook-state/devin/<session>.json`. Unsent turns wait in `~/.openviking/pending/`.
- Sessions are named `devin-<devin-session-name>`.

## Tests

```bash
OV_SOURCE=<OpenViking checkout> node --test tests/devin.test.mjs
```

They run the installer and the registered hook commands in a throwaway home, against a synthetic `sessions.db` and a mock server.
