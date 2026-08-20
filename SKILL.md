---
name: openviking-devin-setup
description: Install or upgrade the OpenViking long-term-memory integration for Devin on Windows or macOS — hooks (auto profile injection, per-prompt recall, viking:// URI guard, auto conversation capture), MCP server, global rule, and memory skill. Use when the user asks to set up, reinstall, upgrade, or troubleshoot OpenViking integration for Devin/Windsurf.
---

# OpenViking → Devin Setup

Reusable installer for the OpenViking memory integration on Devin (Windows + macOS).
Everything needed ships inside this skill directory:

```
openviking-devin-setup/
├── SKILL.md            # this file
├── install.mjs         # idempotent installer (run with node)
└── assets/
    ├── uri-guard.mjs       # PreToolUse guard for viking:// URIs
    ├── devin-capture.mjs   # Devin sessions.db -> OpenViking capture adapter
    ├── agents-rule.md      # global always-on rule
    └── memory-skill.md     # openviking-memory skill
```

## What gets installed

| Layer | Windows location | macOS location | Purpose |
|---|---|---|---|
| Runtime | `%LOCALAPPDATA%\openviking-integration-source` | `~/.local/share/openviking-integration-source` | Official OpenViking repo (claude-code-memory-plugin scripts + mcp-proxy), session prefix patched `cc-` → `devin-` |
| Hooks | `%APPDATA%\devin\config.json` | `~/.config/devin/config.json` | SessionStart profile injection, UserPromptSubmit auto-recall, PreToolUse viking:// guard, Stop/SessionEnd auto capture + commit |
| Adapters | `%APPDATA%\devin\openviking\` | `~/.config/devin/openviking/` | `uri-guard.mjs`, `devin-capture.mjs` (reads Devin's `sessions.db`, exports incremental transcript; first run starts at the latest user turn — no history backfill) |
| MCP | `%APPDATA%\devin\mcp_config.json` | `~/.config/devin/mcp_config.json` | `openviking` stdio server via official `mcp-proxy.mjs`; credentials come from `~/.openviking/ovcli.conf`, never from MCP config |
| Rule | `%APPDATA%\devin\AGENTS.md` | `~/.config/devin/AGENTS.md` | How to treat injected `<openviking-context>` blocks |
| Skill | `%APPDATA%\devin\skills\openviking-memory\` | `~/.config/devin/skills/openviking-memory/` | Explicit find/read/remember operations |
| Credentials | `~/.openviking/ovcli.conf` | `~/.openviking/ovcli.conf` | Template only if absent; existing files are never touched |

## Install / upgrade

Prerequisites: Windows or macOS, Node.js >= 22 (for `node:sqlite`), git, network access to github.com.

Run the installer from this skill's directory:

```bash
node "<this-skill-dir>/install.mjs"
```

The installer auto-detects the platform and uses the correct paths.

Options: `--repo-ref <git-ref>` pins a specific upstream ref; `--skip-clone` reuses an existing runtime checkout.

The installer is idempotent — re-run it any time to upgrade. It merges configs (preserving unrelated hooks/servers), replaces only OpenViking-owned entries, and finishes with syntax checks plus a uri-guard smoke test.

## After installing

1. Fill in the API key in `~/.openviking/ovcli.conf` (`url` + `api_key`). NEVER ask the user to paste the key into chat; have them edit the file. Volcengine cloud URL is `https://api.vikingdb.cn-beijing.volces.com/openviking` — no trailing `/mcp` (the proxy appends it).
2. Fully restart Devin/Windsurf and open a NEW session (hooks/MCP load at startup).
3. Verify:
   - `/hooks` lists the 5 OpenViking hooks.
   - Listing MCP tools for server `openviking` shows ~10 tools (find/search/read/remember/...).
   - New sessions show injected `<openviking-context>` blocks.
   - After a turn completes, `~/.openviking/logs/cc-hooks.log` shows `auto-capture ... push_turns ok>0`; on SessionEnd a `commit ok:true` line appears and the session is visible at `viking://user/<user>/sessions/devin-<session-id>/`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Cloud health 401 | `api_key` empty/wrong in `ovcli.conf`; auth works when `ov health` or MCP `health` succeeds |
| MCP 404 | URL in `ovcli.conf` must not end with `/mcp` |
| Nothing captured | Check `~/.openviking/logs/cc-hooks.log` (set `OPENVIKING_DEBUG=1`); confirm `sessions.db` exists (Windows: `%APPDATA%\devin\cli\sessions.db`; macOS: `~/.local/share/devin/cli/sessions.db`) |
| `commit` says "Session not found" once | Race on first commit; the adapter waits 1.5s before SessionEnd commit — a later commit will succeed |
| Hooks not firing | Restart Devin completely; hooks only load into new sessions |

## Design notes (for maintenance)

- Devin's Stop hook does NOT provide `transcript_path`; `devin-capture.mjs` reconstructs it from Devin's `sessions.db` (Windows: `%APPDATA%\devin\cli\sessions.db`; macOS: `~/.local/share/devin/cli/sessions.db`) via `sessions.main_chain_id` → recursive walk up `message_nodes.parent_node_id`, keeping only non-empty user/assistant text and deduping by `message_id`.
- Per-session baseline state lives in `~/.openviking/devin-capture/<session>.json`; delete it to re-baseline.
- Session IDs are `devin-<devin-session-name>`; subagents would be `devin-<id>__subagent-<sub>`.
- Raw conversation goes to `viking://user/<user>/sessions/...`; long-term memories are extracted separately into `viking://user/<user>/memories/...` after commit. Not every message becomes a memory.
