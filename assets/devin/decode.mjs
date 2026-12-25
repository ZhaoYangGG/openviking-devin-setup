/**
 * Devin's stored messages as incremental turns. One message is one turn, and
 * its `message_id` is the turn's id, so neither a compaction nor a rebuilt
 * context changes which turns are already captured.
 */

import { createAgentLogger } from "../../lib/agent-hook-runtime.mjs";
import { resumeTurns, turnKey } from "../../lib/flow/turns.mjs";
import { readMessages } from "./store.mjs";

/** @param {import("../../lib/flow/host.d.mts").DecodeInput} input */
export function decode({ cursor, payload, cfg }) {
  let messages;
  try {
    messages = readMessages(payload.session_id);
  } catch (error) {
    // Nothing is acknowledged, so the next capture picks the turns up; a
    // boundary event still commits what earlier ones sent.
    createAgentLogger("devin", "decode", cfg).logError("store_unreadable", error);
    return { turns: [], cursorAfter: () => cursor };
  }
  const turns = messages.map(({ role, id, content }) => ({ role, content, ...(id ? { turnId: id } : {}) }));
  if (cursor?.capturedUntil === undefined) return resumeTurns(turns, cursor);
  const captured = turns.filter((_, index) => Date.parse(messages[index].createdAt) <= cursor.capturedUntil);
  return resumeTurns(turns, {
    lastTurnId: captured.findLast((turn) => turn.turnId)?.turnId ?? null,
    capturedTurnIds: captured.map(turnKey),
  });
}
