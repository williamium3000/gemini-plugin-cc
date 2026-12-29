---
name: adversarial-review
description: Have Gemini argue against the current git changes or a branch, questioning the approach and design as well as the code. Read-only. Use when the user asks for Gemini to challenge, attack or stress-test a change.
argument-hint: "[--base <ref>] [--model <model>] [what to focus on]"
allowed-tools: Bash(node:*)
---

Request: $ARGUMENTS

Run this with `run_in_background: true`, since a review can take minutes:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gemini.mjs" review --adversarial [--base <ref>] [--model <model>] <<'GEMINI_EOF'
<what to focus on, or nothing>
GEMINI_EOF
```

- Without `--base` it reviews uncommitted work. With it, everything since the branch left `<ref>`, uncommitted work included.
- Pass `--model` only if the user named a model, exactly as named. `agy models` or `gemini --list-models` shows valid names.
- Everything that is not a flag goes in the heredoc, never on the command line.

When it finishes, show Gemini's review as it is. Then say briefly which objections you think hold and which do not, and why.
Do not change anything until the user decides.
If the change is too large, suggest a closer `--base` or reviewing in smaller commits.
If it fails, report the error; do not substitute your own review.
