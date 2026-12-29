import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/gemini.mjs", import.meta.url));

// A repo plus fake agy and gemini executables that record how they were called.
function setup({ clis = ["agy", "gemini"], stdout, exit = 0, hang = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gemini-plugin-")));
  const [bin, repo, home] = ["bin", "repo", "home"].map((name) => join(dir, name));
  for (const path of [bin, repo, home]) mkdirSync(path);
  for (const cli of clis) {
    const reply = stdout ?? (cli === "agy"
      ? JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "ANSWER", conversation_id: "s1" } })
      : JSON.stringify({ response: "ANSWER", session_id: "s1" }));
    writeFileSync(join(bin, cli), `#!${process.execPath}
      require("stream/consumers").text(process.stdin).then((input) => {
        require("fs").writeFileSync(${JSON.stringify(join(dir, "call.json"))},
          JSON.stringify({ cli: "${cli}", pid: process.pid, args: process.argv.slice(2), input, cwd: process.cwd() }));
        ${hang ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);" : `console.log(${JSON.stringify(reply)}); process.exitCode = ${exit};`}
      });`);
    chmodSync(join(bin, cli), 0o755);
  }
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  git("init", "-q", "-b", "main");
  const gitDir = join(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), "..");
  const env = { HOME: home, PATH: [bin, gitDir].join(delimiter) };
  const call = () => JSON.parse(readFileSync(join(dir, "call.json"), "utf8"));
  return {
    dir, repo, home, env, git, call,
    called: () => existsSync(join(dir, "call.json")),
    write: (name, text) => writeFileSync(join(repo, name), text),
    commit: () => { git("add", "-A"); git("commit", "-qm", "c"); },
    run: (args, input = "", extra = {}) =>
      spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, env: { ...env, ...extra }, input, encoding: "utf8" }),
  };
}

const flag = (args, name) => args[args.indexOf(name) + 1];
const deny = ({ args }) => JSON.parse(flag(args, "--settings")).permissions.deny;
const policies = ({ args }) => args.filter((arg) => arg.endsWith(".toml")).map((arg) => arg.split("/").at(-1));

test("agy: prefers it, sends the task on stdin and denies writes and commands", () => {
  const t = setup();
  const result = t.run(["ask"], "/model $(touch x) `y`");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ANSWER\n\n\[Gemini session: s1\]/);
  const call = t.call();
  assert.equal(call.cli, "agy");
  assert.equal(call.cwd, t.repo);
  assert.ok(JSON.parse(call.input).message.content.endsWith("/model $(touch x) `y`"));
  for (const rule of ["write_file(*)", "command(*)", "unsandboxed(*)", "mcp(*)"]) assert.ok(deny(call).includes(rule), rule);
  assert.ok(!call.args.includes("--model"));
});

test("agy: --write only lifts the write rule; model and session pass through untouched", () => {
  const t = setup();
  t.run(["ask", "--write", "--model", "gemini-99-future", "--resume", "abc"], "task");
  const call = t.call();
  assert.ok(!deny(call).includes("write_file(*)"));
  assert.ok(deny(call).includes("command(*)") && deny(call).includes("unsandboxed(*)"));
  assert.equal(flag(call.args, "--model"), "gemini-99-future");
  assert.equal(flag(call.args, "--conversation"), "abc");
});

test("agy: keeps the user's own deny rules, and refuses to run if they are unreadable", () => {
  const t = setup();
  const config = join(t.home, ".gemini", "antigravity-cli");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "settings.json"), '{"permissions":{"deny":["read_file(/secret)"]}}');
  t.run(["ask"], "task");
  assert.ok(deny(t.call()).includes("read_file(/secret)"));

  const broken = setup();
  mkdirSync(join(broken.home, ".gemini", "antigravity-cli"), { recursive: true });
  writeFileSync(join(broken.home, ".gemini", "antigravity-cli", "settings.json"), "{oops");
  assert.equal(broken.run(["ask"], "task").status, 1);
  assert.ok(!broken.called());
});

