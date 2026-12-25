/**
 * The installed integration, end to end in a throwaway home: install.mjs, the
 * hooks as Devin runs them, a synthetic sessions.db and a mock OpenViking.
 *
 *   OV_SOURCE=<OpenViking checkout> node --test
 *
 * Without OV_SOURCE the installer fetches the release it pins.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const URI = ["viking:", "//user/default/x"].join("");
const SID = "test-session";
let template;

const install = (home, ...args) => execFileSync(process.execPath, [join(REPO, "install.mjs"), ...args], {
  env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming") }, encoding: "utf8", stdio: "pipe",
});
const sourceArgs = process.env.OV_SOURCE ? ["--source", process.env.OV_SOURCE] : [];
const devinDir = (home) => (process.platform === "win32" ? join(home, "AppData", "Roaming", "devin") : join(home, ".config", "devin"));
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

before(() => {
  template = mkdtempSync(join(tmpdir(), "ov-devin-template-"));
  install(template, ...sourceArgs);
});
after(() => rmSync(template, { recursive: true, force: true }));

/** Devin's store: `say` appends to the live chain, `compact` and `rebuild` replace it as Devin does. */
function createStore(path, createdAt = Date.now()) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, main_chain_id INTEGER);
    CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL,
      parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT, UNIQUE(session_id, node_id));`);
  db.prepare("INSERT INTO sessions VALUES (?, ?, NULL)").run(SID, Math.floor(createdAt / 1000));
  let node = 0;
  let tip = null;
  const chain = [];
  const add = (message, metadata = null) => {
    node += 1;
    db.prepare("INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES (?, ?, ?, ?, 0, ?)")
      .run(SID, node, tip, JSON.stringify(message), metadata && JSON.stringify(metadata));
    tip = node;
    db.prepare("UPDATE sessions SET main_chain_id = ? WHERE id = ?").run(tip, SID);
  };
  const message = (role, content, at = Date.now(), typed = role === "user" || null) => ({
    message_id: `m-${node + 1}-${role}`, role, content, metadata: { is_user_input: typed, created_at: new Date(at).toISOString() },
  });
  const store = {
    say(role, content, at) { const item = message(role, content, at); chain.push(item); add(item); },
    noise() {
      add(message("system", "<openviking-context>recalled</openviking-context>"));
      add({ ...message("assistant", ""), tool_calls: [{ id: "t1", name: "exec", arguments: {} }] });
      add({ ...message("tool", "tool output"), tool_call_id: "t1" });
      add(message("user", "Now summarize the conversation above", Date.now(), null));
    },
    rebuild() { tip = null; add(message("system", "prefix")); for (const item of chain) add(item); },
    compact() {
      const old = tip;
      add(message("assistant", "<summary>side chain</summary>"), { summarized_from: old });
      tip = null;
      add(message("system", "prefix"));
      add(message("system", "You are continuing. Summary."), { summarized_from: old });
    },
    close: () => db.close(),
  };
  return store;
}

async function world(t, { createdAt, status = () => 200 } = {}) {
  const home = mkdtempSync(join(tmpdir(), "ov-devin-"));
  cpSync(template, home, { recursive: true });
  const db = join(home, "sessions.db");
  const store = createStore(db, createdAt);
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const path = new URL(req.url, "http://x").pathname;
      const code = status(path);
      seen.push({ path, code, body: raw ? JSON.parse(raw) : null });
      const block = `<openviking-context>\nrecalled for test\n</openviking-context>`;
      const result = path.endsWith("/search/search") ? { rendered: block, context: block, items: [] }
        : path.endsWith("/content/read") ? "# profile body" : {};
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(code === 200 ? { status: "ok", result } : { status: "error", error: { message: "down" } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OPENVIKING_")));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, OPENVIKING_URL: `http://127.0.0.1:${server.address().port}`, OPENVIKING_API_KEY: "test",
    OPENVIKING_DEVIN_SESSIONS_DB: db, OPENVIKING_WRITE_PATH_ASYNC: "0", DEVIN_PROJECT_DIR: home,
  });
  t.after(async () => {
    store.close();
    await new Promise((resolve) => server.close(resolve));
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const config = json(join(devinDir(template), "config.json"));
  /** Run the command the installer registered for `event`. */
  const run = (event, payload = {}, extra = {}) => new Promise((resolve, reject) => {
    const command = config.hooks[event].at(-1).hooks[0].command.replaceAll(template.replace(/\\/g, "/"), home.replace(/\\/g, "/"));
    const child = spawn(command, { shell: true, env: { ...env, ...extra }, cwd: home });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", reject);
    child.on("close", (code) => { assert.equal(code, 0); resolve(out.trim() ? JSON.parse(out) : null); });
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: SID, ...payload }));
  });
  const sent = () => seen.filter((r) => r.code === 200 && r.path.startsWith(`/api/v1/sessions/devin-${SID}/messages`))
    .flatMap((r) => r.body.messages || [r.body]).map((m) => `${m.role}:${m.content ?? m.parts.map((p) => p.text).join("")}`);
  const commits = () => seen.filter((r) => r.code === 200 && r.path.endsWith("/commit")).length;
  return { home, store, seen, run, sent, commits };
}

