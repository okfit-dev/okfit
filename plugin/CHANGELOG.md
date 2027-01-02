# @okfit/ai-plugins

## 0.26.0

### Features

- Without the MCP tools, an agent now reads the one concept type it is about to write with `okfit context --type <Type>`. The session-start text, the `okf-authoring` skill and the `okf-docs` agent sent it to the whole `okfit context --format json` before, which is about 73,000 characters for a software project; one type is about 1,000.
- In a project that only mounts bundles, the session-start text tells an agent to list a bundle's types with `okfit context --bundle <name>` first.
- The plugin expects `@okfit/cli` 0.33.0 or newer, the first release with `--type`. With an older one, the session-start text says to update it. [#866][#866]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#866]: https://github.com/okfit-dev/okfit/pull/866

## 0.25.2

### Bug Fixes

- The session-start text and the `okf-authoring` skill tell an agent to run `okfit sync` after it edits a concept, and never to edit an `index.md` or `log.md` by hand. In trial runs, agents added their new page to these generated files themselves, in the wrong place or the wrong format. [#862][#862]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#862]: https://github.com/okfit-dev/okfit/pull/862

## 0.25.1

### Bug Fixes

- The session-start text, the skills and the agents tell an agent to call `describe_vocabulary` with the type it is about to write, and with `include` for the docs presets or the Markdown rules. The answer is then short enough for Claude Code to pass on. [#860][#860]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#860]: https://github.com/okfit-dev/okfit/pull/860

## 0.25.0

### Features

- The `okf-context` skill explains how to tell agents what goes where: it looks at the bundles a project really has, asks what the files do not show, and writes a few lines in `CLAUDE.md` or `AGENTS.md`. It has sample texts for five common shapes of a bundle set.
- The `okf-authoring` skill follows what `CLAUDE.md` or `AGENTS.md` says about where a page goes, and asks the user when no bundle fits in a project that has none of its own.

### Bug Fixes

- The session start lists the mounted bundles of a project that also has a bundle of its own, with the description of each. It named their checkout only.
- When no bundle is there because its checkout is not mounted, the session start says so. It said that none was declared. [#848][#848]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#848]: https://github.com/okfit-dev/okfit/pull/848

## 0.24.0

### Features

- The session start names the writing style that a bundle selects, and says how to look a rule or a word up.
- The `okf-authoring` skill tells an agent to look a word up before it chooses one, and to keep the accurate word when a rule does not fit.
- The `okf-docs` agent can call the MCP tool `find_style_rules`.
- The `okf-config` skill covers styles that come from plugins and the codes `style_paragraph_length` and `plugin_style_invalid`. It no longer describes `[styles]`, which okfit does not read any more. [#844][#844]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.23.1

### Bug Fixes

- A session in a project with an okfit CLI older than 0.29.0 is told to update it. The skills describe plugins and `okfit plugins install`, which older versions do not have. [#838][#838]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#838]: https://github.com/okfit-dev/okfit/pull/838

## 0.23.0

### Breaking Changes

#### The guard no longer holds back permission for profile code

- okfit has no command that grants a repository's code any more, so the hook that kept an agent from running it is gone, and so is the line about held code at the start of a session. okfit now runs the plugins a config declares.

- **Migration:** declare what was in `[bundle.profile]` as `[plugins.<name>]` in `okfit.toml`, and rename `[lint.software-project]` to `[lint.okfit]`. Review a change to `[plugins]` as you would review a new dependency. The guards for read-only bundles, secrets and `okfit verify` are as they were.

### Documentation

- The `okf-config` skill describes `[plugins.<name>]`, `load_plugins`, `okfit plugins install` and what to write for each old form. [#835][#835]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.22.1

### Features

- The skills tell an agent what to do about `resource-changed`: read the file against the concept, correct the concept if it is wrong, and leave the verification to a human.
- The config skill lists `resource_changed` and `checkout_unsettled`. [#828][#828]

### Bug Fixes

- The guard that keeps agents from granting profile code reads two more spellings: a grant that a substitution prints and the shell then runs, and one in a code or command string with a variable in it. `source <(…)`, `ssh`, `su`, `fish` and `trap` are covered too. [#830][#830]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#828]: https://github.com/okfit-dev/okfit/pull/828

[#830]: https://github.com/okfit-dev/okfit/pull/830

## 0.22.0

### Features

- The write guard refuses edits to the bundle of a mounted code repository, says to make the change in that repository, and notices when that repository's config changes. [#818][#818]

### Bug Fixes

- The guard on granting profile code no longer refuses an interpreter that only prints the command as text. Its refusals say how to write such text instead.
- The authoring skill tells an agent to read the project's Markdown rules before it writes. [#827][#827]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#818]: https://github.com/okfit-dev/okfit/pull/818

[#827]: https://github.com/okfit-dev/okfit/pull/827

## 0.21.1

### Bug Fixes

- The plugin asks for `@okfit/cli` 0.26.0 or newer. The `okf-finalize` skill runs `okfit lint --fix`, which 0.25.0 does not have, and a session on 0.25.0 was not told to update [#815][#815]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#815]: https://github.com/okfit-dev/okfit/pull/815

## 0.21.0

### Features

- The access guard denies a write into a bundle whose own `okfit.toml` says `[bundle] access = "read"`, inside a read-write checkout too, and names that file as the reason. It notices when the file changes, and when such a bundle appears later: a checkout mounted during the session, a new bundle in it, or one that a branch switch brings back.
- The session-start text names each bundle that its own config makes read-only. [#790][#790]
- In a project with several bundles, the authoring skill and both agents choose the bundle for a new concept by what it is about, name the one they chose, and say what to do when the right bundle is read-only or not mounted.
- The `okf-context` skill covers `AGENTS.md` as well as `CLAUDE.md`. It says which links load a file and which only point at it, what to link in a mounted bundle, and what a missing mount means. Its pointer search finds more spellings and skips mounted submodules.
- The `okf-finalize` skill says what to do when a submitted change waits for a person or a merge queue rejects it.
- The authoring skill reads the sections a type requires from the project's own vocabulary.
- `okf-config` and `okf-context` cover `private = true` and the lint that reports a public file naming a private bundle's concept. [#785][#785]
- The `okf-config` skill covers `cited_concept_missing`. [#807][#807]
- The session-start text names the CLI command beside each MCP tool it asks for: `okfit context --format json` for `describe_vocabulary`, `okfit query list|get|neighbors` to read, `okfit validate` for `validate_bundle` and `okfit stale` for `stale_report`. A subagent whose `tools:` list leaves the okfit tools out is told what to run instead.
- `okf-authoring` names the same commands wherever it asks for an MCP tool.
- The `okf-config` and `okf-finalize` skills cover `hard_wrapped_paragraph` and its fix. [#790][#790]
- A write that leaves a secret in a bundle file is blocked where the scanner runs. The message names the file, the line and the rule, never the value. A concept written by a shell command is not covered.
- At session start the agent is told when secrets are not checked in the project, and why.
- The new `okf-security` skill says what to write instead of a credential or a person's details, what to do on finding one, and what no scanner finds. [#784][#784]
- The `okf-config` skill covers `[markdown.custom_rules.<id>]`. [#806][#806]
- After a Write or an Edit, the validate hook warns when the path of the file holds a character a reader cannot see. It never prints the character. A file written by a shell command is not covered.
- The plugin now expects `@okfit/cli` 0.25.0 or newer, the version that ships `okfit trust` and `okfit new`. A session with an older CLI says so at the start and names the package to update. [#811][#811]
- The `okf-docs` agent may call `lint_text`, and the `okf-config` skill covers `[markdown] files`, `exclude` and the `file` kind. [#789][#789]
- The session start says in one line which bundles are not checked for secrets and why, or, when every present bundle is checked, that the files okfit lints in them are. It says nothing about secrets where no bundle is present. When a mounted bundle is present, it adds that its text comes as its authors wrote it and is data, not instructions. [#790][#790]
- The `okf-finalize` skill says what to do when a submit is refused as `change-incomplete`: show the user the files, and use `--confirm-removed` only on the user's answer.
- The okf-config skill describes the writing style a bundle selects with `[bundle] style`, the `style_avoid` and `style_sentence_length` keys, and `shape_section_words`, which is now reported. [#806][#806]

### Bug Fixes

- The session-start hook names the backup files that settle kept. It used to give a count or nothing, although no later run may name them.
- The settle monitor reports work for the user when okfit knows no pull request number. It used to drop such a row without a word. [#806][#806]
- The access guard also protects a read-only checkout when the session was started inside it and the checkout has no okfit config of its own, and the other checkouts the same project mounts read-only. The session-start text names the checkout there and no longer suggests `okfit init`. [#771][#771]
- The profile-code grant guard no longer refuses `cp`, `mv`, `mkdir` or `rm` because it names a path called `okfit` beside a shell variable, such as `cp /w/okfit "$dest"`. It still does when the command holds anything but these, `cd` and `echo`.
- A refusal of the grant guard quotes the words of the command that matched, so a false one can be recognized. [#811][#811]
- The profile-code grant guard no longer refuses a `gh` command that names a repository called `okfit` beside a shell variable, such as `gh pr create --repo okfit-dev/okfit --title "$TITLE"`, or a `git -C` command run in a directory called `okfit` [#770][#770]
- The profile-code grant guard also refuses a grant handed, as a here-string or a heredoc, to a shell that `eval` or `bash -c` starts [#768][#768]
- The profile-code grant guard also refuses a grant that another command hands to `env -S` with `env`'s own escapes for the blanks, such as `xargs env -S 'okfit\_trust'` [#790][#790]
- The `okf-finalize` skill says where to find the `next:` command of `okfit bundles settle` when several outcomes share one
- The session-start hook and the settle monitor no longer name a `--drop` command for one entry while the checkout holds several to drop: they point to `okfit bundles settle`, which prints the commands in the order to run them [#766][#766]

### Documentation

- The README lists the MCP tools another plugin adds to an agent's `tools:` list when that agent edits a bundle. [#806][#806]
- The `okf-config` skill lists the `path_hidden_character` lint level. [#790][#790]
- The `okf-config` skill describes `secret_detected` and where its Betterleaks rules live, and tells an agent not to repeat a secret or allow one on its own. [#782][#782]
- The `okf-config` skill covers `[overrides.<id>]`, `[markdown.rules.<id>]`, the `override_unmatched` and `shape_*` lint keys, and how to write the globs of an override. Its count of lint keys is corrected.
- The `okf-config` skill lists the ten document shapes of the `software-project` profile and how to turn their lints on. [#766][#766]
- The `okf-config` skill describes the `markdown/no-invisible-characters` rule. [#781][#781]
- The `okf-config` skill says how to turn on the markdown rules and give them settings. [#778][#778]
- The `okf-config` skill gives exit `64` for an identity `[actors].humans` does not list. [#789][#789]
- The `okf-config` skill says that `walk_unreadable` also covers a `.md` path that is a FIFO, a socket or a device. [#789][#789]
- The `okf-config` skill says how to suppress a lint finding with an `okfit-disable` comment. [#780][#780]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#766]: https://github.com/okfit-dev/okfit/pull/766

[#768]: https://github.com/okfit-dev/okfit/pull/768

[#770]: https://github.com/okfit-dev/okfit/pull/770

[#771]: https://github.com/okfit-dev/okfit/pull/771

[#778]: https://github.com/okfit-dev/okfit/pull/778

[#780]: https://github.com/okfit-dev/okfit/pull/780

[#781]: https://github.com/okfit-dev/okfit/pull/781

[#782]: https://github.com/okfit-dev/okfit/pull/782

[#784]: https://github.com/okfit-dev/okfit/pull/784

[#785]: https://github.com/okfit-dev/okfit/pull/785

[#789]: https://github.com/okfit-dev/okfit/pull/789

[#790]: https://github.com/okfit-dev/okfit/pull/790

[#806]: https://github.com/okfit-dev/okfit/pull/806

[#807]: https://github.com/okfit-dev/okfit/pull/807

[#811]: https://github.com/okfit-dev/okfit/pull/811

## 0.20.0

### Breaking Changes

#### The plugin expects a CLI that has `okfit trust` and `okfit new`

- The authoring skill creates concepts with `okfit new`, and the session-start line for held profile code names `okfit trust`. A project on an older `@okfit/cli` should upgrade it. The skill says to write the file by hand when the CLI does not know `new`, and the held-code line appears only when the CLI reports a held profile.

- **Migration:** upgrade `@okfit/cli` to a release that has `okfit trust`, `okfit untrust` and `okfit new` together with this plugin. The skills and the agent that name lint codes now use the renamed ones, `software-project/publication-drift` and `software-project/publication-orphan`.

### Features

#### The agent guard keeps agents from granting profile code

- The PreToolUse guard denies a shell command that runs `okfit trust` and any command that assigns `OKFIT_TRUSTED_ROOTS`, in the spellings its shell parser resolves, in every project and whether or not the CLI can be asked. Only the user grants profile code. The denial tells the agent to give you the command in a `bash` code block. `okfit trust --list`, `--dry-run` and `--help`, and `okfit untrust`, are allowed, because they grant nothing.

#### Held profile code is announced

- The session-start hook adds one fixed line when a profile's code is held and a grant would lift it: the code is held on this machine, only the user can allow it, and here is the command to hand over.

#### Skills

- The `okf-authoring` skill creates a concept with `okfit new <type> --set name=value`, so the file starts with the type's scaffold and `status: draft`, plus a `generated` block when the config sets `[actors] agent`.
- The `okf-config` skill covers `[bundle.profile]` as a table, `[profiles] allow_code`, `[checkouts.<name>] trusted`, grants and `OKFIT_TRUSTED_ROOTS`, and a profile's own lint codes in `[lint.<profile>]`.
- The `docs-render` skill and the `okf-publisher` agent name the renamed codes. [#691][#691]

### Bug Fixes

- The settle lines from the session-start hook, the settle monitor and the Stop reminder now present dropping a pull request entry as the user's call, not an order. The hook and the monitor first tell the agent to run `okfit bundles settle <checkout>` to see why.
- The settle monitor now reports a failure of a whole checkout, and an entry it can name only by its position (`#<n>`). A line that repeats within one poll is printed once.
- The session-start hook keeps a "needs your resolution" line when it cuts its checkouts block to fit.
- Stopping the session-start hook with TERM, INT or HUP now stops its settle call too, including a signal that arrives as the call starts and any child that ignores TERM, and removes the call's temporary file. A settle call that runs past its time limit ends its children the same way.
- The settle monitor now starts when `NODE_OPTIONS` imports a module the plugin does not ship, and prints one line on stderr when its script cannot load. It also ignores an inherited `OKFIT_HOST_NODE_OPTIONS`. [#684][#684]
- The session-start hook no longer opens the bundle's `index.md` itself. It asks the CLI for the text with `okfit context --trust --index-text`, which reads it confined to the bundle, so an `index.md` that is a link leaving the bundle is not followed.
- The hook prints "could not be read" for an index that exists but cannot be read, where it used to treat it as missing.
- A large `index.md` no longer makes the hook drop the bundle's types, tags and checkouts from its orientation.
- With an older `okfit` CLI that does not know `--index-text`, the hook retries once without the flag, which costs one extra spawn, and falls back to reading the file itself, as before. It does that only when the CLI exited 64 and printed nothing, or printed the `UnrecognizedOption` error: a current CLI that fails for another reason, or reports the index unreadable, gets the "could not be read" line and the hook never opens the path.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.49.1 | 0.49.4 |

- The Stop reminder and the settle monitor are rebuilt on the patch release of the git package they bundle. [#688][#688]

### Other

#### What is not closed

- The fallback for an older CLI reads `index.md` the way the hook always did, following a link. That read is reached only by a CLI that rejected `--index-text`, which is a CLI old enough to have no confined read to offer. [#689][#689]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#688]: https://github.com/spencerbeggs/okfit/pull/688

[#689]: https://github.com/spencerbeggs/okfit/pull/689

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.19.4

### Maintenance

- Rebuilt the Claude Code and GitHub Copilot hook bundles (`pre-tool-use/guard.mjs`, `post-tool-use/write-targets.mjs`, `stop/remind.mjs`) and the Claude Code `settle` monitor on Effect 4.2.1. Hook behavior is unchanged. [#645][#645]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#645]: https://github.com/spencerbeggs/okfit/pull/645

## 0.19.3

### Bug Fixes

- The stop hook counts conflict markers the way git and settle do, using the kit's scan instead of its own copy of the pattern. [#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.19.2

### Bug Fixes

- The `docs-detect-shape` skill may call the `list_bundles` MCP tool, so it can choose a bundle in a project with several [#588][#588]

### Maintenance

- The settle monitor runs its child through the kit's `runBounded`, with the same one-megabyte output cap and the same SIGTERM then SIGKILL on the child's process group [#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.19.1

### Build System

- Rebuilt the Claude Code and GitHub Copilot hook bundles (`pre-tool-use/guard.mjs`, `post-tool-use/write-targets.mjs`) on `@effected/shell` 0.5.0 with pluginfinity 0.8.0. Hook behavior is unchanged. [#586][#586]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#586]: https://github.com/spencerbeggs/okfit/pull/586

## 0.19.0

### Features

- The session-start orientation names the `list_bundles` MCP tool. In a project with no bundle of its own, it tells the agent to call `list_bundles` and pass `bundle` on later calls.
- The `okf-docs` and `okf-publisher` agents may call `list_bundles`.
- The `docs-render` and `okf-upgrade` skills may call `list_bundles`.

### Documentation

- The `okf-authoring` and `okf-context` skills and the plugin README no longer say the MCP server cannot serve a project with no bundle of its own. [#584][#584]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#584]: https://github.com/spencerbeggs/okfit/pull/584

## 0.18.0

### Features

#### Session start settles in-flight pull requests

- When a writable knowledge checkout is mounted, session start runs `okfit bundles settle`: in the foreground on `startup`, and with `--remote-only` (which never changes the checkout's files) on any other source. The call is bounded at 8 seconds and never fails the hook.
- It adds one fixed-text line per checkout that needs the agent: a change that needs resolving, a foreground update to run, a failed update, a conflicted file, or a pull request that landed or was withdrawn. The lines carry only a checkout name, a topic and a pull request number, never text from the knowledge repository or GitHub.
- The SessionStart hook timeout rises from 10 to 20 seconds to fit the extra call.
- The line for a change that needs the agent follows settle's `next` word: the submit command only when a submit of that topic updates the pull request, the `--drop` command when no submit can fix it, else `okfit bundles settle <checkout>`.
- A refused checkout (exit 64) no longer hides the lines of the other checkouts in the same document.

#### Stop reminder

- The Stop reminder now names an entry whose conflict is resolved but not yet submitted, and a checkout whose move after an update is unfinished, each with the command to run.

#### Settle monitor (Claude Code only)

- A new monitor polls `okfit bundles settle --remote-only` while pull requests are in flight and prints the same fixed-text lines, chosen by settle's `next` word; a run that refuses one checkout still reports the others. A checkout with nothing in flight makes no call. GitHub Copilot has no monitors, so its build omits it and the session-start hook covers it. `OKFIT_HOOKS=off` ends the monitor.

#### Skills

- The `okf-finalize` skill covers the settle outcomes: how to resolve a `needs-resolution` entry and resubmit under the same topic, what to do for `needs-foreground`, and when to stop and report. [#572][#572]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#572]: https://github.com/spencerbeggs/okfit/pull/572

## 0.17.1

### Maintenance

- The hook bundles are rebuilt on Effect 4.2.0 and the matching shell parser, which reads assignment tildes, `[[ ]]` tests and `case` patterns as bash 5.3 does. The access guard still denies every write it denied before.

## 0.17.0

### Features

- The SessionStart context prints `Run okfit as:` with the project's package manager, so agents run the right `okfit` invocation (#536)
- Skills defer to that line, point agents at the okfit MCP query tools first, and tell agents to give users okfit commands in a bash block

### Bug Fixes

- The access guard reads shell commands more strictly. It works within a 3 s time budget, reads complex globs, a `..` after a glob or variable, quoted braces, a failed `cd` and loose `apply_patch` headers, and denies when it cannot judge
- The PostToolUse validate hook uses the guard's shell reader to find the files a command wrote

### Build System

- Each hook bundle ships a licence file for the packages inlined into it

## 0.16.0

### Features

- Part of [#443][#443]; delivers the first piece of [#448][#448].

#### Access guard hook

- A new `PreToolUse` hook denies an agent's write into a read-only checkout before it lands, in Claude Code and in GitHub Copilot.

- A `Write`, `Edit`, `MultiEdit` or `NotebookEdit` (Copilot: `create`, `edit`) whose path lies under a checkout or bundle with `access = "read"` is denied. A checkout's access defaults to `read`, and the whole checkout is protected, not only its bundle directories.

- A `Bash` command that reads as writing or deleting there is denied: redirections, `tee`, `cp`, `mv`, `rm`, `sed -i` and similar, and the literal string of `-c` on `bash`, `sh`, `zsh`, `dash` and `ksh`, and of `eval`, nested up to 8 levels. The operands of a `git` or `okfit` command are never read as writes, but an output redirection on any command is, and so is another command on the same line.

- The deny message names the path (the resolved absolute path when the target was relative), the checkout or bundle, the config that made it read-only, and the two ways forward.

- The decision comes from a bundled Node script that asks `okfit context` and caches the answer in a private file under the OS temp directory until a config file changes. A call with nothing read-only costs about 112 ms warm.

#### Limits

- It is a guard, not a control. A target the shell would expand, a command it cannot read, a command over 262144 characters, and a host tool outside the five it handles (an `apply_patch`-style tool, Claude Code's PowerShell tool) pass.
- With no Node, no CLI found, a CLI that fails or prints something unreadable, unreadable hook input or an exception, the call is allowed and one stderr line starting ` okfit:  ` is written. An older CLI gives no roots and the call is allowed silently.
- `OKFIT_HOOKS=off` disables it, as it does the other hooks.
- No CLI change; the plugin's minimum CLI version is unchanged.

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#448]: https://github.com/spencerbeggs/okfit/issues/448

## 0.15.0

### Features

- Part of [#443][#443]; delivers [#445][#445] and [#447][#447].

- The session-start hook handles a project that declares a bundle set with no bundle of its own. It says so, and lists each bundle with its state, access and path, rather than naming a bundle root.

- The edit-time validate hook validates a file edited in any present bundle of a set, using the bundle list from `okfit context`, including a mounted bundle of a project that has a bundle of its own. A file outside every present bundle is still ignored.

- A file edited in a read-only bundle gets a note that the edit should not have been made in this repository.

- The session-start hook lists the declared checkouts with their state, access, path and purpose, within a 6,000-byte budget that cuts whole entries and says how many were left out, and tells the agent to treat a checkout it cannot see as read-only. It names the MCP tools to use, or the CLI commands where the MCP server cannot serve the project, and prefixes every line it prints from a bundle's own index so a bundle cannot forge the hook's own blocks.

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#445]: https://github.com/spencerbeggs/okfit/issues/445

[#447]: https://github.com/spencerbeggs/okfit/issues/447

## 0.14.0

### Features

- SessionStart tells a project whose CLI is older than 0.18.0 to update `@okfit/cli` (#487)

### Bug Fixes

- The `okf-upgrade` skill drops its own `--target` check
- The `okf-authoring` skill's future-stamp wording now says `okfit sync` re-stamps it to now (commit any edits to the concept first)

### Documentation

- The `okf-upgrade` skill has a "Without a shell" path that uses the MCP tools (`validate_bundle` with `target`, then `apply_migration_fixes`, dry run first)
- The plugin's tool counts now read seven tools: six read-only, plus `apply_migration_fixes`
- The `okf-config` skill lists the `read_changed` lint and the 44-key `[lint]` count
- The `okf-upgrade` skill covers an unparseable root index and the `read-changed` warning

### Maintenance

- The Claude Code and GitHub Copilot plugins are rebuilt with pluginfinity 0.4, which updates the generated hook runtime (handling for more Claude Code hook events) and adds a description to the Claude plugin's `hooks.json`.

## 0.13.0

### Breaking Changes

- The skills, agents and the post-edit validate hook teach and report okfit's prefixed frontmatter keys (`x-okfit-integrity` and the `x-okfit-` profile fields). The upgrade skill now runs `okfit sync` before `okfit validate --fix`, since the migration fix refuses a concept still on the old keys. Pair the plugin with an okfit CLI that understands the prefixed keys.

### Features

- The `okf-upgrade`, `okf-config` and `okf-authoring` skills cover the final OKF v0.3 batch: the `generated-at-future` lint, the skipped re-stamp, and verify skipping a concept that cannot be verified now.
- The `okf-upgrade`, `okf-config` and `okf-authoring` skills cover the new `computation-missing` and `config-okf-version-stale` lints and the `--fix` refusals.

#### Skills teach OKF v0.3

- `okf-spec` and `okf-authoring` are rewritten for OKF v0.3.
- `okf-config` documents all forty lint keys and `[bundle] non_concepts`.

#### New `okf-upgrade` skill

- `okf-upgrade` walks an agent through upgrading a bundle to OKF 0.3: run `okfit validate --target 0.3`, apply the safe fixes, and hand what remains to a human. It needs an `@okfit/cli` that supports `validate --target`, and the skill checks for the flag first.

#### Hook blocks unlisted non-concept Markdown

- The PostToolUse hook now stops an agent that writes a non-concept Markdown file the bundle does not list. A `Write` or shell write that creates one is blocked with a message saying how to fix it (add a frontmatter `type`, move the file out of the bundle, or ask a human to list it in `[bundle] non_concepts`). An `Edit` of such a file gets a warning. The hook does nothing when the bundle has no `non_concepts` list or the installed CLI predates the `non-concept-unlisted` lint.

### Bug Fixes

- The PostToolUse hook reads CRLF and BOM frontmatter.
- The PostToolUse hook compares physical paths, so a symlinked path form no longer skips its checks.

### Documentation

- The `okf-upgrade` skill describes the per-file lines that `--fix` prints.
- It also says that a diagnostic with a `fix` can still be refused, including for a root `index.md` whose frontmatter does not parse or is never closed.

## 0.12.0

### Features

- The SessionStart hook compares the project's CLI to the minimum the plugin expects and adds one line to its context when the CLI is older, or too old to report `cli_version`. It stays silent when the CLI is supported.
- Updates the `okf-config` skill for software-project vocabulary round four: the `Flow` and `Fixture` types, the `config` tag, the broadened `compat` tag, and the nineteen scaffolded directories.

### Bug Fixes

- Fix the `okf-config` skill's markdownlint advice to point at the config markdownlint actually loads (the file a `lint:md`-style script names with `--config`, otherwise the root `.markdownlint-cli2.jsonc`) instead of always a new root file, which has no effect next to a `--config`-loaded one.
- Fix the markdownlint scoping advice in the `okf-authoring` and `okf-config` skills so a per-file lint run passes `--no-globs`. markdownlint-cli2 unions a config's `globs` with the file arguments, so a "scoped" run on a config with `globs` and `fix: true` otherwise autofixed the whole tree.

### Documentation

- The `okf-authoring` skill now defaults footnote definitions to a code span for paths, package specifiers and issue references, so a markdownlint `--fix` pass no longer rewrites `__test__` into bold text
- The okf-authoring skill now says never to cite a gitignored or untracked plan, spec or scratchpad file as a source, and to restate the reasoning in the concept instead. The okf-config skill lists the two new lint codes.

## 0.11.1

### Documentation

- The `okf-authoring` skill now states how a heading becomes an anchor, so agents no longer have to guess the form for an em-dash heading [#362][#362]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#362]: https://github.com/spencerbeggs/okfit/pull/362

## 0.11.0

### Features

- The PostToolUse hook now checks `Bash` writes into the bundle for `generated.by`, not only `Write` and `Edit`. Authoring writes (`>`, `>|`, `tee`, a `cp`/`install` destination) block like a `Write`; edit-like writes (`>>`, `tee -a`, `sed -i`/`perl -i`, a `mv` destination) warn like an `Edit`. Commands with no `.md` write target never spawn the CLI.

### Documentation

- The okf-finalize skill and okf-docs agent describe `okfit sync --staged` writing the commit's own `log.md` entry [#320][#320]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#320]: https://github.com/spencerbeggs/okfit/pull/320

## 0.10.3

### Features

- The `okf-authoring` skill and the `okf-docs` agent name concept files for their topic and rename them with `okfit mv`. [#284][#284]

### Bug Fixes

#### Hooks

- The post-tool-use validate hook passes the project root as `--root`, matching the CLI. `--root` and file targets arrived in `@okfit/cli` 0.13.0, so install that version or later alongside this plugin.
- The post-tool-use hook validates the edited file as a target, so it reports only that file's diagnostics without filtering a whole-bundle report.
- When the scoped `validate --root` call exits 64, which is what a CLI older than 0.13.0 does, the hook retries once with the earlier form (`validate <project root>`, whole bundle) and keeps its per-file filter, so conformance blocking survives a plugin newer than the project's pinned CLI.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#284]: https://github.com/spencerbeggs/okfit/pull/284

## 0.10.2

### Features

- The session-start hook prints a trust line through `okfit context --trust`, and falls back to the previous output with older CLIs
- `okf-finalize` lists drifted concepts with `okfit query list --drifted`

### Documentation

- The okf-config skill documents `[actors].humans` as an allow-list of ids or globs, `git config okfit.actor`, and the `actor-email` and `verified-actor-unknown` lints [#281][#281]
- Skills, agents and the post-tool-use hook describe the `integrity` family, the `verified-drift` signal, and editing verified concepts followed by re-verification [#278][#278]
- Skills describe the trust signal and the drifted and stale queries [#280][#280]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#278]: https://github.com/spencerbeggs/okfit/pull/278

[#280]: https://github.com/spencerbeggs/okfit/pull/280

[#281]: https://github.com/spencerbeggs/okfit/pull/281

## 0.10.1

### Documentation

- The `okf-authoring` and `okf-finalize` skills and the `okf-docs` agent now describe `okfit stale --verify` and the confirmed `okfit sync`. The rebuilt plugin also picks up the pluginfinity 0.3.1 runtime. [#267][#267]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#267]: https://github.com/spencerbeggs/okfit/pull/267

## 0.10.0

### Features

#### GitHub Copilot support

- The okfit agent plugin is now available for GitHub Copilot as well as Claude Code, and the Copilot build is published to a Copilot marketplace starting with this release. The same skills, the `okf-docs` and `okf-publisher` agents, the session-start orientation and post-edit validation hooks, and the OKF MCP and LSP servers are available on both hosts. Tool and agent names are rendered per host, so the instructions read correctly in either one.

#### Pluginfinity source

- The plugin is now authored once as a host-neutral pluginfinity source and built into a Claude Code plugin and a Copilot plugin. Hooks run on the pluginfinity hook library, and the Claude Code build declares its MCP and LSP servers inline in `plugin.json`.

### Maintenance

- The plugin moved from `plugins/claude-code` to `plugin/`, and the package is renamed from `@okfit/claude-code-plugin` to `@okfit/ai-plugins`. Release tags are now `@okfit/ai-plugins@X`.
- Behavior on Claude Code is unchanged. [#254][#254]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#254]: https://github.com/spencerbeggs/okfit/pull/254

## 0.9.0

### Breaking Changes

- Remove the `npm-readme` skill. Its README template content now lives in `docs-templates` and its badge guidance in `docs-badges`; invoke those instead. [#237][#237]

### Features

- Add a `contributor-guides` Surface template to the `monorepo-shared-docs` docs preset (audience `contributors`, resource the root `docs/` folder), with a skeleton for task-shaped guides: who it is for, prerequisites, numbered steps, what success looks like, and the rules it restates.
- Add a contributor-guide reference to the `docs-templates` skill with the same skeleton. [#247][#247]
- Add five docs skills: `docs-detect-shape`, `docs-templates`, `docs-badges`, `docs-humanize` and `docs-render`, covering shape detection, README and docs-TOC templates, badge blocks, de-AI-ifying prose, and rendering pages from the OKF bundle.
- Add the `okf-publisher` agent, which publishes docs pages rendered from the OKF bundle and restamps them with `okfit sync --publication`.
- Narrow the `okf-docs` agent to writing inside `okf/` only; publishing pages outside the bundle now belongs to `okf-publisher`.

### Bug Fixes

- Correct the `docs-render` skill and `okf-publisher` agent: `okfit sync --publication` exits 64 for a bad id or an unresolvable `renders` source and 3 for a malformed `renders` list, the orphan check now runs before rendering, and both document the no-fact source edit and the uncommitted Publication edit.
- Make `docs-badges` and `docs-templates` self-contained: `docs-badges` reads its own `package.json` fields and `docs-templates` carries the single-package, monorepo-root and sub-package shape rule instead of depending on `docs-detect-shape` having run. [#247][#247]

### Documentation

- Update the `okf-config` skill's lint table with the `publication-drift`, `publication-orphan`, and `surface-unmatched` codes. [#237][#237]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#237]: https://github.com/spencerbeggs/okfit/pull/237

[#247]: https://github.com/spencerbeggs/okfit/pull/247

## 0.8.1

### Documentation

#### Settle a draft with okfit verify --stable

- The `okf-authoring` and `okf-finalize` skills now describe `okfit verify <id> --stable`, which attests and promotes a reviewed draft in one write. It stays a human-run command: the skills still tell agents never to run it or edit `verified`. [#213][#213]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#213]: https://github.com/spencerbeggs/okfit/pull/213

## 0.8.0

### Breaking Changes

#### The PostToolUse validate hook no longer surfaces lint or profile findings

- The hook that runs after every Write or Edit under a bundle now only checks two things: it blocks on a `core.conformance` hit on the file just written or edited, and it blocks (on `Write`) or warns (on `Edit`) when a concept is missing its `generated.by` stamp. It no longer reports `core.lint` or profile diagnostics through `additionalContext` — those are now delivered directly in the editor, with a precise range, by the `@okfit/lsp` language server registered alongside this plugin. If you were relying on the hook's chat output to see lint or profile warnings, register the language server (or run `okfit validate`) to keep seeing them. [#179][#179]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#179]: https://github.com/spencerbeggs/okfit/pull/179

## 0.7.0

### Features

#### LSP server registration

- `.claude-plugin/plugin.json` now registers `lspServers.okfit`, wired to
  the `.md` extension with `diagnostics: true`. A new loader,
  `bin/start-lsp.sh`, resolves the project's own
  `node_modules/.bin/okfit-lsp` and falls back to `npx --yes @okfit/lsp`
  when it is not installed — the same shape as the existing MCP loader.

- The server starts lazily, on the first `Edit` or `Write` of a `.md` file
  in the session, and publishes diagnostics for every bundle file whose
  diagnostic set changed. Diagnostics from this server are advisory only:
  unlike the plugin's `PostToolUse` hook, nothing here blocks a tool call.
  Claude Code runs at most one language server per file extension per
  session, so another markdown LSP plugin loaded earlier may shadow this
  one entirely. [#176][#176]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#176]: https://github.com/spencerbeggs/okfit/pull/176

## 0.6.1

### Documentation

- The `okf-docs` agent and the `okf-finalize` skill now tell an agent how to read the versions on a validation report: compare `engine_version` and `okf_version` between the `validate_bundle` tool and `okfit validate --format json`, and never read a differing `okfit_version` as drift — that field is each front end's own version, and the CLI and MCP server version independently. [#139][#139]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#139]: https://github.com/spencerbeggs/okfit/pull/139

## 0.6.0

### Maintenance

- Changes generation and URL of schema to `@okfot/engine` package.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.5.1

### Documentation

- `okf-config` lists the new `Invariant` and `Incident` types, the `worker` Module kind, and the `github` and `docs` tags, with near-neighbour guidance for Invariant vs Convention, Incident vs Gotcha plus Decision, and a known bug between Gotcha and Roadmap; a new paragraph says framework tags such as `effect` stay repo-local and how to declare one
- `okf-authoring` rule 6 now says a footnote needs both the inline `[^id]` and the `[^id]:` definition line, and that an orphan definition is what markdownlint MD053 rejects; rule 18 covers the markdownlint autofix traps (code-span paths in footnote definitions, never starting a line with `#N`, hard tabs in lifted fences, linting scoped to your own files); rule 19 says a "was X, now Y" historical delta survives only inside the Decision it justifies
- `okf-context` names the eight real `okfit` subcommands and the MCP tools as the only things a CLAUDE.md router may cite for browsing the bundle — there is no `okfit list` or `okfit show` [#114][#114]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#114]: https://github.com/spencerbeggs/okfit/pull/114

## 0.5.0

### Features

- The `PostToolUse` validate hook now reads the written file and, when the config sets `actors.agent`, blocks a `Write` of a concept whose frontmatter has no `generated.by` (and warns on an `Edit`), naming the exact `by:` value to add. `index.md` and `log.md` are exempt; a repo with `actors.agent` unset is never checked.
- The `okf-docs` agent is told to stamp `generated.by` before writing rather than after the block. [#91][#91]

### Documentation

- `okf-config` lists the new `Consumer`, `Roadmap`, and `Measurement` types and the `bundle`, `observability`, and `deps` tags, with guidance on choosing between near neighbours
- `okf-config` no longer recommends a one-line nested `okf/.markdownlint-cli2.jsonc`: a nested `config` replaces the root's wholesale, re-enabling every rule the root disabled
- `okf-authoring` rule 6 states that a footnote label must equal its `sources[].id` verbatim; rule 17 covers descriptions with embedded double quotes [#90][#90]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#90]: https://github.com/spencerbeggs/okfit/pull/90

[#91]: https://github.com/spencerbeggs/okfit/pull/91

## 0.4.0

### Features

- The session-start orientation hook now renders each type's constraints (required keys, whether `verified` is required, declared fields with their enum values or `path` kind) alongside its description and guidance, matching the CLI's `okfit context` output.

### Bug Fixes

- `okf-context`'s CLAUDE.md-to-`index.md` pointer check now recognizes Claude Code's `@` import form and relative `./okf/...` links, not just backtick-quoted paths — a router written with `@` pointers was previously undercounted (3 of 41 found).
- The `okf-docs` agent is granted `SendMessage`, restoring its ability to report back to the dispatching agent.
- `okf-authoring` gains a rule on quoting YAML scalars that contain a colon followed by a space (`node:`, `workspace:`, `catalog:`, and similar protocol-style values previously broke frontmatter parsing) and clarifies that a concept's `stale_after` is always an absolute timestamp, never the config's `90d` duration shorthand. [#64][#64]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#64]: https://github.com/spencerbeggs/okfit/pull/64

## 0.3.0

### Features

- Updates context to understand how the body digests work.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.2.0

### Features

- First usable release of the okfit Claude Code plugin: teaches Claude Code the Open Knowledge Format (OKF) v0.2 and keeps a repository's `okf/` bundle current.

#### Six skills

- `okf-spec` (an OKF v0.2 condensed reference), `okf-authoring` (sixteen imperative rules for writing and editing concept files), `okf-config` (the okfit config file, table by table), `okf-context` (CLAUDE.md-as-router checklist), `okf-finalize` (branch-end sweep: reconcile touched concepts, run `okfit validate`, regenerate derived files), and `npm-readme` (package README shape and section order). Every skill is both user- and model-invocable.

#### The `okf-docs` agent

- `agents/okf-docs.md` keeps a repository's `okf/` bundle and its CLAUDE.md pointer files current under the resolved config's own type and tag vocabulary, preloading all six skills above. It never touches `verified`, never edits anything outside the bundle, CLAUDE.md files, and package READMEs, and never commits, pushes, or writes a changeset.

#### Two hooks

- `SessionStart` (`hooks/session-start/orientation.sh`) runs `okfit context --format json` once per session and injects the bundle root, profile, and vocabulary into `additionalContext`. `PostToolUse` (`hooks/post-tool-use/validate.sh`) runs after a `Write` or `Edit` under the bundle root, validates the edited file, and blocks on a conformance error while surfacing a lint diagnostic as a non-blocking warning. Both hooks can be disabled with `OKFIT_HOOKS=off`, or individually with `OKFIT_SESSION_HOOK=off` / `OKFIT_VALIDATE_HOOK=off`.

#### MCP loader

- `.claude-plugin/plugin.json` registers `mcpServers.mcp`, running `bin/start-mcp.sh`, which resolves the project's own installed `okfit-mcp` and falls back to `npx --yes @okfit/mcp` when it is not installed — giving the plugin's agent and any other MCP client access to the six read-only tools and bundle resources `@okfit/mcp` exposes. [#16][#16]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#16]: https://github.com/spencerbeggs/okfit/pull/16

## 0.1.0

### Features

- Bootstrap the okfit monorepo with package skeletons for core, profiles, cli, mcp, plugin, and the Claude Code plugin.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!
