---
name: ask
description: Hand a question, investigation or coding task to Gemini. Use when the user asks for Gemini, or when you are stuck and an independent second opinion would help.
argument-hint: "[--write] [--resume <session>] [--model <model>] <task>"
allowed-tools: Bash(node:*)
---

Request: $ARGUMENTS

Run this with `run_in_background: true` unless the task is quick:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gemini.mjs" ask [--write] [--resume <session>] [--model <model>] <<'GEMINI_EOF'
<task>
GEMINI_EOF
```

- Gemini sees the repository but not this conversation. Keep the user's wording and add what it needs: relevant file paths (it may be unable to search), errors, what was already tried.
- It is read-only by default. Add `--write` only if the user asked for Gemini to change files.
- It can never run commands. After a `--write` run, check the diff and run the tests yourself.
- To follow up, pass `--resume` with the session id printed at the end of the earlier run.
- Pass `--model` only if the user named a model, exactly as named. `agy models` or `gemini --list-models` shows valid names.
- The task goes in the heredoc, never on the command line.

If the user asked for Gemini, show its answer as it is, then add anything you disagree with separately.
If it fails, report the error; do not present your own answer as Gemini's.
