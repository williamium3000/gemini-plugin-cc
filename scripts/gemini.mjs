#!/usr/bin/env node
// Runs one Gemini turn through Antigravity CLI (agy) or Gemini CLI (gemini).
//   gemini.mjs review [--base <ref>] [--model <m>]                  < focus
//   gemini.mjs ask [--write] [--resume <id>] [--model <m>]          < task
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const policy = (name) => ["--admin-policy", fileURLToPath(new URL(name, import.meta.url))];

// --settings replaces the user's deny list instead of extending it, so carry it over.
function agyUserDeny() {
  const file = join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, "utf8")).permissions?.deny ?? [];
  } catch (error) {
    throw new Error(`Cannot read your deny rules from ${file}: ${error.message}`);
  }
}

// Everything CLI-specific lives here. Model names are always passed through as is.
// Neither CLI's "plan" mode is read-only when headless; explicit deny rules are.
const adapters = {
  agy: {
    maxBytes: 190_000, // agy silently cuts a message off at 192,000 bytes, its own wrapper included.
    args: ({ model, resume, write }) => [
      "--input-format", "stream-json", "--output-format", "stream-json",
      "--mode", "accept-edits", "--disable-slash-commands",
      "--settings", JSON.stringify({
        toolPermission: "request-review",
        permissions: {
          allow: [],
          deny: [
            ...agyUserDeny(),
            // unsandboxed covers run_workflow, which executes Python.
            "command(*)", "unsandboxed(*)", "mcp(*)", "execute_url(*)", "read_url(*)",
            ...(write ? [] : ["write_file(*)"]),
          ],
        },
      }),
      ...(model ? ["--model", model] : []),
      ...(resume ? ["--conversation", resume] : []),
    ],
    input: (prompt) => JSON.stringify({ event: "user", message: { content: prompt } }) + "\n",
    parse(stdout) {
      const events = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const result = events.findLast((e) => e.event === "result")?.result ?? {};
      const denied = result.denied_actions?.map((d) => d.action).join(", ");
      // agy can report SUCCESS for a turn it cut short, so check why it ended.
      const error = result.error
        || (denied && `agy stopped at an action it could not get approved: ${denied}`)
        || (result.finished_reason && `agy ended early: ${result.finished_reason}`)
        || (result.status !== "SUCCESS" && `agy finished with status ${result.status}`);
      const partial = events.map((e) => e.step_update?.text_delta ?? "").join("");
      return { text: result.response || partial, session: result.conversation_id, error };
    },
  },
  gemini: {
    maxBytes: 1_000_000,
    args: ({ model, resume, write }) => [
      "--output-format", "json",
      "--approval-mode", write ? "auto_edit" : "default",
      ...policy("no-shell.toml"),
      ...(write ? [] : policy("read-only.toml")),
      ...(model ? ["--model", model] : []),
      ...(resume ? ["--resume", resume] : []),
    ],
    input: (prompt) => prompt,
    parse(stdout) {
      const { response, session_id, error } = JSON.parse(stdout);
      return { text: response, session: session_id, error: error?.message };
    },
  },
};

function pickCli() {
  const forced = process.env.GEMINI_PLUGIN_CLI;
  if (forced && !adapters[forced]) throw new Error("GEMINI_PLUGIN_CLI must be agy or gemini.");
  const onPath = (name) => process.env.PATH.split(delimiter).some((dir) => existsSync(join(dir, name)));
  const cli = (forced ? [forced] : Object.keys(adapters)).find(onPath);
  if (!cli) {
    throw new Error(`${forced ?? "Neither agy nor gemini"} was not found on PATH. Install Antigravity CLI `
      + "(https://antigravity.google/docs/cli/), then run `agy` once to sign in.");
  }
  return cli;
}

const git = (cwd, args, input = "") =>
  execFileSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "pipe"] });

function gitTry(...args) {
  try {
    return git(...args).trim();
  } catch {
    return "";
  }
}

