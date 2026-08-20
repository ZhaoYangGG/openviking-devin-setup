#!/usr/bin/env node

// OpenViking -> Devin integration installer (Windows + macOS).
// Idempotent: safe to re-run for upgrades. Never prints or stores API keys.
//
// Usage: node install.mjs [--repo-ref <git-ref>] [--skip-clone]

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "assets");

const argv = process.argv.slice(2);
const getArg = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const repoRef = getArg("--repo-ref") || "main";
const skipClone = argv.includes("--skip-clone");

// Platform-aware paths.
// Windows: config and data both under %APPDATA%\devin; runtime under %LOCALAPPDATA%.
// macOS:   config under ~/.config/devin; runtime under ~/.local/share (XDG-style).
const isMacos = process.platform === "darwin";
const devinDir = isMacos
  ? join(homedir(), ".config", "devin")
  : join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "devin");
const ovHome = join(homedir(), ".openviking");
const repoDir = isMacos
  ? join(homedir(), ".local", "share", "openviking-integration-source")
  : join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "openviking-integration-source");
const pluginRoot = join(repoDir, "examples", "claude-code-memory-plugin");
const adapterDir = join(devinDir, "openviking");

const toPosix = (path) => path.replace(/\\/g, "/");
const log = (message) => console.log(`==> ${message}`);
const fail = (message) => { console.error(`xx  ${message}`); process.exit(1); };

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

// 1. Prerequisites -----------------------------------------------------------
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 22) fail(`Node.js >= 22 required for node:sqlite (found ${process.version}).`);
try { execFileSync("git", ["--version"], { stdio: "ignore" }); }
catch { fail("git is required on PATH."); }
log(`Node ${process.version}, git available`);

// 2. Fetch / update the official OpenViking runtime ---------------------------
if (!skipClone) {
  if (existsSync(join(repoDir, ".git"))) {
    log(`Updating runtime at ${repoDir} (${repoRef})`);
    execFileSync("git", ["-C", repoDir, "fetch", "--depth", "1", "origin", repoRef], { stdio: "inherit" });
    execFileSync("git", ["-C", repoDir, "checkout", "-f", "FETCH_HEAD"], { stdio: "inherit" });
  } else if (existsSync(repoDir)) {
    fail(`${repoDir} exists but is not a git checkout; move it away and re-run.`);
  } else {
    log(`Cloning OpenViking runtime to ${repoDir}`);
    execFileSync("git", ["clone", "--depth", "1", "--branch", repoRef,
      "https://github.com/volcengine/OpenViking.git", repoDir], { stdio: "inherit" });
  }
}
if (!existsSync(join(pluginRoot, "scripts", "auto-capture.mjs"))) {
  fail("OpenViking runtime is missing claude-code-memory-plugin scripts.");
}

// 3. Patch session prefix cc- -> devin- ---------------------------------------
const ovSessionPath = join(pluginRoot, "scripts", "lib", "ov-session.mjs");
const ovSession = readFileSync(ovSessionPath, "utf8");
if (ovSession.includes('deriveHarnessSessionId("cc-"')) {
  writeFileSync(ovSessionPath, ovSession.replace('deriveHarnessSessionId("cc-"', 'deriveHarnessSessionId("devin-"'), "utf8");
  log("Patched session prefix: cc- -> devin-");
} else if (ovSession.includes('deriveHarnessSessionId("devin-"')) {
  log("Session prefix already devin-");
} else {
  fail("Unexpected ov-session.mjs layout; upstream changed — review before continuing.");
}

// 4. Install adapters ---------------------------------------------------------
mkdirSync(adapterDir, { recursive: true });
for (const file of ["uri-guard.mjs", "devin-capture.mjs"]) {
  cpSync(join(assets, file), join(adapterDir, file));
}
log(`Adapters installed to ${adapterDir}`);

// 5. Merge Devin hooks config -------------------------------------------------
const configPath = join(devinDir, "config.json");
const config = readJson(configPath, { version: 1 });
const hookCommand = (script, extra = "") =>
  `node "${toPosix(script)}"${extra ? ` ${extra}` : ""}`;
const hookEntry = (command, timeout, matcher = "") =>
  ({ matcher, hooks: [{ type: "command", command, timeout }] });
const isOpenVikingHook = (group) =>
  JSON.stringify(group).includes("openviking") || JSON.stringify(group).includes("openviking-integration-source");

