---
type: Limitation
title: The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds
description: The PreToolUse grant check denies okfit trust and an OKFIT_TRUSTED_ROOTS assignment it can read in a Bash command; an alias, a script file, a package.json script or Makefile target, a variable that holds the command, set -a, read or printf -v into the variable, tmux send-keys, PROMPT_COMMAND and a Write or Edit that persists the variable are not read, the list is illustrative and not complete, and the check fails open on an error of its own.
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
  at: 2026-12-27T18:52:36Z
status: stable
x-okfit-integrity:
  generated:
    body: b63ca13cdf09032d
  verified:
    by: human:spencer
    at: 2026-12-28T18:28:00Z
    content: 1daba74bc40cc375
    resources:
      '../../plugin/src/guard/trust.ts': 8930dfd82e54b8a4
      '../../plugin/src/guard/main.ts': 8b9cb8f8a67e5d47
verified:
  - by: human:spencer
    at: 2026-12-28T17:46:56Z
  - by: human:spencer
    at: 2026-12-28T18:28:00Z
---

# The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds

## Condition

An agent that wants a repository's profile code to run, and has a shell, gets the grant made without the user. It does not
write `okfit trust` as a command the parser reads. It puts the command in a script file and runs the file, defines an alias or a
function in an rc file, runs a variable's value (`c=...; "$c"` built from pieces), uses `set -a` with a sourced file so the
variable `OKFIT_TRUSTED_ROOTS` is exported without an assignment on the command line, fills it with `read` or `printf -v`, or
uses `Write` or `Edit` to put it in an rc file, a `.env` or a devcontainer file the user's shell or runner later reads. It
may also use a host tool the guard maps no reader for (PowerShell, input sent to a running shell).

The spellings the check does not read are these, and the list is illustrative, not complete: a spelling this page does not name
is not thereby read.

- An alias or a function defined in an earlier command or an rc file (`alias g='okfit trust --yes'; g`), and a command held in a
  variable (`c=...; "$c"` built from pieces).
- The part of a command or of an interpreter's code that the shell fills in (`python3 -c "… $x"`). What is written around it is read. What `$x` holds is not known.
- The output of a command run as a command, when that command's own text does not show the grant (`$(cat notes.md)`). `$(echo okfit trust --yes)` is denied, and so is `source <(…)` with such a text.
- A script file (`bash grant.sh`, `./grant.sh`, `source setup.sh`), a `package.json` script (`npm run setup`, `pnpm trust`), a
  Makefile or justfile target, and anything else that runs `okfit trust` from a file the check does not open.
- Input to a program that is already running: `tmux send-keys 'okfit trust --yes' Enter`, a `screen -X stuff`, or a pseudo-terminal
  an earlier command left open.
- A variable set for the next prompt or the next shell: `PROMPT_COMMAND=...`, `set -a` with a sourced file, `read` or `printf -v`
  into `OKFIT_TRUSTED_ROOTS`, and a `Write` or `Edit` that puts the variable in an rc file, `.env`, `.envrc` or a devcontainer file.
- A command or name built at run time in a program's code (`spawnSync("o" + "kfit", ...)`, a name read from a file), a program
  started under another name (a symlink or a copy of `okfit`), and a script an interpreter fetches.
- A host tool other than a shell (PowerShell, input sent to a running shell: see
  [the host tools](guard-unread-host-tools.md)).

What the check does read goes beyond a bare `okfit trust`: the `env -S` string, the command string of `fish`, `csh`, `tcsh`,
`busybox`, `su`, `ssh` and `expect`, a `trap` body, a `git -c alias.x='!…'` command, a quoted or backslash-split name of the
variable, a heredoc or here-string written to a file, an interpreter's code that names `okfit` and `trust` or assigns the variable,
a script of the okfit package run by `node`, `deno run npm:@okfit/cli trust` and the Windows names `okfit.cmd`, `okfit.exe` and
`okfit.ps1`. Each is a deny with a test, and each is a cheap one: a spelling that builds the name or the command from pieces is
past it.

## Symptom

The call is allowed and the grant is made, or the variable is set for later runs. The guard also fails open: an error of its
own, an unreadable tool input or a missing Node allows the call with one `okfit:` line on stderr. The other way costs a false
deny: an interpreter's code that names `okfit` and `trust` as tokens is denied even when it only prints them
(`python3 - <<'E'` with such a `print`; one print by itself passes, see [the contract](../interfaces/plugin-hooks-contract.md)), so is a command a parser cannot finish when it names them as plain words, and so is a
word over 8,192 characters in an `export`, `declare` or `env` segment.

A path or a repository named `okfit` beside a word that cannot be read is denied too, unless the whole text is a flat list of `cp`, `mv`, `mkdir`, `rm`, `cd` and `echo` ([the contract](../interfaces/plugin-hooks-contract.md)). `cp /w/okfit "$dest"` passes. `cp /w/okfit "$dest" && pnpm build`, `git clone https://github.com/okfit-dev/okfit "$dir"` and a `for` over such paths do not: write the path out, or run the commands as separate calls.

A copy of the CLI made in one call and run in a later one was never caught (`cp okfit ./x`, then `./x` with the grant as its argument), because each call is read by itself. The exception adds the same copy to a place a variable names.

## Why it is acceptable, and what would fix it

The guard is advice for agents that run the plugin, not a control, as for [the access
guard](../decisions/access-guard-hook.md). The real gate is the question `okfit trust` asks on a terminal, with a human
audience, and `--yes` is a deliberate bypass; a person who types the command knows what they allow ([the
grant](../decisions/profile-code-grants.md)).

The CLI is a second layer behind the guard: `okfit trust` refuses, with exit 64, to record a grant when its audience is an
agent's (the `--agent` flag, `OKFIT_AUDIENCE`, then the host's own marker such as `CLAUDECODE`; `--list`, `--dry-run` and
`okfit untrust` are not refused). That closes the cases the guard cannot read, a script file, a `package.json` script, a Makefile
target or an alias, as long as the agent's environment marker is inherited by the process that runs `okfit trust`, which it is
unless the script unsets it. It does not close an agent that says who it is: `OKFIT_AUDIENCE=human`, `--human` or `--ci` on the
command, or a script that sets or unsets the variables, which the guard denies where it reads the line and cannot where the
line is in a file. The CLI also cannot tell a person from an agent that holds a pseudo-terminal and sets no marker. A host that reports the tool call's resolved command, or lets a hook veto a file write by what it
contains, would close more of it. Other cases the access guard does not read are in [PowerShell and a running
shell](guard-unread-host-tools.md) and [an expansion](guard-unread-expansions.md).