// Everything that differs from the base: commits, staged, unstaged and untracked.
function reviewPrompt(root, base, focus) {
  if (!gitTry(root, ["rev-parse", "--git-dir"])) throw new Error("review needs a git repository.");
  const from = base
    ? gitTry(root, ["merge-base", base, "HEAD"])
    : gitTry(root, ["rev-parse", "--verify", "HEAD"]) || git(root, ["hash-object", "-t", "tree", "--stdin"]).trim();
  if (!from) throw new Error(`Cannot find a common ancestor of HEAD and ${base}.`);

  const diff = git(root, ["diff", "--no-color", "--no-ext-diff", from]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  if (!diff && !untracked.length) return null;
  return `Review this code change. Report only real problems it introduces: bugs, security holes, data loss, regressions.
Read the surrounding files to confirm each one before reporting it.

List findings most severe first. For each give the severity (critical, high, medium or low), file:line, what goes wrong and when, and a fix.
If there are none, say so. Do not pad the review with style remarks or praise.
${focus && `\nThe user wants you to focus on:\n${focus}\n`}${untracked.length ? `\nNew untracked files, not in the diff. Read them too:\n${untracked.join("\n")}\n` : ""}
<diff>
${diff}</diff>`;
}

function run(cli, options, prompt, cwd) {
  const { args, input, parse } = adapters[cli];
  return new Promise((resolve, reject) => {
    // Own process group, so that cancelling also stops whatever the CLI started.
    const child = spawn(cli, args(options), {
      cwd, detached: true, env: { ...process.env, GEMINI_PLUGIN_ACTIVE: "1" },
    });
    const kill = (signal) => { try { process.kill(-child.pid, signal); } catch {} };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, () => {
        kill("SIGTERM");
        setTimeout(kill, 2000, "SIGKILL").unref();
      });
    }
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.stdin.on("error", () => {}); // The CLI may exit before reading; its exit code tells why.
    child.stdin.end(input(prompt));
    child.on("close", (code) => {
      let result;
      try {
        result = parse(stdout);
      } catch {
        result = { text: stdout, error: code === 0 && `${cli} returned unreadable output` };
      }
      if (code !== 0) result.error ||= `${cli} exited with code ${code}`;
      if (!result.text?.trim()) result.error ||= `${cli} returned an empty response`;
      if (result.error && stderr.trim()) result.error += `\n${stderr.trim().slice(-2000)}`;
      resolve(result);
    });
  });
}

async function main() {
  if (process.env.GEMINI_PLUGIN_ACTIVE) throw new Error("Already running inside Gemini; do the work directly.");
  const { values: options, positionals: [command, ...extra] } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string" },
      model: { type: "string" },
      resume: { type: "string" },
      write: { type: "boolean" },
    },
  });
  if (!["review", "ask"].includes(command) || extra.length) throw new Error("Usage: gemini.mjs review|ask [options] < text");
  if (command === "review" && (options.write || options.resume)) throw new Error("review takes only --base and --model.");
  if (command === "ask" && options.base) throw new Error("--base is only for review.");

  const request = process.stdin.isTTY ? "" : (await text(process.stdin)).trim();
  const root = gitTry(process.cwd(), ["rev-parse", "--show-toplevel"]) || process.cwd();
  let prompt;
  if (command === "review") {
    prompt = reviewPrompt(root, options.base, request);
    if (!prompt) return console.log("Nothing to review.");
  } else {
    if (!request) throw new Error("ask needs a task on stdin.");
    prompt = request;
  }
  const rules = `You cannot run commands${options.write ? "" : " or change files"}. Stay inside the workspace, ${root}.`;

  prompt = `${rules}\n\n${prompt}`;
  const cli = pickCli();
  const size = Buffer.byteLength(prompt);
  if (size > adapters[cli].maxBytes) {
    throw new Error(`The ${command === "review" ? "change" : "task"} is too large for ${cli}: `
      + `${size} bytes, limit ${adapters[cli].maxBytes}. Nothing was sent.`);
  }

  const { text: answer, session, error } = await run(cli, options, prompt, root);
  if (answer?.trim()) console.log(answer.trim());
  if (session) console.log(`\n[Gemini session: ${session}]`);
  if (error) {
    throw new Error(error + (options.write ? "\nSome files may already have been changed." : ""));
  }
}

main().catch((error) => {
  console.error(`gemini: ${error.message}`);
  process.exitCode = 1;
});
