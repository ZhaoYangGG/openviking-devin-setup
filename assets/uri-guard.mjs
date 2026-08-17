#!/usr/bin/env node

import { readFileSync } from "node:fs";

function findVikingUri(value) {
  if (typeof value === "string") return value.match(/viking:\/\/[^\s"'`]+/i)?.[0] || "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const uri = findVikingUri(item);
      if (uri) return uri;
    }
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) {
      const uri = findVikingUri(item);
      if (uri) return uri;
    }
  }
  return "";
}

let input = {};
try {
  const raw = readFileSync(0, "utf8").trim();
  if (raw) input = JSON.parse(raw);
} catch {}

const uri = findVikingUri(input.tool_input ?? input.toolInput ?? input.input ?? {});
if (uri) {
  process.stdout.write(`${JSON.stringify({
    decision: "block",
    reason: `${uri} is an OpenViking virtual URI, not a local path. Use the OpenViking MCP read, grep, glob, list, or search tool instead.`,
  })}\n`);
}