test("a turn is sent once, with only what was typed and said", async (t) => {
  const { store, run, sent, seen } = await world(t);
  store.say("user", "first question about the project");
  store.noise();
  store.say("assistant", "first answer");
  await run("Stop");
  await run("Stop");
  assert.deepEqual(sent(), ["user:first question about the project", "assistant:first answer"]);
  assert.match(seen.find((r) => r.path.endsWith("/batch")).body.messages[0].turn_id, /^m-/);
});

test("turns after a compaction or a rebuilt context are sent, earlier ones are not repeated", async (t) => {
  const { store, run, sent, commits } = await world(t);
  for (const n of [1, 2, 3]) { store.say("user", `question number ${n}`); store.say("assistant", `answer number ${n}`); }
  await run("Stop");
  assert.equal(sent().length, 6);
  await run("PreCompact");
  assert.equal(commits(), 1);
  store.compact();
  await run("Stop");
  assert.equal(sent().length, 6);
  store.say("user", "question after compaction");
  store.say("assistant", "answer after compaction");
  await run("Stop");
  assert.deepEqual(sent().slice(6), ["user:question after compaction", "assistant:answer after compaction"]);
  store.rebuild();
  store.say("user", "question after rebuild");
  await run("Stop");
  assert.deepEqual(sent().slice(8), ["user:question after rebuild"]);
});

test("a turn never captured before a compaction is still reached through the summary", async (t) => {
  const { store, run, sent } = await world(t);
  store.say("user", "question nobody captured");
  store.compact();
  store.say("user", "question after compaction");
  await run("Stop");
  assert.deepEqual(sent(), ["user:question nobody captured", "user:question after compaction"]);
});

test("a session the old adapter captured continues where it stopped", async (t) => {
  const { home, store, run, sent } = await world(t, { createdAt: Date.now() - 9e6 });
  store.say("user", "old question", Date.now() - 8e6);
  store.say("assistant", "old answer", Date.now() - 7e6);
  const file = join(home, ".openviking", "devin-capture", `${SID}.jsonl`);
  mkdirSync(join(home, ".openviking", "devin-capture"), { recursive: true });
  writeFileSync(file, "");
  utimesSync(file, new Date(Date.now() - 6e6), new Date(Date.now() - 6e6));
  store.say("user", "question between the two versions", Date.now() - 5e6);
  await run("Stop");
  assert.deepEqual(sent(), ["user:question between the two versions"]);
  store.say("assistant", "new answer");
  await run("Stop");
  assert.deepEqual(sent().slice(1), ["assistant:new answer"]);
});

test("a session older than the install that was never captured is not backfilled", async (t) => {
  const { store, run, sent } = await world(t, { createdAt: Date.now() - 9e8 });
  store.say("user", "ancient question", Date.now() - 8e8);
  store.say("user", "a new question today");
  await run("Stop");
  assert.deepEqual(sent(), ["user:a new question today"]);
});

test("turns survive a server outage and arrive exactly once", async (t) => {
  let down = true;
  const { store, run, sent } = await world(t, { status: () => (down ? 503 : 200) });
  store.say("user", "question during the outage");
  await run("Stop");
  assert.deepEqual(sent(), []);
  down = false;
  await run("SessionStart", { source: "resume" });
  store.say("assistant", "answer after the outage");
  await run("Stop");
  assert.deepEqual(sent().sort(), ["assistant:answer after the outage", "user:question during the outage"]);
});

test("an unreadable store loses nothing, and the session end still commits", async (t) => {
  const { home, store, run, sent, commits } = await world(t);
  store.say("user", "a question that is captured");
  await run("Stop");
  store.say("assistant", "an answer that comes late");
  await run("SessionEnd", { reason: "other" }, { OPENVIKING_DEVIN_SESSIONS_DB: join(home, "missing.db") });
  assert.equal(commits(), 1);
  await run("Stop");
  assert.deepEqual(sent(), ["user:a question that is captured", "assistant:an answer that comes late"]);
  assert.match(readFileSync(join(home, ".openviking", "logs", "devin-hooks.log"), "utf8"), /store_unreadable/);
});

