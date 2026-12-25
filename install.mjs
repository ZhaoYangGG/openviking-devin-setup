#!/usr/bin/env node

// OpenViking -> Devin integration installer (Windows + macOS + Linux).
// Idempotent: safe to re-run for upgrades. Never prints or stores API keys.
//
// Usage: node install.mjs [--repo-ref <git-ref>] [--source <OpenViking checkout>]
//        node install.mjs --rollback <backup-dir>

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The upstream release this adapter was tested with. Its plugin moves files
// between releases, so a newer one is an explicit choice (--repo-ref).
const TESTED_REF = "v0.6.0";
const REPO = "https://github.com/volcengine/OpenViking.git";

const assets = join(dirname(fileURLToPath(import.meta.url)), "assets");
const getArg = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const devinDir = process.platform === "win32"
  ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "devin")
  : join(homedir(), ".config", "devin");
const ovHome = join(homedir(), ".openviking");
const runtime = join(ovHome, "agent-integrations", "devin");
const configPath = join(devinDir, "config.json");
const mcpPath = join(devinDir, "mcp_config.json");
const agentsPath = join(devinDir, "AGENTS.md");
const skillsDir = join(devinDir, "skills");
const SKILLS = ["openviking-memory", "openviking-skills", "openviking-rule-search", "ov-experience-memory"];

const toPosix = (path) => path.replace(/\\/g, "/");
const log = (message) => console.log(`==> ${message}`);
const fail = (message) => { console.error(`xx  ${message}`); process.exit(1); };

// A config that does not parse is the user's to fix: treating it as empty would erase it.
function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, "utf8")); } catch (error) { return fail(`${path} is not valid JSON: ${error.message}`); }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

const managed = [configPath, mcpPath, agentsPath, ...SKILLS.map((name) => join(skillsDir, name))];
const backupName = (path) => toPosix(path.slice(devinDir.length + 1));

// Rollback ----------------------------------------------------------------------
if (process.argv.includes("--rollback")) {
  const from = getArg("--rollback");
  if (!from || !existsSync(join(from, "manifest.json"))) fail("--rollback needs a backup directory that has a manifest.json.");
  const { existed } = readJson(join(from, "manifest.json"));
  for (const path of managed) {
    rmSync(path, { recursive: true, force: true });
    if (existed.includes(backupName(path))) cpSync(join(from, backupName(path)), path, { recursive: true });
  }
  log(`Restored Devin configuration from ${from}; restart Devin to load it.`);
  process.exit(0);
}

// 1. Prerequisites --------------------------------------------------------------
if (!process.getBuiltinModule?.("node:sqlite")) fail(`Node.js >= 22.13 required for node:sqlite (found ${process.version}).`);
const config = readJson(configPath, { version: 1 });
const mcp = readJson(mcpPath, {});

