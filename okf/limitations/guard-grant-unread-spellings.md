---
type: Limitation
title: The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds
description: The PreToolUse grant check denies okfit trust and an OKFIT_TRUSTED_ROOTS assignment it can read in a Bash command; a script in a file, an alias, a variable that holds the command, set -a, read or printf -v into the variable, and a Write or Edit that persists the variable are not read, and the check fails open on an error of its own.
x-okfit-bounds: ../interfaces/plugin-hooks-contract.md
tags:
  - dx
  - security
sources:
  - resource: ../../plugin/src/guard/trust.ts
    title: trustFinding, the one function that reads a command for the two things an agent may not do.
  - resource: ../../plugin/src/guard/main.ts
    title: decide runs the grant check before it asks the CLI anything, and fails open on an error of its own.
generated:
  by: okfit/claude-code
  at: 2026-12-21T01:41:16Z
status: draft
x-okfit-integrity:
  generated:
    body: 41935bb416657a71
---

# The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds

## Condition

An agent that wants a repository's profile code to run, and has a shell, gets the grant made without the user. It does not
write `okfit trust` as a command the parser reads. It puts the command in a script file and runs the file, defines an alias or a
function in an rc file, runs a variable's value (`c=...; "$c"` built from pieces), uses `set -a` with a sourced file so the
variable `OKFIT_TRUSTED_ROOTS` is exported without an assignment on the command line, fills it with `read` or `printf -v`, or
uses `Write` or `Edit` to put it in an rc file, a `.env` or a devcontainer file the user's shell or runner later reads. It
may also use a host tool the guard maps no reader for (PowerShell, input sent to a running shell).

## Symptom

The call is allowed and the grant is made, or the variable is set for later runs. The guard also fails open: an error of its
own, an unreadable tool input or a missing Node allows the call with one `okfit:` line on stderr. The other way costs a false
deny: `okfit trust --help` is denied, and so is a command a parser cannot finish when it names `okfit` and `trust` as plain
words in an interpreter's script.

## Why it is acceptable, and what would fix it

The guard is advice for agents that run the plugin, not a control, as for [the access
guard](../decisions/access-guard-hook.md). The real gate is the question `okfit trust` asks on a terminal, with a human
audience, and `--yes` is a deliberate bypass; a person who types the command knows what they allow ([the
grant](../decisions/profile-code-grants.md)). The CLI cannot tell a person from an agent that holds a pseudo-terminal, so no
check there closes it. A host that reports the tool call's resolved command, or lets a hook veto a file write by what it
contains, would close more of it. Other cases the access guard does not read are in [PowerShell and a running
shell](guard-unread-host-tools.md) and [an expansion](guard-unread-expansions.md).