test("the detached worker captures after the hook has answered", async (t) => {
  const { store, run, sent } = await world(t);
  store.say("user", "a question for the worker");
  await run("Stop", {}, { OPENVIKING_WRITE_PATH_ASYNC: "1" });
  for (let i = 0; i < 100 && sent().length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(sent(), ["user:a question for the worker"]);
});

test("session start and prompts inject context, and a compaction brings the profile back", async (t) => {
  const { store, run } = await world(t);
  const start = await run("SessionStart", { source: "startup" });
  assert.equal(start.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(start.hookSpecificOutput.additionalContext, /profile body/);
  const prompt = await run("UserPromptSubmit", { prompt: "what did we decide about the project", prompt_id: "p1" });
  assert.equal(prompt.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(prompt.hookSpecificOutput.additionalContext, /recalled for test/);
  assert.doesNotMatch(prompt.hookSpecificOutput.additionalContext, /profile body/);
  store.say("user", "what did we decide about the project");
  await run("PreCompact");
  const next = await run("UserPromptSubmit", { prompt: "and what comes next for it", prompt_id: "p2" });
  assert.match(next.hookSpecificOutput.additionalContext, /profile body/);
  assert.doesNotMatch(next.hookSpecificOutput.additionalContext, /session_history/);
});

test("the guard blocks file tools, lets ov commands through and leaves other tools alone", async (t) => {
  const { run } = await world(t);
  const call = (tool_name, tool_input) => run("PreToolUse", { tool_name, tool_input });
  const read = await call("read", { file_path: URI });
  assert.equal(read.decision, "block");
  assert.match(read.reason, /mcp_call_tool\(server_name="openviking", tool_name="read"/);
  assert.equal((await call("write", { file_path: URI, content: "x" })).decision, "block");
  assert.equal(await call("write", { file_path: "/tmp/a.md", content: `see ${URI}` }), null);
  assert.equal(await call("exec", { command: `ov ls ${URI}` }), null);
  assert.equal((await call("exec", { command: `cat ${URI}` })).decision, undefined);
  assert.equal(await call("read", { file_path: "/tmp/a.md" }), null);
});

test("install keeps what is not ours, replaces 0.4.4, repeats cleanly and rolls back", (t) => {
  const home = mkdtempSync(join(tmpdir(), "ov-devin-install-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = devinDir(home);
  const old = (command) => ({ matcher: "", hooks: [{ type: "command", command }] });
  const files = {
    "config.json": JSON.stringify({
      version: 1, theme: "dark",
      hooks: {
        Stop: [old("say done"), old(`node "${home}/.config/devin/openviking/devin-capture.mjs" stop`)],
        SessionStart: [old(`node "${home}/.local/share/openviking-integration-source/examples/x/session-start.mjs"`)],
      },
    }),
    "mcp_config.json": JSON.stringify({ mcpServers: { other: { command: "x", env: { K: "v" } }, openviking: { command: "old" } } }),
    "AGENTS.md": "# Mine\n\nkeep this\n\n# OpenViking Memory\n\nold text\n\n# After\n\nand this\n",
  };
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, { mode: 0o600 });
  mkdirSync(join(home, ".openviking"));
  writeFileSync(join(home, ".openviking", "ovcli.conf"), "secret stays");

  const output = install(home, ...sourceArgs);
  const config = json(join(dir, "config.json"));
  assert.equal(config.theme, "dark");
  assert.deepEqual(config.hooks.Stop.map((group) => group.hooks[0].command.includes("hook.mjs")), [false, true]);
  assert.equal(config.hooks.SessionStart.length, 1);
  assert.equal(Object.keys(config.hooks).length, 6);
  const mcp = json(join(dir, "mcp_config.json"));
  assert.deepEqual(mcp.mcpServers.other, { command: "x", env: { K: "v" } });
  assert.equal(mcp.mcpServers.openviking.env.OPENVIKING_HOOK_SOURCE, "devin");
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.match(agents, /keep this[\s\S]*`search`, `find`[\s\S]*# After\n\nand this/);
  assert.doesNotMatch(agents, /old text/);
  assert.equal(readFileSync(join(home, ".openviking", "ovcli.conf"), "utf8"), "secret stays");
  if (process.platform !== "win32") assert.equal(statSync(join(dir, "mcp_config.json")).mode & 0o777, 0o600);

  const installed = join(home, ".openviking", "agent-integrations", "devin", "integration.json");
  const first = json(installed).installedAt;
  install(home, ...sourceArgs);
  assert.equal(json(installed).installedAt, first);
  assert.deepEqual(json(join(dir, "config.json")), config);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), agents);

  install(home, "--rollback", /--rollback "([^"]+)"/.exec(output)[1]);
  for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(join(dir, name), "utf8"), text);
  assert.equal(existsSync(join(dir, "skills", "openviking-skills")), false);
});

test("a config that does not parse stops the install and is left alone", (t) => {
  const home = mkdtempSync(join(tmpdir(), "ov-devin-broken-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(devinDir(home), { recursive: true });
  writeFileSync(join(devinDir(home), "config.json"), "{ broken");
  assert.throws(() => install(home, ...sourceArgs));
  assert.equal(readFileSync(join(devinDir(home), "config.json"), "utf8"), "{ broken");
  assert.equal(existsSync(join(home, ".openviking")), false);
});
