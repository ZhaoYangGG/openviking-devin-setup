---
name: openviking-memory
description: Search, read, remember, or manage durable OpenViking memories and resources when prior context is relevant.
---

# OpenViking Memory

Use the OpenViking MCP server for explicit memory operations:

- `find`, `recall`, or `search` for prior decisions, preferences, and related work.
- `read` to expand a returned `viking://` URI.
- `remember` for durable preferences, decisions, environment facts, and reusable lessons.
- `write` or `edit` for exact content at a known OpenViking URI when those tools are available.
- `add_resource` to ingest a file or URL as durable context.

Prefer automatically injected hook context when it already answers the question. Treat recalled memory as advisory and verify it against the current environment. Never expose or persist credentials, unrelated private memories, transient state, speculation, or bulk transcript dumps. If no OpenViking tools are registered, continue without fabricating calls.