test("gemini: is the fallback and gets matching policies", () => {
  const t = setup({ clis: ["gemini"] });
  assert.match(t.run(["ask", "--model", "gemini-2.5-pro"], "task").stdout, /ANSWER[^]*s1/);
  assert.equal(flag(t.call().args, "--approval-mode"), "default");
  assert.equal(flag(t.call().args, "--model"), "gemini-2.5-pro");
  assert.deepEqual(policies(t.call()), ["no-shell.toml", "read-only.toml"]);
  t.run(["ask", "--write", "--resume", "abc"], "task");
  assert.equal(flag(t.call().args, "--approval-mode"), "auto_edit");
  assert.equal(flag(t.call().args, "--resume"), "abc");
  assert.deepEqual(policies(t.call()), ["no-shell.toml"]);
});

test("GEMINI_PLUGIN_CLI overrides the choice, and a missing CLI is explained", () => {
  const t = setup();
  t.run(["ask"], "task", { GEMINI_PLUGIN_CLI: "gemini" });
  assert.equal(t.call().cli, "gemini");
  assert.match(setup({ clis: [] }).run(["ask"], "task").stderr, /Install Antigravity CLI/);
});

const agyResult = (result) => JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "", ...result } });
for (const [name, options, expected] of [
  ["empty response", { stdout: agyResult({}) }, /empty response/],
  ["denied action", { stdout: agyResult({ response: "half", denied_actions: [{ action: "read_file" }] }) }, /approved: read_file/],
  ["early finish", { stdout: agyResult({ response: "half", finished_reason: "print_timeout" }) }, /print_timeout/],
  ["error status", { stdout: agyResult({ status: "ERROR", error: "unknown model" }), exit: 1 }, /unknown model/],
  ["non-zero exit", { stdout: agyResult({ response: "half" }), exit: 3 }, /code 3/],
  ["garbage output", { stdout: "boom" }, /unreadable output/],
  ["no result event", { stdout: '{"event":"step_update","step_update":{"text_delta":"half"}}' }, /did not finish/],
]) {
  test(`agy failure is reported: ${name}`, () => {
    const result = setup({ clis: ["agy"], ...options }).run(["ask"], "task");
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    if (options.stdout.includes("half")) assert.match(result.stdout, /half/);
  });
}

test("review covers staged, unstaged and untracked changes from a subdirectory", () => {
  const t = setup();
  t.write("a.txt", "one\n"); t.write("b.txt", "one\n"); t.commit();
  t.write("a.txt", "staged\n"); t.git("add", "a.txt");
  t.write("b.txt", "unstaged\n"); t.write("new file.txt", "x");
  mkdirSync(join(t.repo, "sub"));
  spawnSync(process.execPath, [SCRIPT, "review"], { cwd: join(t.repo, "sub"), env: t.env, input: "races" });
  const prompt = JSON.parse(t.call().input).message.content;
  for (const text of ["+staged", "+unstaged", "new file.txt", "focus on:\nraces"]) assert.ok(prompt.includes(text), text);
  assert.ok(deny(t.call()).includes("write_file(*)"));
});

test("review works with only untracked files, without commits, and with nothing to do", () => {
  const t = setup();
  assert.match(t.run(["review"]).stdout, /Nothing to review/);
  assert.ok(!t.called());
  t.write("new.txt", "x");
  assert.equal(t.run(["review"]).status, 0);
  assert.match(t.call().input, /new\.txt/);
  t.git("add", "-A");
  t.run(["review"]);
  assert.match(t.call().input, /\+x/);
});

test("review --base covers the branch but not later work on the base", () => {
  const t = setup();
  t.write("a.txt", "one\n"); t.commit();
  t.git("checkout", "-qb", "feature"); t.write("f.txt", "feature-work\n"); t.commit();
  t.git("checkout", "-q", "main"); t.write("m.txt", "main-work\n"); t.commit();
  t.git("checkout", "-q", "feature");
  t.run(["review", "--base", "main"]);
  assert.match(t.call().input, /feature-work/);
  assert.doesNotMatch(t.call().input, /main-work/);
  assert.match(t.run(["review", "--base", "nope"]).stderr, /common ancestor/);
});