// 2. Fetch the official plugin ----------------------------------------------------
let source = getArg("--source");
const repoRef = getArg("--repo-ref") || TESTED_REF;
const work = mkdtempSync(join(tmpdir(), "openviking-devin-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
if (!source) {
  source = join(work, "OpenViking");
  log(`Fetching OpenViking ${repoRef}`);
  const git = (...args) => execFileSync("git", args, { stdio: ["ignore", "ignore", "inherit"] });
  git("-c", "advice.detachedHead=false", "clone", "-q", "--depth", "1", "--branch", repoRef, "--filter=blob:none", "--sparse", REPO, source);
  git("-C", source, "sparse-checkout", "set", "examples/agent-hook-plugin");
}
const plugin = join(source, "examples", "agent-hook-plugin");
for (const file of ["plugin.json", "scripts/hook.mjs", "scripts/uri-guard.mjs", "servers/mcp-proxy.mjs", "hosts/index.mjs", "lib/flow/entry.mjs"]) {
  if (!existsSync(join(plugin, file))) fail(`${file} is missing from the plugin at ${repoRef}; upstream changed, nothing was installed.`);
}
const { version } = readJson(join(plugin, "plugin.json"));

// 3. Assemble and check the runtime before anything live changes --------------------
const staged = join(work, "devin");
cpSync(plugin, staged, { recursive: true });
for (const name of [".claude-plugin", ".codex-plugin", ".mcp.json", "hooks", "commands", "mods", "scripts/statusline.mjs", "scripts/ov-memory-doctor.mjs"]) {
  rmSync(join(staged, name), { recursive: true, force: true });
}
for (const entry of readdirSync(join(staged, "hosts"), { withFileTypes: true })) {
  if (entry.isDirectory()) rmSync(join(staged, "hosts", entry.name), { recursive: true, force: true });
}
cpSync(join(assets, "devin"), join(staged, "hosts", "devin"), { recursive: true });
const now = new Date().toISOString();
writeJson(join(staged, "integration.json"), {
  schemaVersion: 1,
  id: "openviking-memory",
  version,
  client: "devin",
  source: getArg("--source") ? "checkout" : repoRef,
  capabilities: ["hooks", "mcp", "skills"],
  hooksConfig: configPath,
  mcpConfig: mcpPath,
  // Sessions older than the first install are not backfilled (hosts/devin/host.mjs).
  installedAt: readJson(join(runtime, "integration.json"), {}).installedAt || now,
  updatedAt: now,
});

const guard = (input) => execFileSync(process.execPath, [join(staged, "scripts", "uri-guard.mjs"), "devin"], { input: JSON.stringify(input) }).toString();
if (!guard({ tool_name: "read", tool_input: { file_path: "viking://user/test" } }).includes('"decision":"block"')) fail("uri-guard smoke test failed.");
if (guard({ tool_name: "exec", tool_input: { command: "ov ls viking://user/test" } })) fail("uri-guard stops ov commands.");
execFileSync(process.execPath, ["--check", join(staged, "servers", "mcp-proxy.mjs")], { stdio: "inherit" });
log(`Runtime ${version} assembled and checked`);

// 4. Back up what is about to change ------------------------------------------------
const backup = join(ovHome, "backups", `devin-${now.replace(/[:.]/g, "-")}`);
mkdirSync(backup, { recursive: true, mode: 0o700 });
const existed = managed.filter((path) => existsSync(path));
for (const path of existed) cpSync(path, join(backup, backupName(path)), { recursive: true });
writeJson(join(backup, "manifest.json"), { createdAt: now, existed: existed.map(backupName) });
log(`Devin configuration backed up to ${backup}`);

// 5. Install the runtime --------------------------------------------------------------
mkdirSync(dirname(runtime), { recursive: true });
const incoming = `${runtime}.tmp`;
const previous = `${runtime}.prev`;
rmSync(incoming, { recursive: true, force: true });
cpSync(staged, incoming, { recursive: true });
rmSync(previous, { recursive: true, force: true });
if (existsSync(runtime)) renameSync(runtime, previous);
renameSync(incoming, runtime);
log(`Runtime installed to ${runtime}`);

// 6. Hooks ----------------------------------------------------------------------------
const command = (script, ...args) => [`node "${toPosix(join(runtime, "scripts", script))}"`, ...args].join(" ");
const hook = (event, timeout) => ({ matcher: "", hooks: [{ type: "command", command: command("hook.mjs", event, "devin"), timeout }] });
const desired = {
  SessionStart: hook("SessionStart", 60),
  UserPromptSubmit: hook("UserPromptSubmit", 30),
  PreToolUse: {
    matcher: "^(read|grep|glob|find_file_by_name|edit|write|exec)$",
    hooks: [{ type: "command", command: command("uri-guard.mjs", "devin"), timeout: 5 }],
  },
  Stop: hook("Stop", 45),
  PreCompact: hook("PreCompact", 45),
  SessionEnd: hook("SessionEnd", 45),
};
// Ours, now or from an earlier version: 0.4.4 ran out of the first two.
const OWNED = ["/openviking-integration-source/", "/devin/openviking/", "/agent-integrations/devin/"];
const isOwned = (entry) => OWNED.some((part) => toPosix(String(entry?.command || "")).includes(part));
config.hooks ??= {};
for (const [event, entry] of Object.entries(desired)) {
  const kept = (config.hooks[event] || [])
    .map((group) => ({ ...group, hooks: (group.hooks || []).filter((item) => !isOwned(item)) }))
    .filter((group) => group.hooks.length > 0);
  config.hooks[event] = [...kept, entry];
}
writeJson(configPath, config);
log(`Hooks merged into ${configPath}`);

// 7. MCP server --------------------------------------------------------------------------
mcp.mcpServers ??= {};
mcp.mcpServers.openviking = {
  command: "node",
  args: [toPosix(join(runtime, "servers", "mcp-proxy.mjs"))],
  env: { OPENVIKING_HOOK_SOURCE: "devin" },
};
writeJson(mcpPath, mcp);
log(`MCP server merged into ${mcpPath}`);

// 8. Global rule and skills -----------------------------------------------------------------
const readText = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n").trim();
const rule = readText(join(assets, "agents-rule.md"));
const agents = existsSync(agentsPath) ? readText(agentsPath) : "";
// The section runs to the next top-level heading.
const section = /^# OpenViking Memory\n[\s\S]*?(?=\n# |(?![\s\S]))/m;
writeFileSync(agentsPath, `${section.test(agents) ? agents.replace(section, () => rule) : [agents, rule].filter(Boolean).join("\n\n")}\n`, "utf8");
for (const name of SKILLS) {
  // Devin also loads skills from these; a second copy would only be listed twice.
  if (name === "ov-experience-memory" && [".claude", ".codex"].some((dir) => existsSync(join(homedir(), dir, "skills", name)))) continue;
  rmSync(join(skillsDir, name), { recursive: true, force: true });
  cpSync(join(runtime, "skills", name), join(skillsDir, name), { recursive: true });
}
log("Rule and skills installed");

// 9. Credentials template (never overwrite existing ones) ---------------------------------------
const ovcliPath = join(ovHome, "ovcli.conf");
if (!existsSync(ovcliPath)) {
  writeFileSync(ovcliPath, `${JSON.stringify({ url: "https://api.vikingdb.cn-beijing.volces.com/openviking", api_key: "" }, null, 2)}\n`, { mode: 0o600 });
  log(`Credentials template created at ${ovcliPath}; fill in api_key yourself.`);
}

console.log(`
Done. Next steps:
  1. Make sure ${ovcliPath} holds your OpenViking API key (do not paste it into chat).
  2. Fully restart Devin and open a NEW session.
  3. Verify: /hooks shows 6 OpenViking hooks; ~/.openviking/logs/devin-hooks.log gets "capture" lines after a turn.
Roll back: node install.mjs --rollback "${backup}"
`);
