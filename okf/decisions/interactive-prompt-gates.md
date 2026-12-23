---
type: Decision
title: Interactive prompts are gated by audience and terminal, and the audience refuses nothing but a profile-code grant
description: okfit prompts only when the audience is human and stdin and stdout are terminals; --audience, --human, --agent, --ci and OKFIT_AUDIENCE shape output and prompting and never make a command fail, except that okfit trust refuses an agent audience.
tags:
  - architecture
  - dx
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-21T02:57:02Z
verified:
  - by: human:spencer
    at: 2026-10-01T23:24:55Z
  - by: human:spencer
    at: 2026-10-11T14:21:44Z
  - by: human:spencer
    at: 2026-10-11T22:01:13Z
  - by: human:spencer
    at: 2026-11-02T19:15:49Z
  - by: human:spencer
    at: 2026-11-23T22:13:15Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
x-okfit-integrity:
  generated:
    body: 0485f3ad6d97deac
  verified:
    by: human:spencer
    at: 2026-12-22T19:28:53Z
    content: 05395d5989a587a5
---

# Interactive prompts are gated by audience and terminal, and the audience refuses nothing but a profile-code grant

## Context

Bare `okfit verify` and `okfit init` gained interactive screens (a concept
picker and a setup wizard). okfit is also run by agents, hooks and CI, where
a prompt that waits for a keypress hangs the run. `@effected/cli-kit` 0.11.0
ships an audience model (human, agent, ci), a theme, and a terminal gate.

## Decision

- Prompt only when the run is interactive: audience human, a terminal on
  stdin and stdout, and not `--format json`. The audience comes from the
  global flags `--audience <human|agent|ci>`, `--human`, `--agent`, `--ci`,
  then `OKFIT_AUDIENCE`, then detection; more than one flag is exit `64`.
- The audience never refuses a command, with one exception: `okfit trust` refuses an
  agent audience when it would record a grant (exit `64`; `--list`, `--dry-run` and
  `okfit untrust` still run), because only the user grants profile code
  ([profile-code grants](profile-code-grants.md)). Everywhere else the audience
  changes presentation and whether prompting is allowed; every command still runs
  under every audience.
- A command that needs an answer it cannot prompt for takes its defaults
  (`init`) or fails with a usage error naming the way out (`verify` with no
  selection: exit `64`, "run in a terminal to pick interactively").
- Cancelling a prompt (Esc, `q`, Ctrl-C, answering no) exits `130` and writes
  nothing; the picked work is written only after the last screen, in one
  all-or-nothing write.
- Exception: a read-only browser (`okfit query browse`) has nothing to
  cancel, so Esc and `q` exit `0`; Ctrl-C still exits `130`. It is
  gated like every prompt: non-interactive is exit `64`.
- `ink` and `react` load lazily so a non-interactive run never imports them.

## Alternatives rejected

- Prompt whenever stdin is a TTY: an agent audience on a terminal would hang.
- Let an agent or CI audience refuse human-only commands in general: detection cannot
  tell a human's `! okfit …` run inside Claude Code from an agent's (both
  detect as `agent`), so refusal would lock the human out unless they say who
  they are. Human-only stays enforced by the plugin's permission deny and agent
  rules; `--human` or `OKFIT_AUDIENCE=human` restores prompting on a real
  terminal. The one command that refuses an agent audience, `okfit trust`, is a
  second layer behind the plugin's guard, and the same override lifts it.

## Consequences

Scripts and hooks keep working unchanged. The contract is in
[CLI commands](../interfaces/cli-commands.md) and the wiring in
[CLI](../modules/cli.md); the kit adoption is in [okfit's front ends build
on @effected/{engine,cli,mcp}](effected-kit-adoption.md).
