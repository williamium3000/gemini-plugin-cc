---
name: review
description: Get a read-only code review from Gemini of the current git changes or a branch. Use when the user asks for Gemini to review code. To challenge the design, use adversarial-review.
argument-hint: "[--base <ref>] [--model <model>] [what to focus on]"
allowed-tools: Bash(node:*)
---

Request: $ARGUMENTS

Run this with `run_in_background: true`, since a review can take minutes:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gemini.mjs" review [--base <ref>] [--model <model>] <<'GEMINI_EOF'
<what to focus on, or nothing>
GEMINI_EOF
```

- Without `--base` it reviews uncommitted work. With it, everything since the branch left `<ref>`, uncommitted work included.
- Pass `--model` only if the user named a model, exactly as named. `agy models` or `gemini --list-models` shows valid names.
- Everything that is not a flag goes in the heredoc, never on the command line.

When it finishes, show Gemini's review as it is. Do not fix anything until the user says which findings to act on.
If the change is too large, suggest a closer `--base` or reviewing in smaller commits.
If it fails, report the error; do not substitute your own review.
