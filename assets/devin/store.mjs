/**
 * Read-only access to Devin's local conversation store, sessions.db.
 *
 * It is opened in place: recent rows may exist only in the WAL beside it.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function sessionsDbPath(env = process.env, platform = process.platform) {
  if (env.OPENVIKING_DEVIN_SESSIONS_DB) return env.OPENVIKING_DEVIN_SESSIONS_DB;
  const data = platform === "win32"
    ? env.APPDATA || join(homedir(), "AppData", "Roaming")
    : env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(data, "devin", "cli", "sessions.db");
}

function withDb(fn) {
  const path = sessionsDbPath();
  if (!existsSync(path)) throw new Error(`Devin session store not found: ${path}`);
  const sqlite = process.getBuiltinModule?.("node:sqlite");
  if (!sqlite) throw new Error(`capture needs Node.js 22.13 or later (found ${process.version})`);
  const db = new sqlite.DatabaseSync(path, { readOnly: true, timeout: 3000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** When the session was created, in ms, or 0 when that cannot be told. */
export function sessionCreatedAt(sessionId) {
  try {
    const row = withDb((db) => db.prepare("SELECT created_at AS at FROM sessions WHERE id = ?").get(String(sessionId)));
    return Number(row?.at || 0) * 1000;
  } catch {
    return 0;
  }
}

/**
 * The session's messages, oldest first: `{ role, id, content, createdAt }`,
 * only what the user typed and what the assistant said.
 *
 * Messages form a forest of which `main_chain_id` is the live tip. A compaction
 * starts a new root whose summary node names the tip it replaced in
 * `summarized_from`; following it keeps the turns before the compaction in
 * reach. A context rebuild copies nodes but keeps their `message_id`, so a
 * message is taken once by that id.
 */
export function readMessages(sessionId) {
  return withDb((db) => {
    const session = db.prepare("SELECT main_chain_id AS tip FROM sessions WHERE id = ?").get(String(sessionId));
    if (!session) throw new Error(`Devin session not found: ${sessionId}`);
    const node = db.prepare(`
      SELECT parent_node_id AS parent,
             json_extract(metadata, '$.summarized_from') AS summarizedFrom,
             json_extract(chat_message, '$.role') AS role,
             json_extract(chat_message, '$.message_id') AS id,
             json_extract(chat_message, '$.metadata.is_user_input') AS typed,
             json_extract(chat_message, '$.metadata.created_at') AS createdAt,
             CASE WHEN json_extract(chat_message, '$.role') IN ('user', 'assistant')
                  THEN json_extract(chat_message, '$.content') END AS content
      FROM (SELECT parent_node_id,
                   CASE WHEN json_valid(chat_message) THEN chat_message ELSE '{}' END AS chat_message,
                   CASE WHEN json_valid(metadata) THEN metadata END AS metadata
            FROM message_nodes WHERE session_id = ? AND node_id = ?)`);
    const messages = [];
    const visited = new Set();
    for (let at = session.tip; at != null && !visited.has(at);) {
      visited.add(at);
      const row = node.get(String(sessionId), at);
      if (!row) break;
      const said = row.role === "assistant" || (row.role === "user" && row.typed === 1);
      if (said && row.summarizedFrom == null && typeof row.content === "string" && row.content.trim()) {
        messages.push({ role: row.role, id: row.id || "", content: row.content, createdAt: row.createdAt || "" });
      }
      at = row.summarizedFrom ?? row.parent;
    }
    const seen = new Set();
    return messages.reverse().filter(({ id, role }) => {
      const key = `${id}:${role}`;
      return !id || (!seen.has(key) && Boolean(seen.add(key)));
    });
  });
}
