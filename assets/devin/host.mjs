/**
 * Devin (CLI and Desktop) for OpenViking's shared hook flow.
 *
 * Devin's hook payloads name the session but carry no transcript, so capture
 * is a trigger only: `decode` reads the conversation from Devin's own store.
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { userOvDir } from "../../lib/home.mjs";
import { DEFAULT_TOOL_HINTS, readToolEvent } from "../../lib/uri-guard.mjs";
import { decode } from "./decode.mjs";
import { sessionCreatedAt } from "./store.mjs";

// Capture failures are silent to the user, so hooks always keep their log
// (~/.openviking/logs/devin-hooks.log). It holds counts and ids, no message text.
if (/[\\/]hook\.mjs$/.test(process.argv[1] || "")) process.env.OPENVIKING_DEBUG ??= "1";
// The note after a compaction sends the model to the session_history tool, which
// server 0.5.9.6 does not offer, for tool outputs this adapter does not capture.
process.env.OPENVIKING_SESSION_HISTORY_POINTER ??= "0";

// Devin's tools by the shared hint they map to.
const TOOLS = { read: "read", grep: "grep", glob: "glob", find_file_by_name: "glob", edit: "edit", write: "write", exec: "bash" };

// Devin reaches MCP tools through mcp_call_tool, so the hint names that call.
function viaMcp(example) {
  const match = /^(\w+)\((.*)\)$/s.exec(example || "");
  return match ? `mcp_call_tool(server_name="openviking", tool_name="${match[1]}", arguments={${match[2]}})` : example;
}

const toolHints = Object.fromEntries([...new Set(Object.values(TOOLS))].map((name) => {
  const { tool, example } = DEFAULT_TOOL_HINTS[name];
  return [name, { tool, example: (uri, input) => viaMcp(typeof example === "function" ? example(uri, input) : example) }];
}));

function installedAt() {
  try {
    return Date.parse(JSON.parse(readFileSync(new URL("../../integration.json", import.meta.url), "utf8")).installedAt) || 0;
  } catch {
    return 0;
  }
}

/** @type {import("../../lib/flow/host.d.mts").Host} */
export default {
  id: "devin",
  sessionPrefix: "devin-",
  events: {
    SessionStart: "start",
    UserPromptSubmit: "prompt",
    PreToolUse: "toolCall",
    Stop: "turnEnd",
    PreCompact: "compactSoon",
    SessionEnd: "end",
  },
  budgets: {
    SessionStart: 25_000,
    UserPromptSubmit: 20_000,
    Stop: 25_000,
    PreCompact: 25_000,
    SessionEnd: 25_000,
  },
  canDetach: true,
  // The turns have to be on the server before the compacted context asks for them.
  syncEvents: ["PreCompact"],
  facts: {
    transcript: false,
    // A compacted chain keeps the rules and the summary, not what hooks injected.
    compactionDropsProfile: true,
    // The MCP server cannot tell which session calls it.
    historySession: "explicit",
  },
  toolHints,
  read(event, payload) {
    return {
      cwd: payload.cwd || process.env.DEVIN_PROJECT_DIR || undefined,
      prompt: typeof payload.prompt === "string" ? payload.prompt.trim() : "",
      eventId: event === "UserPromptSubmit" ? String(payload.prompt_id || "") : "",
      resumed: event === "SessionStart" && payload.source === "resume" ? "resume" : "",
    };
  },
  decode,
  tool(payload) {
    const { toolName, toolInput } = readToolEvent(payload);
    const name = TOOLS[String(toolName || "").toLowerCase()];
    return name ? { name, input: toolInput } : null;
  },
  emit(event, output) {
    if (output.deny) return { decision: "block", reason: output.deny };
    const context = output.context || output.notice;
    const hookEventName = output.notice ? "PreToolUse" : event;
    return context ? { hookSpecificOutput: { hookEventName, additionalContext: context } } : null;
  },
  /**
   * What the 0.4.4 adapter had captured. It exported the session on every Stop,
   * so its export's mtime is how far it got. A session it never saw, but older
   * than this install, starts from the install: history is not backfilled.
   */
  legacyCursor(nativeSessionId) {
    const name = String(nativeSessionId).replace(/[^a-zA-Z0-9_-]/g, "_");
    try {
      return { capturedUntil: statSync(join(userOvDir(), "devin-capture", `${name}.jsonl`)).mtimeMs };
    } catch { /* never captured by the old adapter */ }
    const installed = installedAt();
    const created = installed ? sessionCreatedAt(nativeSessionId) : 0;
    return created && created < installed ? { capturedUntil: installed } : undefined;
  },
};
