# Gemini plugin for Claude Code

Use Gemini from inside Claude Code, to review your changes or take on a task.

| Skill | What it does |
| --- | --- |
| `/gemini:review [--base <ref>] [--model <model>] [focus]` | Reviews uncommitted work, or everything since the branch left `<ref>`. Always read-only. |
| `/gemini:adversarial-review [--base <ref>] [--model <model>] [focus]` | Same scope, but argues against the change: is the approach right, and how does it break? Always read-only. |
| `/gemini:ask [--write] [--resume <session>] [--model <model>] <task>` | Answers, investigates or codes. Read-only unless you pass `--write`. |

```text
/gemini:review
/gemini:review --base main look for race conditions
/gemini:adversarial-review --base main is this cache worth having?
/gemini:ask why does the login test fail intermittently?
/gemini:ask --write add input validation to the signup form
```

Claude runs longer jobs as background tasks, so you can keep working, check on them or stop them as usual.

## Install

You need Node.js 20 or newer, git, and one of these on your `PATH` (macOS, Linux or WSL):

- **[Antigravity CLI](https://antigravity.google/docs/cli/)** (`agy`), used when present. Run `agy` once to sign in.
- **[Gemini CLI](https://github.com/google-gemini/gemini-cli)** (`gemini`), for API keys and enterprise licenses. Google ended it for personal accounts in June 2026. Run `gemini` once in your project to trust the folder.

Set `GEMINI_PLUGIN_CLI` to `agy` or `gemini` to choose one yourself.

```text
/plugin marketplace add williamium3000/gemini-plugin-cc
/plugin install gemini@gemini-plugin-cc
```

## Models

The plugin knows no model names. Without `--model` you get your CLI's default; otherwise the name is passed on
unchanged, so any model your CLI supports works, old or new. List them with `agy models` or `gemini --list-models`.

## What Gemini may do

- **Default:** read files. Edits, shell commands and MCP tools are blocked by deny rules, not just by the prompt.
- **`--write`:** also edit files. Shell and MCP stay blocked, so Claude runs the tests.

Your own deny rules still apply. Some limits to know about:

- Your diff, and any file Gemini reads, is sent to Google.
- Hooks configured for `agy` or `gemini` are run by those CLIs and are not covered by these rules.
- `agy` takes at most about 190 KB per request, `gemini` 1 MB. Larger changes are refused rather than cut off.
- With commands blocked, `agy` cannot search the code. The plugin sends it a list of file names (up to 40 KB) to work from.
- With `--write`, `agy` can also write to the system temp directory.
- If your organization installs system-wide Gemini CLI policies, Gemini CLI ignores this plugin's rules and uses those.

## Development

```bash
node --test
```

The tests use fake CLIs, so they need no account. Everything CLI-specific is in the `adapters` object in
[`scripts/gemini.mjs`](scripts/gemini.mjs).
