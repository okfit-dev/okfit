---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The session-start text, the skills and the agents tell an agent to call `describe_vocabulary` with the type it is about to write, and with `include` for the docs presets or the Markdown rules. The answer is then short enough for Claude Code to pass on.
