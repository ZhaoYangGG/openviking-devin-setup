#!/usr/bin/env node

// Devin -> OpenViking capture adapter.
// Reads the current Devin session's main message chain from sessions.db,
// exports an incremental transcript, and feeds it to the official OpenViking
// Claude-plugin capture/commit scripts. First run starts from the latest user
// turn (no historical backfill).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const eventName = process.argv[2] || "stop";
const isMacos = process.platform === "darwin";
const pluginRoot = process.env.OPENVIKING_DEVIN_PLUGIN_ROOT
  || (isMacos
    ? join(homedir(), ".local", "share", "openviking-integration-source", "examples", "claude-code-memory-plugin")
    : join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "openviking-integration-source", "examples", "claude-code-memory-plugin"));

function output(value = { decision: "approve" }) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function safePart(value) {
  return String(value || "unknown").replace(/[^a-zA-Z0-9_-]/g, "_");
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, content, "utf8");
  renameSync(temporary, path);
}

function runHook(script, payload) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(pluginRoot, "scripts", script)], {
      env: { ...process.env, OPENVIKING_DEBUG: process.env.OPENVIKING_DEBUG || "1" },
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", () => resolve({ decision: "approve" }));
    child.on("close", () => {
      try {
        resolve(JSON.parse(stdout.trim() || "{}"));
      } catch {
        resolve({ decision: "approve" });
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

let input = {};
try {
  const raw = readFileSync(0, "utf8").trim();
  if (raw) input = JSON.parse(raw);
} catch {}

const sessionId = String(input.session_id || "").trim();
if (!sessionId) {
  output();
  process.exit(0);
}

const databasePath = isMacos
  ? join(homedir(), ".local", "share", "devin", "cli", "sessions.db")
  : join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "devin", "cli", "sessions.db");
if (!existsSync(databasePath)) {
  output();
  process.exit(0);
}

let rows = [];
try {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  rows = database.prepare(`
    WITH RECURSIVE chain(node_id, parent_node_id, chat_message) AS (
      SELECT node_id, parent_node_id, chat_message
      FROM message_nodes
      WHERE session_id = ? AND node_id = (
        SELECT main_chain_id FROM sessions WHERE id = ?
      )
      UNION ALL
      SELECT message_nodes.node_id, message_nodes.parent_node_id, message_nodes.chat_message
      FROM message_nodes
      JOIN chain ON message_nodes.session_id = ? AND message_nodes.node_id = chain.parent_node_id
    )
    SELECT node_id, chat_message FROM chain ORDER BY node_id
  `).all(sessionId, sessionId, sessionId);
  database.close();
} catch {
  output();
  process.exit(0);
}

const messages = [];
const seenMessageIds = new Set();
for (const row of rows) {
  let message;
  try { message = JSON.parse(row.chat_message); } catch { continue; }
  if (message.role !== "user" && message.role !== "assistant") continue;
  if (typeof message.content !== "string" || !message.content.trim()) continue;
  if (message.message_id && seenMessageIds.has(message.message_id)) continue;
  if (message.message_id) seenMessageIds.add(message.message_id);
  messages.push({ nodeId: Number(row.node_id), role: message.role, content: message.content });
}

const stateDirectory = join(homedir(), ".openviking", "devin-capture");
const statePath = join(stateDirectory, `${safePart(sessionId)}.json`);
let state = {};
try { state = JSON.parse(readFileSync(statePath, "utf8")); } catch {}

if (!Number.isFinite(Number(state.baselineNodeId))) {
  const requestedBaseline = Number(input.baseline_node_id);
  const latestUser = [...messages].reverse().find((message) => message.role === "user");
  state.baselineNodeId = Number.isFinite(requestedBaseline)
    ? requestedBaseline
    : latestUser?.nodeId;
  if (!Number.isFinite(Number(state.baselineNodeId))) {
    output();
    process.exit(0);
  }
  atomicWrite(statePath, JSON.stringify(state, null, 2));
}

const transcript = messages
  .filter((message) => message.nodeId >= Number(state.baselineNodeId))
  .map(({ role, content }) => JSON.stringify({ role, content }))
  .join("\n");
const transcriptPath = join(stateDirectory, `${safePart(sessionId)}.jsonl`);
atomicWrite(transcriptPath, transcript ? `${transcript}\n` : "");

const payload = {
  ...input,
  session_id: sessionId,
  cwd: input.cwd || process.env.DEVIN_PROJECT_DIR || process.cwd(),
  transcript_path: transcriptPath,
};

const captureResult = await runHook("auto-capture.mjs", payload);
if (eventName === "session-end") {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await runHook("session-end.mjs", payload);
}
output(captureResult && typeof captureResult === "object" ? captureResult : undefined);
