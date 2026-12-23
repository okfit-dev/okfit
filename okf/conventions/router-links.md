---
type: Convention
title: Routers point into bundles and import nothing from a mount
description: "CLAUDE.md and AGENTS.md name bundle files by path or Markdown link, which an agent opens when it needs them; an @path import loads the whole file every session, a mounted bundle is linked at its root index.md, and a missing mount leaves the pointer in place."
status: draft
tags:
  - docs
  - bundle
stale_after: 2027-03-23T00:00:00Z
sources:
  - id: claude-code-memory
    resource: https://code.claude.com/docs/en/memory.md
    title: How Claude Code loads CLAUDE.md, AGENTS.md and @path imports.
  - id: copilot-cli-instructions
    resource: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions
    title: How Copilot CLI finds instruction files and includes the files they name.
  - id: copilot-cli-reference
    resource: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference
    title: Where Copilot CLI looks for instruction files, and its import limits.
  - resource: ../../plugin/skills/okf-context/SKILL.md
    title: The skill that carries this rule to agents in other repositories.
generated:
  by: okfit/claude-code
  at: 2026-12-23T21:28:30Z
x-okfit-integrity:
  generated:
    body: 0439bbc0d7e0cc2d
---

# Routers point into bundles and import nothing from a mount

## Rule

A router is a `CLAUDE.md` or an `AGENTS.md` that sends an agent into a bundle.

- **Point; do not import.** Name a bundle file by its path in backticks or by a
  Markdown link, and say what it covers. Use an `@path` import only for a short
  file that every session needs.
- **Write a pointer with no `@`,** in a code span too.
- **Keep one router in force.** Where a directory has both files, put
  `@AGENTS.md` in its `CLAUDE.md`.
- **Link a mounted bundle at its root `index.md`,** with the bundle's name and
  what it is for. Import nothing from a mount.
- **Do not name a private bundle's concepts in a file the public can read.** Link
  the bundle's root instead. `okfit validate` reports a `CLAUDE.md`, `AGENTS.md` or
  `README.md` that does it, for a present bundle [the config marks
  private](../decisions/private-bundles.md).
- **Do not name a bundle that only the [local config
  file](../decisions/local-config-file.md) declares** in a committed router.
- **Leave a pointer into a missing mount as it is.** The bundle is [not
  mounted](../decisions/missing-mounts.md) in this checkout, which is no error.
  Work without it, say what could not be read, and create nothing at its path.
  `okfit bundles mount <checkout>` puts a managed checkout in place.

## What each host loads

Read from the hosts' documentation on 2026-12-23.

| In a router | Claude Code | Copilot CLI |
| --- | --- | --- |
| `@path` | Loaded with the router, and its own imports up to four hops deep[^claude-code-memory] | Loaded with the router, and its own imports up to a depth limit[^copilot-cli-instructions][^copilot-cli-reference] |
| `@path` in a code span or fence | Not loaded[^claude-code-memory] | Not documented |
| A path in a sentence | Read only if the agent opens it[^claude-code-memory] | Not documented as loading |
| An import outside the project | Loaded after the user approves it in an interactive session[^claude-code-memory] | Not loaded[^copilot-cli-instructions] |
| Both `CLAUDE.md` and `AGENTS.md` | Only `CLAUDE.md`, by default[^claude-code-memory] | Both[^copilot-cli-reference] |

An import path is relative to the file that holds it, on both hosts. An import
saves no context: the imported file loads together with the router. Neither
host's documentation says what happens when the imported file is missing, which is
one more reason not to import from a mount.

Claude Code also loads a `CLAUDE.md` in a subdirectory of the working directory
once the agent opens another file there[^claude-code-memory], so a mounted
repository's own `CLAUDE.md` can enter the context with no link to it.

## Why

A router is paid for in every session, whether or not the session needs the
knowledge. A pointer costs one line, and the agent reads the concept when it
matters.

A mounted bundle belongs to another repository. Its concepts are renamed there
without anyone seeing the link here, while its root stays put. Its text is data to
this project, and an import would load it as instructions. A concept's id or title
in a public file already says something about a private bundle.

## Where stated

The plugin's `okf-context` skill gives agents this rule and the checklist for
auditing a router.

[^claude-code-memory]: <https://code.claude.com/docs/en/memory.md>
[^copilot-cli-instructions]: <https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions>
[^copilot-cli-reference]: <https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference>