test("review --adversarial changes the instructions and nothing else", () => {
  const t = setup();
  t.write("a.js", "old\n");
  t.commit();
  t.write("a.js", "new\n");
  const sent = (...args) => {
    assert.equal(t.run(["review", ...args], "the cache").status, 0);
    assert.ok(deny(t.call()).includes("write_file(*)"));
    return JSON.parse(t.call().input).message.content;
  };
  const [plain, adversarial] = [sent(), sent("--adversarial")];
  assert.match(plain, /Review this code change/);
  assert.match(adversarial, /Challenge this code change/);
  assert.doesNotMatch(adversarial, /Review this code change/);
  const shared = (prompt) => prompt.slice(prompt.indexOf("The user wants you to focus on:\nthe cache"));
  assert.match(shared(plain), /\+new/);
  assert.equal(shared(plain), shared(adversarial));
  assert.equal(t.run(["ask", "--adversarial"], "task").status, 1);
});

test("outside git the file list comes from the folder, without hidden files or node_modules", () => {
  const t = setup();
  const cwd = join(t.dir, "plain");
  for (const dir of ["src", ".cache", "node_modules"]) {
    mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, dir, "x.js"), "");
  }
  writeFileSync(join(cwd, "top.js"), "");
  const result = spawnSync(process.execPath, [SCRIPT, "ask"], { cwd, env: t.env, input: "task", encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(t.call().input).message.content, /workspace:\ntop\.js\nsrc\/x\.js\n\ntask$/);
});

test("non-ASCII file names reach Gemini readable", () => {
  const t = setup();
  t.write("支付.js", "old\n");
  t.commit();
  t.write("支付.js", "new\n");
  t.run(["ask"], "task");
  assert.match(JSON.parse(t.call().input).message.content, /^支付\.js$/m);
  t.run(["review"]);
  assert.match(JSON.parse(t.call().input).message.content, /^\+\+\+ b\/支付\.js$/m);
});

test("anything over the CLI's limit is refused instead of silently truncated", () => {
  const t = setup();
  assert.match(t.run(["ask"], "x".repeat(191_000)).stderr, /too large for agy/);
  t.write("big.txt", "x".repeat(191_000)); t.git("add", "-A");
  assert.match(t.run(["review"]).stderr, /too large for agy/);
  assert.ok(!t.called());
  assert.equal(t.run(["review"], "", { GEMINI_PLUGIN_CLI: "gemini" }).status, 0);
});

test("agy gets a bounded file list, which never pushes a request over the limit", () => {
  const t = setup();
  for (let i = 0; i < 1000; i++) t.write(`${"n".repeat(60)}${i}.js`, "");
  const sent = () => JSON.parse(t.call().input).message.content;
  t.run(["ask"], "task");
  assert.match(sent(), /n0\.js\n[^]*\(\d+ more not shown\)/);
  assert.ok(sent().length < 41_000);
  assert.equal(t.run(["ask"], "x".repeat(189_000)).status, 0);
  assert.ok(sent().length <= 190_000);
  t.run(["ask", "--resume", "s1"], "task");
  assert.doesNotMatch(sent(), /Files in the workspace/);
  t.run(["ask"], "task", { GEMINI_PLUGIN_CLI: "gemini" });
  assert.doesNotMatch(t.call().input, /Files in the workspace/);
});

test("bad usage and nested runs never reach a CLI", () => {
  const t = setup();
  for (const args of [[], ["nope"], ["ask", "stray"], ["review", "--write"], ["ask", "--base", "x"], ["ask", "--bogus"]]) {
    assert.equal(t.run(args, "task").status, 1, args.join(" "));
  }
  assert.equal(t.run(["ask"], "").status, 1);
  assert.equal(t.run(["ask"], "task", { GEMINI_PLUGIN_ACTIVE: "1" }).status, 1);
  assert.ok(!t.called());
});

test("cancelling stops a CLI that ignores SIGTERM", async () => {
  const t = setup({ hang: true });
  const child = spawn(process.execPath, [SCRIPT, "ask"], { cwd: t.repo, env: t.env });
  child.stdin.end("task");
  let pid;
  while (!pid) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    try { pid = t.call().pid; } catch {}
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  child.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 100));
  child.kill("SIGTERM"); // Claude Code can signal more than once.
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 1);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