config.hooks = config.hooks || {};
const desiredHooks = {
  SessionStart: hookEntry(hookCommand(join(pluginRoot, "scripts", "session-start.mjs")), 120),
  UserPromptSubmit: hookEntry(hookCommand(join(pluginRoot, "scripts", "auto-recall.mjs")), 60),
  PreToolUse: hookEntry(hookCommand(join(adapterDir, "uri-guard.mjs")), 5, "^(read|grep|glob|exec)$"),
  Stop: hookEntry(hookCommand(join(adapterDir, "devin-capture.mjs"), "stop"), 45),
  SessionEnd: hookEntry(hookCommand(join(adapterDir, "devin-capture.mjs"), "session-end"), 30),
};
for (const [event, entry] of Object.entries(desiredHooks)) {
  const existing = Array.isArray(config.hooks[event]) ? config.hooks[event] : [];
  config.hooks[event] = [...existing.filter((group) => !isOpenVikingHook(group)), entry];
}
writeJson(configPath, config);
log(`Hooks merged into ${configPath}`);

// 6. Merge MCP server ---------------------------------------------------------
const mcpPath = join(devinDir, "mcp_config.json");
const mcp = readJson(mcpPath, {});
mcp.mcpServers = mcp.mcpServers || {};
mcp.mcpServers.openviking = {
  command: "node",
  args: [toPosix(join(pluginRoot, "servers", "mcp-proxy.mjs"))],
  env: { OPENVIKING_INTEGRATION_ID: "openviking-memory-devin" },
};
writeJson(mcpPath, mcp);
log(`MCP server merged into ${mcpPath}`);

// 7. Global rule + memory skill ----------------------------------------------
const agentsPath = join(devinDir, "AGENTS.md");
const rule = readFileSync(join(assets, "agents-rule.md"), "utf8");
const existingAgents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : "";
if (!existingAgents.includes("# OpenViking Memory")) {
  writeFileSync(agentsPath, existingAgents ? `${existingAgents.trimEnd()}\n\n${rule}` : rule, "utf8");
  log(`Rule written to ${agentsPath}`);
} else {
  log("AGENTS.md already contains the OpenViking rule");
}
const memorySkillPath = join(devinDir, "skills", "openviking-memory", "SKILL.md");
mkdirSync(dirname(memorySkillPath), { recursive: true });
cpSync(join(assets, "memory-skill.md"), memorySkillPath);
log(`Memory skill installed to ${memorySkillPath}`);

// 8. Credentials template (never overwrite an existing key) --------------------
const ovcliPath = join(ovHome, "ovcli.conf");
if (!existsSync(ovcliPath)) {
  writeJson(ovcliPath, { url: "https://api.vikingdb.cn-beijing.volces.com/openviking", api_key: "" });
  log(`Credentials template created at ${ovcliPath} — fill in api_key manually.`);
} else {
  log(`Existing ${ovcliPath} kept unchanged`);
}

// 9. Verification --------------------------------------------------------------
for (const script of [
  join(adapterDir, "uri-guard.mjs"),
  join(adapterDir, "devin-capture.mjs"),
  join(pluginRoot, "scripts", "session-start.mjs"),
  join(pluginRoot, "scripts", "auto-recall.mjs"),
  join(pluginRoot, "scripts", "auto-capture.mjs"),
  join(pluginRoot, "servers", "mcp-proxy.mjs"),
]) {
  execFileSync(process.execPath, ["--check", script], { stdio: "inherit" });
}
const guardOut = execFileSync(process.execPath, [join(adapterDir, "uri-guard.mjs")], {
  input: JSON.stringify({ tool_name: "read", tool_input: { file_path: "viking://user/test" } }),
}).toString();
if (!guardOut.includes('"decision":"block"')) fail("uri-guard smoke test failed.");
log("Syntax checks and uri-guard smoke test passed");

console.log(`
Done. Next steps:
  1. Put your OpenViking API key into ${ovcliPath} (do not paste it into chat).
  2. Fully restart Devin/Windsurf and open a NEW session.
  3. Verify: /hooks shows 5 OpenViking hooks; ask Devin to list MCP server "openviking" tools.
  4. Test memory: state a preference, finish the turn, then ask about it in a fresh session.
Troubleshooting: set OPENVIKING_DEBUG=1 and check ~/.openviking/logs/cc-hooks.log
`);
