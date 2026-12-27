---
type: Interface
title: okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
description: The okfit command line's subcommands, their flags, exit codes, and JSON envelopes.
x-okfit-kind: cli
resource: ../../packages/cli/README.md
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-27T17:55:11Z
tags:
  - architecture
verified:
  - by: human:spencer
    at: 2026-09-24T00:18:10.948Z
  - by: human:spencer
    at: 2026-09-30T18:17:45Z
  - by: human:spencer
    at: 2026-10-11T15:55:11Z
  - by: human:spencer
    at: 2026-10-11T17:15:26Z
  - by: human:spencer
    at: 2026-10-11T22:01:13Z
  - by: human:spencer
    at: 2026-10-12T15:07:39Z
  - by: human:spencer
    at: 2026-10-25T18:30:29Z
  - by: human:spencer
    at: 2026-10-27T16:43:32Z
  - by: human:spencer
    at: 2026-10-27T16:51:31Z
  - by: human:spencer
    at: 2026-11-02T19:15:49Z
  - by: human:spencer
    at: 2026-11-23T22:13:15Z
  - by: human:spencer
    at: 2026-11-24T02:55:14Z
  - by: human:spencer
    at: 2026-11-24T06:53:02Z
  - by: human:spencer
    at: 2026-11-24T14:56:24Z
  - by: human:spencer
    at: 2026-11-24T22:21:07Z
  - by: human:spencer
    at: 2026-11-25T02:05:49Z
  - by: human:spencer
    at: 2026-11-25T13:30:01Z
  - by: human:spencer
    at: 2026-11-26T03:32:37Z
  - by: human:spencer
    at: 2026-11-26T06:31:51Z
  - by: human:spencer
    at: 2026-11-27T22:16:13Z
  - by: human:spencer
    at: 2026-11-28T01:57:32Z
  - by: human:spencer
    at: 2026-11-28T19:32:10Z
  - by: human:spencer
    at: 2026-11-30T20:00:57Z
  - by: human:spencer
    at: 2026-12-03T01:17:04Z
  - by: human:spencer
    at: 2026-12-03T23:14:35Z
  - by: human:spencer
    at: 2026-12-04T01:38:39Z
  - by: human:spencer
    at: 2026-12-05T23:43:47Z
  - by: human:spencer
    at: 2026-12-13T19:27:27Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-23T20:32:26Z
  - by: human:spencer
    at: 2026-12-23T22:36:54Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-27T18:21:11Z
x-okfit-integrity:
  generated:
    body: d3a79d93875171b2
  verified:
    by: human:spencer
    at: 2026-12-27T18:21:11Z
    content: 82a66b56393014fb
    resources:
      '../../packages/cli/README.md': 2137f4bbd1788271
---

# okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale, mv, bundles, new, trust, untrust, markdown

## Subcommands and --root

`okfit` has fifteen subcommands: `validate`, `init`, `context`, `verify`,
`query`, `sync`, `lint`, `graph`, `stale`, `mv`, `bundles`, `new`, `trust`, `untrust`, `markdown`. `--root <dir>` (every command but `markdown`): the
project root config discovery starts from. It replaced the `[path]` positional
in phase 4 so positionals are concept targets everywhere. The **project
root** is never the bundle root (`<project root>/<bundle.path>`, `okf` by
default) and defaults to the current directory (the Usage
section of `packages/cli/README.md`). `verify` additionally takes any number of
concept targets, required unless `--all` and/or `--type` is given instead. `query` takes
its own subcommand (`list`, `get`, `neighbors`), then `<id>` where it needs
one.

Under `--format json` a command prints its document on one line. A bidi, zero-width or other invisible character in it (a
path, a title, a config value) is written as its `\uXXXX` escape, so a terminal shows what is there; a JSON parser reads the
same value (`packages/cli/src/internal/printJson.ts`). The document of a usage error is the exception: it is plain
`JSON.stringify` output (`usageEnvelope` in `packages/cli/src/main.ts`).

## Bundle sets

A project's config can describe several bundles (a bundle set; see [the
terms](../decisions/bundle-set-terms.md) and [okfit config file
schema](okfit-config-schema.md)). Every command that reads config
(`validate`, `lint`, `graph`, `context`, `query`, `stale`, `sync`, `verify`,
`mv`) takes two flags, and `--verbose` joins them on every one but `query`:

- `--bundle <name>` runs on that one bundle instead of every present one. An
  unknown name is exit `64` and lists the declared bundles.
- `--no-local` ignores the git-ignored local config file for the run, so the result is what CI sees ([the local file](../decisions/local-config-file.md)). It does not undo a refusal written there: a local `[profiles] allow_code = false` (or `trusted = false`) still holds profile code, and a local file that cannot be read holds it too ([profile code trust](../decisions/profile-code-trust.md)). Profile code is off unless the project's config says `allow_code = true`.
- `--verbose` prints each loaded config file with its tier on stderr
  (`config <tier> <path>`).

(`okfit init --bundle <dir>` is a different flag: the bundle directory to
scaffold.) A project with one bundle at `okf/` behaves as before: with one bundle
in the run the output is what a single-bundle project always printed.

Per command, over several bundles:

- **`validate` and `lint`** validate every present selected bundle by its own config, profile and project root and print each under a `bundle <name> (<path>)` heading with its own summary. The findings of the set itself (`config-local-tracked`, `private-concept-named`, [`checkout-unsettled`](#work-a-checkout-has-left-over), a checkout's `bundle-config-invalid`) come first under a `project` heading, and are left out when `--bundle` names one. `--skip-provenance` also leaves out the first two, which ask git. A bundle that is not mounted is the line `bundle <name> (<path>): not mounted: <reason>`. A [mounted code repository's own bundle](#a-mounted-code-repository) is one line with its counts. Positional targets narrow the findings to the bundle that holds them. The exit code is the worst across bundles, and a not-mounted bundle never changes it. Both load the bundles the run selects and the present bundles their declared `[references]` point into, and no others; the references of those bundles are not followed. A reference whose root covers several bundles needs all of them. A bundle the run needs and cannot read fails it (exit `3`); any other unreadable bundle does not matter, also to the check that each positional target is the named bundle's own. One rule holds every checkout: a symbolic link that physically lives inside a declared checkout may not lead outside that checkout, and a symbolic link that lives anywhere else belongs to the consumer and is followed. A bundle whose path (from any table, the own `[bundle]` included, through any alias) or `okfit.toml` goes through a link that leaves its checkout is `invalid`. It is not loaded, and it carries one `bundle-config-invalid` finding (default `error`, so exit `1`) that names the checkout and the link. A checkout whose own path goes through another checkout's link out contributes no bundles and puts one such finding under `project`. A path inside a checkout that cannot be read (a permission failure on a directory the checkout controls) makes that bundle, or that checkout, `invalid` the same way, never a failed command. The same failure in the consumer's own files is still exit `3`. A checkout whose directory is the project root or contains it (`path = "."`) is a config error, exit `64`, naming the checkout. The boundary and access are judged from the project root okfit is run against; running okfit with a root inside a checkout treats that directory as the project. Every command that resolves the bundle set, whether it reads or writes, then prints one note on stderr, once and in every output format: `note: <root> lies inside checkout "<name>", declared by <config>; okfit treats it as its own project`. A command that writes says so too because the `access` that config gives the checkout is not consulted from there. `init`, `trust --list`, `untrust --all` and `untrust --prune` resolve no set and do not print it. It changes no exit code. `validate --fix` and `--document` over several bundles are described under [okfit validate](#okfit-validate).
- **`graph`** draws each bundle's graph and then the edges that cross bundles
  (named references and relative sibling links), as comments in Mermaid and DOT
  output; with several bundles each is introduced by a comment heading. It loads
  every present bundle, and an edge between two bundles is listed once per source,
  target and kind, however often the link is written.
- **`query list|get|neighbors`** read every present bundle; `get` and `neighbors`
  find the bundle that holds the id or path and name the bundles when several
  hold an id (use `--bundle`). `query browse` opens one browser over every present
  bundle, read-only ones included (see [okfit query](#okfit-query)). `query list`
  accepts a type or tag that any bundle of the run declares; a bundle that does
  not declare it lists nothing, and a name none declares is exit `64`.
- **`stale`** reports every present selected bundle. `stale --verify` opens one
  picker over every bundle it may write (see [okfit stale](#okfit-stale)).
- **A named `invalid` bundle** (`--bundle <name>`): `stale`, `graph`, `query
  list` and `context` print its finding (on stderr for JSON output and for
  `context`) and exit with the code that finding's severity gives, as `validate`
  and `sync` do. A named bundle that is merely not mounted keeps exit `0` with
  its note, and over every bundle these report commands exit `0`.
- **The findings of the set itself** are printed by `validate`, `lint`, `stale`, `sync`, `graph`, `query list` and `context`, when they run over the set, under a `project (<root>)` heading (on stderr for `sync`, as a comment for `graph`). The JSON envelope carries them as `diagnostics` with no `bundle` field. They are:
  - A checkout whose root config does not parse or cannot be read.
  - A discovery pattern that does not compile.
  - A nested checkout whose path leaves its outer one.
  - An unknown key of a config that has no bundle of its own.

  `sync` and `stale` exit by their severity, as `validate` does; `graph`, `query list` and `context` are listings and keep their exit code. A command that names one present bundle prints none of them. `context` reports an `invalid` own bundle like no loadable bundle: `bundle_root`, `index_path` null and `index_exists` false, with its state in `bundles` and its finding shown.
- **`init`** builds no bundle set, so before it stats or writes anything it places every target (the bundle directory and each scaffold file, the config file, `.gitignore`) by the same rule against the checkouts the config declares. A target that goes through a checkout's link out is refused with the set's finding text. A bundle directory inside a `read` checkout is refused with the read-only refusal (as is the directory of a mounted bundle whose own config says `access = "read"`, or one under it). Both exit `64` and write nothing. A bundle directory in a `read-write` checkout is initialised; one outside every checkout is initialised exactly as before. A config or local file `init` cannot read fails it exactly as `validate` fails on it, before anything is written.
- **`sync`** regenerates each writable bundle and prints each under its heading;
  a read-only bundle is skipped with a stderr note (`note: skipped bundle "<name>":
  read-only (checkout "<checkout>")`, or `(its own okfit.toml)`, or both joined by `and`) and does not fail the run. An `invalid` bundle is never written: its findings are printed on stderr and `sync` exits with the code they give (`1` for the default `error`). `--publication <id>` acts on the one bundle that holds the id as a Publication.
- **`verify <target>`** and **`mv <from>`** write to the bundle that holds the
  target, and `mv` also rewrites the references to the moved concept that the other
  writable bundles hold (see [okfit mv](#okfit-mv)). Batch `verify` (`--all`, `--type`) and the picker act on every bundle
  they may write (see [okfit verify](#okfit-verify)). A `mv` destination that lies
  in another bundle is a usage error. See [Some commands still need one
  bundle](../limitations/one-bundle-commands.md) and [okfit mv does not follow a
  relative path into another bundle from
  frontmatter](../limitations/mv-cross-bundle-references.md).
- **The rule for a command with no target.** It acts on every present bundle it may
  act on, and `--bundle <name>` narrows it to one; a command with a target acts on the
  bundle that holds the target. A bundle that is not mounted or invalid is never
  acted on (a line on stdout in human output). A read-only bundle is skipped with one
  stderr note in a run over several bundles, and is refused with exit `64` when
  `--bundle` names it or it is the only present bundle, before any picker opens.
  Stdout holds results; a refused or skipped bundle is one line on stderr. The exit
  code is the highest across bundles. See [A CLI command with no target acts on every
  bundle it may act on](../decisions/cli-acts-on-every-writable-bundle.md).
- **Text output for a bundle that cannot be read** is `bundle <name> (<path>): not mounted: <reason>`, or for an `invalid` one `bundle <name> (<path>): invalid` followed by its findings, in `validate`, `lint`, `stale`, `graph` and `query list` alike. `context` never stats or loads such a bundle: named, it reports `index_exists: false`, no trust and no vocabulary, with its state in `bundles`.

- **A set that holds no bundle at all** (a knowledge repository whose root config declares or discovers none, as right after `init --knowledge-repo`) says so, in the one line `no bundles: <config> declares none and its discovery patterns "<glob>" match nothing`. The tail follows the cause: `sets no discovery patterns` when the config names none, `its checkouts hold none` when it declares checkouts that hold no bundle. The line is built in one place (`describeNoBundles`, `noBundlesLine` in `internal/bundle-set.ts`). It goes to stdout in human output of `validate`, `lint`, `sync`, `stale`, `query list` and `context`. In `graph` it is a comment inside an otherwise empty graph (`flowchart TD` then `%% no bundles: ...`, or `digraph "G" {`, `// no bundles: ...`, `}`), and in `context` it stands directly under the "no bundle of its own" sentence. It is not a finding and the exit code stays `0`. A JSON envelope carries `bundles: []` and no note. A command that needs one bundle (`verify <path>`, `mv`, `query get`, `query neighbors`, `sync --publication`) or acts on the bundles that are present (`verify`, `stale --verify`, `validate --fix`, `query browse`) is a usage error, exit `64`. The error says there is no bundle to resolve the target in (or act on) and why. A set whose bundles are all declared and not mounted is not this case: each keeps its `not mounted` line.
- **A repository with no bundle is nothing to check.** `okfit validate` over a whole project (no targets, `--document`, `--bundle` or `--fix`) in one that declares no bundle and no set, and has nothing at the default path, prints `no bundles: this project declares none and has no okf directory` (or names the config file that declares none) and exits `0`. The JSON envelope has `bundles: []`. So one CI job can run it in every repository. A declared bundle that is missing, and a default path that holds a file or a broken link, still exit `3`, as every other command does without a bundle.
- **Every finding in the JSON report names its `file`, and its `range` when it is about a place.** A finding has no `range` when there is no text to point into. That is a rule about the whole bundle (`file` is `""`), a file that is not there (`missing-index`), a missing `okf_version`, a config finding or a secret scan that did not finish. A consumer that annotates lines falls back to the file, or to the bundle.
- **`context` says what made a listed bundle read-only**: `read_only_by` in JSON, a `read-only by:` line in text, with the checkouts by name, `[bundles.<name>]` for the project's table `okfit.toml` for [the bundle's own config](../decisions/bundle-access.md) and `code repository` for [a mounted code repository's own bundle](#a-mounted-code-repository). It is left out for a read-write bundle. A bundle that is not mounted has `reason`, one clause that says why.
- **`context`** lists the declared bundles with their `description` (the root
  `index.md`'s) and `purpose` (the checkout's). The single-bundle fields
  (`bundle_root`, `profile`, the vocabulary) describe the project's own bundle,
  or the one `--bundle` names.
- **`context` also lists the declared checkouts** (`checkouts` in the JSON envelope, a `checkouts:` block in human output, printed with `--bundle` too: it describes the project). Each entry has `name`, `repo` (normalised), `path` (relative to the project root with `/` separators, absolute when outside it), `kind`, `managed`, `access`, `state` (`present`, `not-mounted`, `invalid`) and `declared_in`. When set, it also has `private` (`true` only, on a bundle's entry too; `(private)` in human output), `purpose`, `layout`, `start_here`, `bundles` (the declared selection), `no_bundles` (why a present checkout gives no bundle) and `blocked` (`leftover-module`, `config` or `not-initialized`: why `okfit bundles mount` would not act on it). A managed, present, `read-write` checkout whose repository declares `[contribute]` also has `submit`: `{ flow, sign, rules, mismatches }`. `flow` is `pull-request` or `push`, and `sign` whether its commits are signed. `rules` is `checked` when GitHub's live branch rules were read and `not-checked` otherwise (no token, offline, no permission, not on GitHub, a read past 2 seconds). `mismatches` is one sentence for each way the policy and those rules disagree. The followed branch is the declared `branch`, else what the checkout holds on disk, never the remote. The pass shares one 4-second deadline (a checkout not finished by it has no `submit`), and nothing is written inside any checkout or repository (GitHub's rules are cached under the user cache directory). A checkout that is `invalid`, `blocked`, or whose own git config okfit will not run git under has no `submit`. The key is omitted, never an empty array, when the config declares no checkouts, so every other envelope is unchanged. The state agrees with `okfit bundles`: a declaration the list reports as invalid is `invalid` (`blocked: config`) and a missing submodule with a left-over module directory is `not-mounted` with `blocked: leftover-module`. Git is asked only about that case; a failure to ask keeps the resolver's view.
- **`context` names the checkout the project itself lies in** when a config above it declares one (`enclosing_checkout` in the JSON envelope, an `inside checkout:` line under the project root in human output). It has:
  - `name`, `path` (absolute) and `access`.
  - `config`: the file that declares it.
  - `read_only_by`, only when `access` is `read`: the checkout that makes it so, this one or the outermost around it, with the file to change.
  - `read_only`: every checkout that project mounts read-only, each with its `name`, `path` and the `config` that decides its access.
  - `own_config`: whether a config lies between the project root and the checkout's root.
  - `sources`: every file read for the answer, which is the project config and its local file.

  `access` is `read` when that checkout, or one around it, is mounted read-only. The key is omitted when there is none. Discovery stops at the repository root, so nothing else in the envelope says that another project mounts this one. Of okfit's own commands only `init` consults this access; the others act on the checkout as its own project.

Exit `64` (a refused request, [Exit codes are a fixed six-value total order](../decisions/cli-exit-codes.md)) is for:

- An unknown `--bundle`.
- A write (`sync` naming it, `verify`, `mv`, `validate --fix`) that names a read-only bundle or a file in it, refused before any file changes ([access](../decisions/bundle-access.md)).
- A bundle set that cannot exist (two bundles with one name or one real directory, one bundle inside another, whatever its access, or an unusable discovery glob). The error names the clashing declarations and says which to move.
- `--bundle` disagreeing with a target that lies in another bundle.
- An id several bundles hold (`verify <ids>`, `query get`, `query neighbors`), a Publication id several bundles hold or a `--document` path that fits several or none. Each asks for `--bundle`.
- A read-only bundle named by `--bundle` or alone in the run, for a command that writes.

An unreadable local config file is exit `3`, and so is a file that is not valid UTF-8 where a command must read it as text (`error: <path> is not valid UTF-8, so it was not read as text and was not changed`; see [A file that is not valid UTF-8 is refused by name](../decisions/invalid-utf8-files.md)).

### A mounted code repository

A checkout of a code repository gives the bundle that repository has at home, governed by [its own project config](../decisions/config-authority.md) and always [read-only](../decisions/bundle-access.md). In a run over every bundle, `validate` and `lint` print it as one line:

```text
bundle effected (../effected/okf): read-only, 28 errors, 11 warnings (okfit validate --bundle effected lists them)
```

- These findings do not count toward the exit code, `summary` or `diagnostics`. The bundle's entry in `bundles` has `uncounted: { errors, warnings, info }` instead. With `--target` it also has `migration_findings` when there are any.
- A bundle that cannot be read, or whose checkout has git settings okfit will not run git under, does not stop the run or change its exit code. Its line says `read-only, not checked: <reason>`, and `reason` holds the same in JSON.
- okfit reads git in a checkout of `kind = "path"` as in the project's own repository, so ordinary git settings do not get in the way. It is [stricter in a checkout it manages](../decisions/untrusted-checkout-git.md).
- Asked for with `--bundle` or a target file in it, such a bundle is one error that says why it was not validated, and exit `1`.
- `stale`, `query` and `graph` pass over an unreadable one with a note on stderr, unless `--bundle` names it. In JSON its `reason` says it could not be read.
- An id that both this bundle and one of the project's hold means the project's. `--bundle` or a path reaches this one.
- `bundles submit` and `bundles settle` refuse a checkout that holds nothing but this bundle, with the code `read-only`.
- `--bundle <name>`, or a target file in the bundle, lists and counts them as for any other bundle.
- A project config of that repository that is broken, cannot be read or leads out of it is counted as a finding, and so is a broken link from another bundle into this one.

### Work a checkout has left over

`checkout-unsettled` (default `warn`) is a finding of the set. `validate` and `lint` print it, on both tiers. `sync`, `stale` and the listings neither print nor count it. okfit reads it from the in-flight record of each checkout that `okfit bundles submit` may write to. It makes no network request and writes nothing. It asks git only when the record names old commits and no entry waits for them. A project with no such checkout reads nothing.

| State of the record | Finding |
| --- | --- |
| A move of the checkout did not finish | One for the checkout, naming the topics and pull requests. Nothing else about that checkout is reported. |
| A pull request needs a person (`needs-resolution`) | One for each, with the next command. |
| The record cannot be read | One for the checkout. `okfit bundles settle <checkout>` then says why. |
| A pull request is only open | None. |

The finding sits at the checkout's table in the project's config file, or at the start of the file when it has no such table. A checkout that only the local config file declares has its finding on that file. The message holds okfit's own phrases, the checkout's name, a topic and a pull request number, and no other text of the record. Dropping an entry is the user's call, so a message names that command and never orders it.

## okfit validate

`okfit validate [targets...]` takes optional targets (concept ids or file paths, any bundle file) that scope the reported diagnostics; the bundle still loads whole, and the JSON `concepts` count stays the bundle size. An unknown target is exit `64`.

Loads the config, loads the bundle, runs conformance and lint checks against it, then runs the resolved profile's own checks, and renders every diagnostic. Each line is `<file>:<line>:<col> <severity> <code> <message>` when the diagnostic carries a range, `<file> <severity> <code> <message>` otherwise, and `(bundle)` in place of `<file>` for a bundle-level diagnostic. Diagnostics sort by file (`(bundle)` first), then range-less before ranged, then by offset, then by code. The summary line prints to stderr (the `okfit validate` section of `packages/cli/README.md`). The human report renders through the `@effected/cli-kit` Doc IR and is byte-identical to the plain lines above when colour and links are off; for a human on a terminal the `<file>:<line>:<col>` prefix is an OSC 8 hyperlink to the file. Under GitHub Actions (the CI audience), `validate` and `lint` also print one `::error`, `::warning` or `::notice` workflow command per diagnostic on stdout, interleaved: each follows its own diagnostic line. The annotation's `file` is relative to `GITHUB_WORKSPACE` (the working directory when unset) and is omitted when the bundle lies outside it; `--format json` is unchanged. A `broken-links` anchor diagnostic (for a body link or a path field, whose message names the field: `superseded_by "..." exists but has no heading ...`) ends with a hint naming the fix. The hint is `; did you mean "#<slug>"?` when one heading is close, otherwise `; its headings: #a, #b, … (+N more)` (up to five), or `; it has no headings` when the target has none. `--skip-provenance` skips only the fallback, git-derived tier of `generated-at-drift`, for that invocation, without changing the project's `[lint]` table. That tier is the comparison used for a concept with no recorded `x-okfit-integrity.generated.body` (or a legacy `generated.body_sha256`). A concept carrying a digest is still checked by pure content comparison, which makes no git call. The PostToolUse hook passes it so an edit-time validate stays git-free for any un-migrated concept, while CI and the MCP `validate_bundle` tool keep the git tier too (ruling S-31). `--skip-provenance` also skips the git-backed `resource-ignored` and `resource-untracked` lints (issue #279). A `resource` or `sources[].resource` value that resolves outside the project root, directly or through a symlink, is reported as `resource-outside-project` (default `info`, so it never changes the exit code). To decide containment okfit may resolve a link's real path, but it never reads, stats or asks git about the target. A value inside the project root but outside the bundle is a repository resource that okfit may stat and ask git about. See [Repository resources are classified by where they resolve](../decisions/repository-resources.md). See [Every okfit digest lives in one integrity family](../decisions/integrity-family.md). `validate` also reports the `verified-drift` lint (default `warn`) for a concept whose verification no longer matches its content.

`--document <bundle-path>` validates one unsaved document: its text is read from stdin and stands in for that file (bundle-relative, posix, a `.md` path; a file not yet written under an existing directory is walked like any other), and nothing is written. A path that is absolute, escapes the bundle, is not `.md`, or sits under a directory that does not exist, and a terminal stdin, are usage errors (exit `64`). The MCP `validate_bundle` tool's `documents` input is the same overlay. With several present bundles the overlay goes to one of them: the bundle `--bundle` names, else the only bundle, else the one bundle where the file exists, else the one whose parent directory exists. For the only bundle nothing is checked, so a document not yet on disk validates as it always did. Anything else is exit `64` asking for `--bundle` and naming the bundles that fit. A `--bundle` that is declared but not mounted is exit `64` too. The run still validates every selected bundle.

`--target <version>` adds the migration report: a fourth diagnostic source, `migrate`, listing what reads differently under that OKF version. Its codes are `okf-version-undeclared`, `okf-version-older`, `okf-version-unparsable`, `root-relative-path` and `computation-locator`. The last is reported only when the `Computation` section reads differently under 0.3. So a depth-one section that is exactly one fence is not reported, and neither is an empty `Computation` section, which holds no computation under either reading. Only `0.3` is accepted; any other value is exit `64`. A `migrate` entry never changes the exit code, and a human run prints one extra stderr line, `OKF 0.3: <n> finding(s), <k> fixable with --fix`. A finding with a fix that an un-narrowed `--fix` would refuse is counted apart: `<k>` leaves it out and the line ends with `, <r> refused by --fix (run with --fix --dry-run to see why)`; the exit code is unchanged. `--fix` (requires `--target`) writes the two safe fixes: it prefixes `/` to a body link, image, definition or path field that resolves only from the bundle root, and it declares `okf_version: "0.3"` in the root index. The report and the fixes cover every Markdown file in the bundle that is not a concept (index files, `log.md`, typeless and frontmatter-less files). A root-only link in an index file or `log.md` is rooted like any other, and a held-back version fix leaves the root index's `okf_version` unwritten. The version fix is refused, with its reason, in these cases, and the rest of the plan still applies:

- A root-only reference remains.
- An Attested Computation would lose its computation (a `warning` `computation-locator` finding). The refusal tells a human who wants to keep a prose-only section to set `okf_version: "0.3"` in the root index by hand.
- A Markdown file could not be read to check its links.
- `okf_version` cannot be edited in place.
- The root index's opening fence is malformed.
- The root index frontmatter does not parse (malformed YAML, a duplicate key).

When a file changed while the bundle was being read (`read-changed`) the plan is incomplete, since that file's root-only references were not seen: every selected finding is refused with that reason and nothing is written; run it again. `--only okf-version` and `--only root-relative-path` (repeatable, requires `--fix`) narrow the kinds, the positional targets narrow the files, and `--dry-run` (requires `--fix`) writes nothing. A fix re-records `x-okfit-integrity.generated.body` for a concept whose digest matched before the edit, so `sync` keeps `generated.at`. It never writes `generated.at`, `verified` or `x-okfit-integrity.verified`. An edited concept whose okfit integrity was current before the edit (a body-link edit counts too), or whose `x-okfit-integrity` block has a layout the fix will not edit, is listed as drifted. The human run prints `Fixed <n> finding(s) in <m> file(s)` (or `Would fix` under `--dry-run`), a `refused:` line per refusal and an `Integrity drifted` line. A human `validate` run also prints one `hint:` line on stderr when any concept still uses okfit's old frontmatter key names, pointing at `okfit sync`. It counts the whole bundle even when positional targets narrow the report, and it is not a finding and never changes the exit code. `--fix` without `--target`, `--only` or `--dry-run` without `--fix`, and `--fix` with `--document` are exit `64` (under `--format json` they also print the error envelope).

Over several bundles `--fix` fixes every present bundle in its scope, each through the engine's one-bundle fixer. The positional targets scope first: a bundle that holds none of them is not fixed, and with no target every bundle that loaded is in scope. A read-only bundle in scope is skipped with the stderr note and is still validated; `--dry-run` plans it too, with no note, since a dry run writes nothing. Targets held only by read-only bundles, outside a dry run, are exit `64` before any write, as is `--bundle <read-only> --fix`. One bundle's write failure is printed under its heading on stderr and the others go on; the process exits with the highest code. The bundles are validated again after any attempted write, so the report is post-fix. With one bundle to fix the output is unchanged. With several, the fix summary is one line that carries the bundle heading (`bundle okf (okf): Fixed 1 finding(s) in 1 file(s)`) followed by the indented detail lines. Under `--format json`, `fixes` gains `by_bundle`: one entry per bundle covered, in set order, each with its own `applied`, `refused`, `drifts` and `dry_run`, plus `failed: { message, exit_code, written }` when its write failed (`written` lists the files written first, nothing is rolled back) or `skipped: "read-only"`. `by_bundle` is authoritative: the top-level `applied` and `refused` are the concatenation over the bundles that were fixed, each item carrying its `bundle`. The top-level `drifts` is empty, because an id is bare and only an entry's own `drifts` says which bundle it is in. The envelope's `exit_code` stays the report's `0`, `1` or `2`; the process exit is the highest code of any bundle. See [Migration to a newer OKF version is a report on validate, with two safe fixes](../decisions/migration-is-a-report.md).

## okfit init

Scaffolds a fresh bundle — config, `index.md`/`log.md`/`project.md` — then self-validates the result and exits with `validate`'s own exit code, so a scaffold that does not validate clean is treated as a defect. It never overwrites: if any target path already exists, nothing is written and it exits `64`. It never writes through a link either. A target that is itself a link, dangling or not, or that sits under a link that leaves the project or dangles, is refused on one `error:` line naming the path, with nothing written, exit `64`. A directory that is a link to another directory of the project is still followed. A check that fails for a reason other than "nothing is there yet" (a directory okfit may not search, a file where the bundle directory belongs, a name too long) has found no link. It ends the command with exit `3` and the platform's own message, with nothing written. The check and the writes are not one step: a link swapped in between them, by another process on the same machine, can still redirect a write. `--profile <name>` picks the profile to scaffold; an unrecognised name is a warning, not a failure, and `init` continues with the default profile (the `okfit init` section of `packages/cli/README.md`). The directories it creates come from the profile's manifest (`[layout]`). `init` writes `project.md` through the `Project` scaffold of the resolved config (see `okfit new` below). That is the one the profile or the config declares, else the built-in template. A test pins that template byte for byte to the `software-project` manifest's own scaffold so the two cannot drift apart. The root `index.md` it writes declares `okf_version` (the config's key, or the spec constant `0.3` when the config sets none). It also declares a `title` that is the project directory name and a fixed `description`, only when the version it declares is 0.3 or later. A root `title` or `description` is OKF v0.3 (§8.1), so a bundle scaffolded at 0.2 or earlier gets `okf_version` alone. `--bundle <dir>` sets the bundle directory (project-relative; default the resolved `bundle.path`, `okf`) and `--config-location <.config/okfit.toml|okfit.toml|.okfit.toml>` sets where the config file is written (default `.config/okfit.toml`). A `--bundle` that is empty, absolute, the project root itself, or escapes it is a usage error (exit `64`). When interactive, `init` prompts for whichever of profile, bundle directory and config location was not given as a flag, in that order (the profile is not asked while only one profile is registered). Esc or Ctrl-C exits `130` with nothing written, and a non-interactive run takes the defaults unchanged. After the success line, `init` makes the project's `.gitignore` ignore the local config files (`/.okfit.local.toml`, `/okfit.local.toml` and `/.config/okfit.local.toml`, under one comment line). It prints `Created .gitignore to ignore the local config files` or `Updated .gitignore to ignore the local config files` when it wrote, and nothing when every name was already ignored. It warns on stderr (`warning: skipped <path>: <reason>`) when the `.gitignore` is a link, a directory or cannot be read or written. The step never fails `init`.

`init` and `init --knowledge-repo` refuse to start below an existing project (exit `64`, nothing written, before any prompt, after the flag-conflict check). Discovery runs from the working directory (or from `--root`). It may find a PROJECT-tier config (`okfit.toml`, `.okfit.toml` or `.config/okfit.toml`, never a personal XDG or system config) that anchors a different directory than the one being initialised. Then a run with no `--root` and no `--config` fails naming that config and the project root it anchors. The message says to run `init` from that root (or, when that config is a knowledge repository, to add a bundle with `okfit init --add-bundle <name>`) or to pass `--root <dir>` to nest deliberately. A config in the directory itself is not nesting: the overwrite refusal (exit `64`) is unchanged. A directory that is its own git repository is a separate project and is not refused: discovery stops at the repository root. The existing config is not found when there is a `.git` entry at the directory being initialised, or at any directory between it and the existing project's root. "Between" is exclusive: the project's own repository is not a boundary. The entry is a directory, or a file as a submodule or worktree has. Only its existence is checked: no git command runs and nothing is read. `init` then proceeds with no shadow note. Inside a declared checkout it prints the note every command prints there, naming the checkout and the config that declares it. The motivating case is a freshly mounted, still-empty knowledge repository checkout inside a consumer. When that checkout is mounted read-only and has no config of its own, a run with no `--root` and no `--config` is refused instead (exit `64`, nothing written). The message names the checkout and the config that declares it, and `--root <dir>` says the write is deliberate. With `--root <dir>`, `init` proceeds as before (same stdout). Whenever the config `init` just wrote shadows a PROJECT-tier config found above its directory, it prints one stderr line after the success lines, once: `note: the new config in <dir> shadows <config> for commands run under it`. That covers `--root` and `--config <file>`: `--config` is as deliberate as `--root`, so it never refuses, but it does no upward discovery of its own, so what the config it implies shadows is found by a discovery from that directory. Paths in the note and the refusal are real paths. `--add-bundle` writes a bundle's own config inside a knowledge repository by design and is exempt. A directory inside a declared checkout of the project, or a bundle directory of a knowledge repository, is below that project's config and is refused the same way unless it holds a `.git`.

`okfit init --knowledge-repo` scaffolds the root config of a knowledge repository. That is a repository that holds several bundles, one top-level directory each, and none of its own (see [A knowledge repository is flat](../decisions/knowledge-repository-layout.md)). The command writes `okfit.toml` at the project root, with the `#:schema` directive, `[bundle_set] discover = ["*/okfit.toml"]`, no `[bundle]` table and a commented `[contribute]` block. The block holds `flow`, `branch`, `merge`, `signed` and `needs_approval`, one realistic value each, so uncommenting it decodes. The command creates no bundle directory, `index.md` or `log.md`, never prompts, refuses to overwrite as `init` does (exit `64`, naming each existing config), still keeps `.gitignore` ignoring the local config names, and does not self-validate (there is no bundle). It is exclusive with `--profile`, `--bundle`, `--config-location`, `--add-bundle` and `--config` (`--config` cannot place the file): the combination is exit `64`, naming both flags.

`okfit init --add-bundle <name>` adds a bundle to a knowledge repository, and only to one: the bundle is its own project in the top-level directory `<name>` (the root's child), with `<name>/okfit.toml` (`[bundle] path = "."`), `<name>/index.md`, `log.md`, `project.md` and the profile's directories. Before anything is written it refuses, exit `64` and nothing written, in these cases:

- There is no root config (run `okfit init --knowledge-repo` first; a personal XDG or system config is not a root config).
- The root config describes a bundle of its own. That is a `[bundle]` table, or no `[bundle_set]`, `[bundles]` or `[checkouts]` at all, in which case okfit reads it as an ordinary project whose bundle defaults to `okf`. The message names the file and the cause.
- No `bundle_set.discover` pattern of it matches `<name>/okfit.toml` (matched with the resolver's own glob matcher). The message names the patterns. For a nested layout such as `bundles/*/okfit.toml` it adds that `--add-bundle` adds a bundle only as a direct child of the repository root, so the directory is created by hand. It names the concrete path when it can be derived and holds no glob metacharacter.
- `<name>` starts with a dot (such a directory is never discovered; this covers `.git`).
- `<name>` is not one top-level directory name.
- `<name>` exists and is not a directory.

A `<name>` that is a symbolic link the repository itself holds is followed, as `--bundle` follows one: a link outside a declared checkout belongs to the consumer. `--config` is accepted and must name the knowledge repository's root config (the same checks apply to it, so a bundle's own config is refused). `--profile` still applies (prompted for when interactive and more than one profile exists); `--bundle` and `--config-location` are fixed by the flag, so combining them is exit `64`, naming both flags. The bundle is placed under the directory the root config anchors (its own directory, or the parent of `.config/`), wherever the command runs. From `sub/deep` of a knowledge repository it is written at `<root>/<name>`, and the success line prints that path (absolute, since it lies outside the working directory, as `--root` prints today). The `.gitignore` step runs in `<name>`.

## okfit context

Prints the resolved project root, bundle root, config path, profile, and
vocabulary without loading the bundle. There is no `--profile` flag — that
one belongs to `init` alone. `context` never produces exit `1` or `2`: it
never runs conformance or lint checks (the `okfit context` section of
`packages/cli/README.md`).

Without `--trust`, `context` never loads the bundle and its `trust` field is `null`; that keeps it cheap enough for a hook that runs on every write. `index_exists` is `false` for a root `index.md` that is a symbolic link out of the bundle, or dangling (OKF 0.3 section 3.2), so the session-start hook never prints it. This is an `lstat` and a real-path check, still without loading the bundle. `okfit context --index-text` also reads the root `index.md`, confined to the bundle root (a link that leaves it, swapped in after the check, makes the index absent). It adds `index_text` (the first 2,000,000 bytes as UTF-8) and `index_bytes` (the whole size) to the JSON. Without the flag neither key is there. An index that exists but cannot be read (permission denied, a directory, a file that changed under the read) stays `index_exists: true` and adds `index_unreadable: true` with no text, so a caller says "could not be read" rather than "no index". The session-start hook is the caller that passes it, so the file it prints into an agent's context is read once, by the CLI, never opened again from the shell by path. `okfit context --trust` loads the bundle and fills `trust` with the counts of `concepts`, `drifted`, `stale` and `unverified`, plus `drifted_ids` and `stale_ids` (the first five of each, sorted). The session-start hook is the caller that passes it. In a project with no bundle (`index_exists: false`) `--trust` still exits `0` with `trust: null`, as plain `context` does. The human output adds a one-line drift legend when anything drifted.

For a config that describes a bundle set and no bundle of its own, `bundle_root` and `index_path` are `null`, `index_exists` is `false`, and `profile`, `profile_requested` and `trust` are `null`. The text output says the project declares a bundle set with no bundle of its own and lists the bundles ([A missing mount is not mounted](../decisions/missing-mounts.md)).

`context --bundle <name>` for a bundle with no config of its own reports the project's file in `config_path` (the config that governs it). Since it requested no profile, `profile` and `profile_requested` are `null` (the text reads `profile: (none)`). A bundle with its own config, or a mounted checkout's bundle, reports its own file and the profile it asked for.

`context` also says which checks it would run and how each config file fared, without running any. The JSON envelope's `checks` lists the registry for the bundle's profile, in report order. Each check has:

- `id`, `scope`, `codes` and `kind`.
- `source`, an open string: today `core.lint`, `core.conformance`, `profile` or `markdown`, and a reader must accept one it does not know.
- `severity`: the code's configured level, or `mixed` when its codes differ or an `[overrides.<id>]` gives one of them another severity for some files, `off` when all are off everywhere.
- `status`: one of the values below.
- `reason`: one plain line that says why, present when `status` is `unavailable` and never otherwise.
- `requires`: `git`, `disk`.

The values of `status`:

- `implemented` and `planned`.
- `unavailable`, for a check that cannot run.
- `disabled-by-config`, when every code is `off`.
- `profile-code-disallowed` or `checkout-untrusted`, for a check a profile's manifest declares whose code module was not loaded. It is `profile-code-disallowed` when profile code is off (`[profiles] allow_code` is not `true` in the project's config, or a config says `false`). It is `checkout-untrusted` when the profile's checkout is not `trusted` in the project's config.
- `rule-code-disallowed`, `rule-code-untrusted` or `unavailable`, for the check of a [module of the project's own markdown rules](okfit-config-schema.md#markdowncustom_rulesid), `markdown/<id>`, while its module is not loaded. It is `rule-code-disallowed` when code is off, `rule-code-untrusted` when the grant, its checkout, its repository or a file's owner holds it, or `unavailable` when it did not load. The check has no `codes` then.

A check in the state `profile-code-disallowed` or `checkout-untrusted` is listed from the manifest, so the reason is visible. Its manifest is read, its code never runs, and one `profile-code-skipped` info finding on the config file that names the profile says why and how many checks do not run. A built-in profile is never in either state.

`config_states` lists each config file the command read as `{ path, tier, state, reason }`, `state` being `committed` or `rejected`; a malformed config file stops `context` before it can print, so every config file is `committed`. A path or package profile whose current text was refused (a manifest that is not valid, a module that does not load) is listed `rejected` with tier `profile`, its manifest's path and the reason as one plain line. The path is cleaned of control characters and line breaks as the MCP server cleans every path it prints, because a profile's directory is another party's name. The paths of the other tiers are the project's own and are printed as read. `codes` lists core's lint codes (`owner: "core"`, `source: "core.lint"`, with their default and description) beside the profile's own (the human output prints only the profile's). A set with no bundle of its own, or an invalid bundle, answers `checks: []`. The human output prints one line `check <id>: <status>` (`check <id>: unavailable (<reason>)` for an unavailable one) for each check that does not run as implemented (`check markdown: disabled-by-config` while every markdown rule is `off`), a `config rejected (<tier>): <path>: <reason>` line per rejected source, and `checks: <n> implemented`. The SessionStart hook reads the JSON and picks its fields, so it is unaffected.

The envelope also says where its vocabulary came from, with additions only (every field above is unchanged). `profile_source` is `null` when `profile` is, else `{ origin, name, version, description, contract, path, code_state, code_owner_note, state, held, grant }`:

- `origin` is `builtin`, `path` or `package` (the last two for a profile a `[bundle.profile]` table names).
- `version` and `description` are the profile's own and `null` when it states none.
- `contract` is the manifest's contract major.
- `path` is where it was read from, cleaned by the front end. It is `null` for a built-in. For a table it is the `path` as the config wrote it, relative to the project and never absolute, or the package's name.
- `code_state` is `ran`, `none` (the profile has no code), `disallowed` (the project's config switched profile code off) or `untrusted` (the profile's bundle is in a checkout the project's config does not trust). In both of the last two the manifest is read and the code never runs (but for `held.reason` `changed-while-loading`).
- `code_owner_note` is okfit's own sentence saying that the owner of the working directory was taken to be the user, because the platform reports no user id. That is the weaker check of who may have profile code run. It is `null` when the user is known, and the same for every bundle and profile of the project.
- `state` is `committed` or `rejected`. `rejected` is reserved, and nothing produces it yet. A profile that does not load is a `profile-unloadable` or `profile-contract-unsupported` finding on the config file, and the bundle has no `profile_source`; `profile_requested` shows `path:<path>` or `package:<name>`.
- `held` and `grant` are described below.

`held` is `null` when the profile's code ran (or it has none) and otherwise `{ reason, remedy }`. `reason` is one of `host`, `config-false`, `config-unset`, `not-project`, `outside-repository`, `grants-unreadable`, `repository-marker`, `owner`, `checkout`, `nested-repository`, `ungranted`, `grant-stale` and `changed-while-loading`. The last means that the code module changed while it was loading, so code from it has already run and nothing more of it is used. `remedy` is the exact command (`okfit trust`, `okfit trust --foreign-owner`) or config edit that lifts the hold. It is `null` when the user has none to run (the editor holds the code, the owner could not be established, or the module changed while it was loading). `grant` is `null` for a built-in profile and one with no code, else `{ state, at, digest_matches }`. `state` is `granted`, `track`, `stale`, `absent`, `environment` or `unreadable`, and `at` is when the user granted it (`null` for none). `digest_matches` is whether the profile's digest is still the one a pinned grant recorded (`null` when none was compared). Both `held` and `grant` are additive and appear on the top-level `profile_source` only (a bundle's own entry in `bundles` carries its own).

`codes` lists core's lint codes and the codes the profile declares, each `{ code, owner, source, default, severity, description }`. A profile's `code` is namespaced (`software-project/publication-drift`), and its `default` is the manifest's level. `severity` is what it resolves to under the config with no override applied (`off` when the project turned it off). `source` is where a finding with it reports (the same open string as a check's).

Each `types[]` entry gains:

- `origin`: `profile` when the profile declares the type and the project's files change nothing of it, `project` when only the project's files declare it or there is no profile, `both` when the project changes what the profile declares.
- `scaffold`: how `okfit new` makes a concept of the type, as `{ file, options }`. `file` is the file pattern relative to the bundle root, and each option is `{ name, description, required, kind, values }` in the order the scaffold declares them. `scaffold` is `null` when the type's scaffold does not fit its derived pieces.
- `scaffold_error`: one plain line saying why when `scaffold` is `null`, else `null`.
- `pending`: the required keys `okfit new` leaves out when it is given only the options `scaffold` marks required. The author adds them by hand, or gives the option that fills one. It is an empty list when there are none, and when `scaffold` is `null`.
- `shape`: what a concept body of the type holds; `null` for a type that declares no [shape](okfit-config-schema.md#typesnameshape).

`shape` is `{ lead, extra_sections, order, sections, notes }`, the declaration with its defaults filled in: each of `sections` is `{ id, heading, aliases, required, allow_empty, contains, min_links, min_words, role }` (the last two `null` when unset), those in `order` first, and `notes` says, one plain line each, what in the declaration has no effect. It is listed whether or not the config turns the `shape` check on; that check's entry in `checks` says so. Each `tags[]` entry gains `origin`. A profile's own words in these fields (`version`, `description`, a code's description, a scaffold option's description, and a section's heading and aliases) come back as one plain line of at most 500 characters. That holds in both formats, whichever bundle they are shown for. The project's own scaffold and shape text is printed as written in JSON. When the bundle selects a [writing style](okfit-config-schema.md#stylesname-and-bundle-style) the envelope also has `style`, `{ name, description, guidance }`: `description` is `null` when the style has none, and `guidance` is a list with what the style asks for, one line per rule and per phrase. The key is left out otherwise. Every text in it comes from a config, so each is one plain line of at most 500 characters in both formats, the project's own included. The human output prints it last, as a `style:` block. The human output adds `profile source:` and `profile description:` lines under `profile:`, and a `codes:` block after the checks. Under each type it adds a `scaffold: <file> (<option>*, ...)` line (`*` marks a required option, and every string is one plain line). The line ends with `; add by hand: <key>, ...` when the type has pending keys. For a type with a shape it then adds a `shape: <heading>*, <heading> (<what it must hold>)` line (`*` marks a required section) and a `shape note:` line for each note. A type or tag the project's files declare or change carries `(this project's)` or `(changed here)` when the bundle has a profile. The language server's `untracked`, `config-local-tracked` and `private-concept-named` checks are not shown here: `context` lists what the CLI runs.

`markdown_rules` lists the Markdown rules that report somewhere in the bundle, one entry each: `{ code, key, name, description, severity }`. `key` is the rule's key in `[lint.markdown]` and `name` is markdownlint's own (`MD013`). `name` is `null` for a rule of okfit's or the project's own, and `description` is `null` for the project's own. `settings` holds what `[markdown.rules.<id>]` sets. `overrides` holds what each override changes for its files, as `{ files, kinds, severity }` or `{ files, kinds, settings }`. A key with nothing in it is left out. A rule that is off everywhere is not listed; one that only an override turns on has the severity `off` and its overrides.

### What is checked and what is not

The envelope's last key, `security` (schema 1), says in one place what okfit checks in the project and what it does not. Every key of it is always present, and the MCP server's `list_bundles` answers with the same object. What it says of secrets is asked for each present bundle through the code a run uses, with that bundle's own config and rules, so it agrees with the `secrets` a `validate` report gives the bundle. Making it loads no bundle, scans no file and opens nothing of a bundle that is not trusted. It does make the scanners, which is how it knows whether each can be made: one for the project's rules, and one more for each trusted bundle that has a Betterleaks config of its own. When that config extends the default rules, its scanner takes about a quarter of a second to make, so `okfit context` and the session start slow down by that much for each such bundle. One with only its own rules costs next to nothing. It holds no secret, nothing a config or a profile says, and no name but the bundles', cleaned as every bundle name is.

| Key | What it says |
| :--- | :--- |
| `secrets` | The sum of the present bundles. `state`: `running` (each of them is checked), `partial` (some are), `unavailable` (none is, and `reason` is why the first is not), `off` (the config turns the check off in each) or `none` (there is no present bundle). `reason` is `null` but for `unavailable`. `config` is the project's Betterleaks config, relative to its root, whether or not it could be used; `null` means the built-in rules, or that no bundle is to be checked. |
| `profile_code` | `may_run`, whether the code of a profile named by path or package may run in this project; `decided_by`, the grant that allows it (`granted`, `track` or `environment`) or the reason of the hold (the values of `profile_source.held.reason`); `covers`, what a hold is on: `project` for every profile, `profile` for the one the project's own config names, `null` when nothing is held. A checkout that is not trusted is held whatever this says: see its bundles' `trust`. |
| `hooks` | `turned_off_by_okfit_hooks`, `true` when `OKFIT_HOOKS` is `off` in the environment of the process that answers. A hook's own switch (`OKFIT_SESSION_HOOK`, `OKFIT_VALIDATE_HOOK`) is not read, so `false` does not say that every hook runs. |
| `local_config` | `exists`, whether there is an `okfit.local.toml` beside the project's config, read or left out by `--no-local`; `tracked`, whether git tracks it, `null` with no file and when git could not say. |
| `bundles` | One entry per declared bundle, in declaration order: `name`, `state`, `access`, `trust`, `secrets`, `own_secrets_config` and `unfiltered_text`, as below. |

A bundle's `trust` is `own` when the project's own repository holds it, else `trusted` or `untrusted` as the project's config trusts every checkout it sits in or not.

Its `secrets` is `{ state, reason }`. The state is one of:

- `checked`: okfit looks for secrets in the files of the bundle it lints.
- `not-checked`: it does not, or not by all the rules that apply. `reason` says why in one line, such as a platform Betterleaks has no build for or a config that is not valid TOML.
- `off`: the check is off in every file. That is by the bundle's own config, by the project's for a checkout that is not trusted, and by both for a trusted one.
- `not-present`: there is no bundle.

An override that turns the check off in some files only is not shown: the bundle is `checked`.

`own_secrets_config` says whether a Betterleaks config of the bundle's own runs beside the project's. It is one of:

- `project`: its project root is the project's, so the project's config is its own.
- `runs` or `none`.
- `refused`: it has one that cannot be used.
- `not-run`: it has one, and the check is off there or no scanner can be made.
- `not-opened`: it was not looked for, because the bundle is not trusted or not present.

`unfiltered_text` lists the text of the bundle that reaches an agent with nothing taken out for what it says; only the secrets that were found are masked. It is `concepts` (a concept's whole file), `index` (the root `index.md` or the description in it), `vocabulary` (the words of its config) and `messages` (what a finding quotes), and every present bundle lists all four. For a mounted bundle all but the concepts are cut to plain lines of bounded length, which makes them shorter and no more to be trusted. A bundle that is not present lists none.

The human output prints it as a `security:` block after the bundles and checkouts: a line each for the secrets, the profile code, `OKFIT_HOOKS` and the local config, then one per bundle.

## okfit verify

`okfit verify [<target>...] [--root <dir>] [--all] [--type <Type>]... [--stable|--draft] [--config <file>] [--at <iso>] [--dry-run] [--no-diff] [--revoke] [--format human|json]` appends one attestation, `{ by: human:<id>, at: <now> }`, to a concept's `verified` list and writes the file back, binding it in the same write with `x-okfit-integrity.verified { by, at, content }` (see [integrity frontmatter](integrity-frontmatter.md)). The binding also holds a digest of [each file the concept cites](#files-a-concept-cites). A concept still carrying the old `integrity` block is refused with a pointer to `okfit sync`. A `<target>` is a concept id (a leading slash and a trailing `.md` are tolerated) or a path to a concept file, absolute or relative to the working directory; ids and paths mix freely and flags may follow them (`okfit verify decisions/a okf/decisions/b.md --dry-run`). Every target resolves before anything runs: one bad target means every bad one is listed, nothing is written, and the exit is `64`. One target keeps the single-concept behaviour (drift diff and confirm, `--stable`/`--draft`, the `VerifyEnvelope`); two or more are verified as one batch with no prompt (a concept that cannot be verified now is skipped, see below) and a `VerifyBatchEnvelope`. To re-verify everything drifted: `okfit verify $(okfit query list --drifted | cut -d' ' -f1)`. The actor is always your own git identity, resolved from `git config okfit.actor` first, then `[actors].humans`, the email local part and the `user.name` slug; there is no `--by`. When `[actors].humans` is non-empty it is an allow-list, and an unlisted identity fails with `HumanActorNotAllowedError` (exit `64`), including for `--revoke`. Existing entries by others are never touched or replaced; a repeat by the same person appends, except that the refresh path overwrites that actor's own `at` and rewrites the binding to match. `--at <iso>` records a different instant, but never one more than five minutes later than now (exactly five minutes is accepted), and never a value that is not a timestamp. Both are a `VerifySelectionError`, exit `64`, raised before the config is read and before any picker opens, with `--dry-run` and in `--format json` too. The one check that comes first is an explicit `--config` file that does not exist, which is `ConfigPathNotFoundError`, exit `3`. The message for a value that is not a timestamp names the expected form (an ISO 8601 timestamp with an explicit offset, or a `YYYY-MM-DD` date). Nor does it record one before the concept's `generated.at`: OKF v0.3 §5.3 counts only a verification at or after the last change. So a write that would not be current (`--at` earlier, or a `generated.at` in the future from clock skew) fails with `VerifyNotCurrentError`, exit `64`, naming the fix, when it is a single id. Beyond five minutes ahead the message says to run `okfit sync`, which re-stamps it to now, after any edits to it are committed, unless that would make a verification count. When it would, the message says sync will not re-stamp it and names the verification. Within five minutes it says to check the clock. When `generated.at` is not later than now (only `--at` is early) it says to verify at or after `generated.at`. A batch (`--all`, `--type`), a list of several targets, a picker and `okfit stale --verify` instead skip such a concept with the reason `not-current` (`VerifyBatchEnvelope.skipped[].reason`) and verify the rest; a list where every concept is not current writes nothing and exits `0`. The skip line (`skipped <id>: ...`) names the same next step the single-id refusal names for that concept. That step is one of: run `okfit sync` (after committing any edits to it), check the clock, a human must correct `generated.at` or a verification, or verify at or after `generated.at` or omit `--at`. Both pickers leave such a concept out and print one `left out <id>: ...` line per concept with that same step, and when every row is left out they print `nothing to verify now: every candidate was left out, for the reason on its line above`. `VerifyBatchEnvelope.skipped[]` stays `{ id, reason }`; the step is human output only. `--dry-run` prints what would be written and writes nothing. `--all` attests every concept whose type sets `require_verified`, plus every drifted concept of any other type, that does not hold the current binding by you (a drifted concept is re-offered). `--type <Type>` (repeatable) narrows or replaces that selection, and then only the named types are taken, drifted or not. `status: draft` and `deprecated` concepts and ones you already verified are reported as skipped, each line naming its next step:

- A draft: `okfit verify <id> --stable` to settle it or `--draft` to keep it.
- A deprecated one: set its status, or `okfit verify <id> --stable`.
- An already-verified one: nothing to do, and if it is past `stale_after`, `okfit stale --verify` rolls that date forward.

An id list attests drafts and deprecated concepts; only a batch skips them. The suggested command works unless the concept is also not current, and then its refusal says what to do.

`VerifyBatchEnvelope.skipped[].reason` is one of:

- `draft`, `deprecated`, `unknown-status` and `not-current`.
- `already-verified`: it now means you hold the current binding, whose entry is current by §5.3, so a verification made before the concept's last change is not skipped.
- `changed-during-read`: a concept that changed while the bundle was being read, or was edited or deleted between the load and its write. Nothing is written to it; run the batch again.
- `changed-since-shown`: a concept picked in a picker that changed or was removed since the list showed it. Nothing is written to it, the others are verified and the exit code is `0`; run the picker again.
- `content-unhashable`: a picked concept whose content cannot be hashed, so there is nothing to bind a verification to. The others are verified.
- `symlinked`: the concept is, or sits under, a link that stays inside the bundle, so nothing is written through it; verify the file it points to. A file that becomes a link between the plan and its write is skipped the same way, never an error that stops the run half way. A link swapped in between the kit's last check and its rename call can still redirect that one call.
- `symlink-escape`: the same for a link that leaves the bundle or cannot be resolved, as sync tells the two apart. The loader drops such a file, so it is a skip only when the link appeared after the plan. The line does not send you to the file the link points to.

The dry run prints one fragment per concept in write order so the set can be confirmed before anything is spliced; a single unsupported `verified` shape fails the whole batch with nothing written. `--stable` or `--draft` sets `status` in the same write as the attestation, so settling a reviewed draft is `okfit verify <id> --stable`; a concept already at the target gets no status edit. Passing both flags, or either with `--all`/`--type`, with no target, or with targets that name more than one concept (one concept named twice, by id and by path, counts once), is exit `64`. The batch and no-target refusals come before config is read, the several-concepts one after the targets resolve. A concept whose `status` is outside `draft`, `stable` and `deprecated` is not current knowledge and cannot be attested. `okfit verify <id>` fails with exit `64` (`VerifyStatusUnknownError`, which names the raw value), before the drift diff and the confirm prompt. An explicit id list of two or more or an `--all`/`--type` batch skips it with the reason `unknown-status` and still attests the rest. It prints `skipped <id>: status "<raw>" is not draft, stable or deprecated, so it cannot be verified; set its status in the frontmatter, or verify it on its own with okfit verify <id> --stable or --draft`. A skipped concept is never written, and a list of only such concepts writes nothing and exits `0`. The suggested `--stable` command works unless the concept is also not current, in which case that command says what to do. The one exception is `--stable` or `--draft`, because the same write replaces the status; the human names the flag, and the envelope's `status.from` is the raw string. The batch, the picker and `stale --verify` never offer an unknown-status concept ([An unknown status is not current knowledge](../decisions/unknown-status-is-not-current.md)). The human line carries `; status A -> B`, `; status already X` or `; status (absent) -> X` (before the dry-run note), and a dry run adds `would set status:` with the fragment. A concept with no `status` reads as `stable`, so `--stable` on one still writes an explicit `status: stable` line (reported `(absent) -> stable`, `from: null`). Giving both targets and `--all`/`--type`, or an undeclared type, is exit `64`. Giving neither opens a picker when the run is interactive (a human audience with a terminal on stdin and stdout, and not `--format json`). It offers every concept of a `require_verified` type you have not attested, plus every drifted concept of any type, drafts included and deprecated excluded, grouped by type. Then comes a confirm step whose "promote K drafts to stable" toggle is on by default. The picked ids are attested in one all-or-nothing write; an empty pick writes nothing and exits `0`, and Esc, `q`, Ctrl-C or answering no exits `130` with nothing written. Not interactive, giving neither is exit `64` (`… (run in a terminal to pick interactively)`). `--format json` prints a `VerifyBatchEnvelope` (`verified_by`, `verified_at`, `concepts`, `skipped`). Exit `0` on success (a dry run included), `3` on any other failure; there is no `1`/`2` content tier. Such a failure is a concept whose `verified` shape cannot be edited safely, a `status` shape that cannot be edited safely under `--stable`/`--draft` (for example a block scalar), or an unresolved git identity. This is a human-run command: no agent, hook, or MCP tool ever invokes it. The human report (the single and batch forms, dry-run fragments included) renders through the Doc IR with the same plain bytes as before, with one edge. A dry-run fragment is printed as verbatim lines and the Doc IR trims a whitespace-only line to empty, so a hand-written `verified:` block containing a blank interior line prints it without its trailing spaces. (The engine does reindent such a hand-written block into the fragment, so this edge is reachable.)

**Over several bundles.** Bare `verify`, batch `verify` (`--all`, `--type`) and `stale --verify` act on every present bundle the user may write; `--bundle <name>` narrows them to one. A target (`verify <ids>`) acts on the bundle that holds it, and an id several bundles hold is exit `64` asking for `--bundle`. An id that only one bundle has a file for is that bundle's, and the others are not read. The engine plans the run first (`planVerifySet`): for each bundle, the identity the user has there and whether the bundle accepts it. The identity is read from that bundle's own repository's git config, `okfit.actor` else `user.name` and `user.email`, by a plain value read that the checkout trust rules do not gate. Only someone who can write that checkout's local git config can set it, and cloned content cannot. So a checkout whose local config sets `okfit.actor` attests as that identity. A bundle that refuses is reported with a reason, `read-only`, `no-identity`, `actor-not-allowed` or `unreadable`, and never stops the others. The writes are the one-bundle writers, run once per bundle.

- *Picker.* One screen lists every writable bundle, grouped by bundle, each heading naming the identity that bundle will attest as (no headings when one bundle is offered and none refused). A refused bundle is a footer line (`<bundle> cannot verify: <message>`, or `<bundle> read-only, <n> need verifying`), never a row; the footer lines the screen had no room for are printed to stderr when it closes. The drift preview shows invisible, bidi and control characters as `<U+XXXX>` markers rather than removing them. It does the same with a non-ASCII space look-alike, the control character of an escape sequence and a lone carriage return. So a tampered line never reads like the original. The confirm screen summarises each bundle; any summary is scrolled when the terminal is too short for it (`u`/`d` page), and yes is unavailable until its last line has been shown; enter before then answers no and writes nothing. The same id in two bundles is two rows and is written in its own bundle. A read-only bundle that is named, or is the only one, is refused with exit `64` before the screen opens. If every bundle refuses, no screen opens, the refusal lines print and the exit is the highest refusal code.
- *Batch.* With `--type`, a bundle whose config does not declare a named type is skipped with `note: skipped bundle "<name>": type "<T>" is not declared` on stderr (no JSON envelope) and the rest are acted on. It is exit `64` only when no acting bundle declares it, and one bundle (or `--bundle`) keeps the one-bundle message and `64`. Each accepting bundle runs the batch writer in set order. A bundle that refuses is skipped: a read-only one with the `note: skipped bundle` line, any other with one `<bundle> cannot verify: <message>` line, both on stderr. A bundle whose writer fails after the plan accepted it is reported on stderr under its heading, and the later bundles still run. Its JSON envelope's `refused.reason` is `unreadable` when the bundle could not be loaded, `failed` when its write failed. Each written bundle's result is printed on stdout under its heading when the run covers several. Not-mounted bundles are lines on stdout in human output when the run acts on several bundles (a run over one bundle prints none) and absent from JSON.
- *Exit code.* The highest code of any bundle. A read-only skip is `0`; a refusal carries
  the code its failure carries (`3` for an unresolved identity or an unreadable bundle,
  `64` for a usage-tier failure). A lone read-only bundle is `64` (refused before the picker
  opens), while several read-only bundles are skipped and the run exits `0`: read-only is a
  declared state, not a failure. Ctrl-C between bundles leaves the earlier bundles written and
  the later ones untouched, and exits `130`. Each row carries the text of the
  file it was made from, and a concept whose file, or a file it cites, differs when it is written is skipped as
  `changed-since-shown`. Any change counts, one to `status`, `stale_after`, `generated` or `verified`
  alone too: the write would otherwise promote a concept someone just moved back to draft, or
  overwrite a new `stale_after`. A row whose content cannot be hashed is still listed.
- *JSON* (`--format json`, batch only; the picker needs a terminal). One present bundle
  prints the bare `VerifyBatchEnvelope` it always did. Several print one array with an
  envelope per bundle in set order, once, at the end. Each names its `bundle`. A bundle
  that refused, or whose write failed, carries `refused: { reason, message }` (`reason` is
  one of the four refusal reasons or `failed`), empty `concepts` and `skipped`, no
  `verified_by` or `verified_at`, and that bundle's own `exit_code`.

### Files a concept cites

Every way to verify records a digest of each cited file in `x-okfit-integrity.verified.resources`. These are one id, a list, `--all`, `--type`, the pickers and `stale --verify`. The whole map is written anew, so an old digest is never kept. A dry run prints the map with the rest of the fragment.

A file that was not recorded is a line of the output, `not recorded: <value> (<reason>)`. For one concept the lines come last. In a batch they are indented under their concept. They change no exit code and are no finding. [Integrity frontmatter](integrity-frontmatter.md#what-is-recorded) lists the reasons.

Later, `okfit validate` reports a file that changed as `resource-changed`. The concept stays `current`, so `--all` skips it as `already-verified`. The bare picker and `okfit verify <id>` do offer it, because a person looks at each one there.

In JSON, the single envelope and each entry of a batch's `concepts` carry `not_recorded`, a list of `{ value, reason }`.

### What changed is shown first

On a drifted concept, for a human audience on an interactive terminal, `okfit verify <id>` prints the git diff of the concept file from the last commit at or before the bound `at` to the working tree and asks to confirm. An `unbound` concept has no baseline, so it says so instead. `--no-diff` skips the diff and the confirm. Non-interactive and JSON runs carry no diff; the single-concept envelope gains an optional `prior_integrity`. When it showed what changed and asked, and the concept or a file it cites changed or was removed before the write, it fails with exit `64` (`VerifyConceptNotFoundError` reason `changed-since-shown`), names the concept and says to run `okfit verify` again. A run that showed nothing (`--no-diff`, a pipe) compares only the load with the write, and an edit or a deletion in between is the exit `64` of `changed-during-read`.

When a cited file changed, the prompt prints its patch too, whether or not the concept drifted. One patch is cut at 200 lines, and the last line says how many are missing.

- The patch starts at the version that was verified. okfit finds it in git by its recorded digest, so a squash merge makes no difference.
- When no commit it looks at has that version, the patch starts at the last commit before the verification, and the line above it says so.
- When git has no such commit, or its history cannot be read, a line says why there is no patch.

The picker shows the same patches in its preview pane, as many lines as fit. A line counts the changed files there was no room for. `--all`, `--type` and `stale --verify` show no patches.

`okfit verify --revoke <target>...` removes every `verified` entry by the resolved
current actor, so it can never remove someone else's attestation. When the
bound entry is among them it clears `x-okfit-integrity.verified` too (and
`x-okfit-integrity` when empty); remaining human entries become `unbound`. The JSON
envelope carries `removed`, `binding_cleared` and `revoked_by`; several targets print an array of those envelopes, and every target is planned before the first write (one target with nothing to revoke fails the call and writes none). A file that becomes a link, or changes, between the plan and its write is left alone and named on stderr (`skipped <id>: ...`); the other targets are still revoked and printed, and the exit code is unchanged. A link swapped in between the kit's last check and its rename call can still redirect that one call. Exit `64`
when the actor has no entries to revoke, when combined with `--all`,
`--type`, `--stable`, `--draft` or `--at`, or when no target is given. An unknown or reserved target is `64` too.
`--dry-run` and `--format json` are supported.

## okfit query

`okfit query list [--root <dir>] [--type <Type>]... [--tag <tag>]... [--status draft|stable|deprecated|unknown]... [--verified|--unverified] [--drifted] [--code-changed] [--stale] [--current] [--config <file>] [--format human|json]`, `okfit query get <targets...> [--root <dir>]` and `okfit query neighbors <target> [--root <dir>]` are read-only lookups over the bundle, backed by the engine's `ConceptQuery` layer that the MCP `list_concepts`, `get_concept` and `concept_neighbors` tools share. `okfit query browse [--root <dir>] [--config <file>]` opens an interactive, read-only browser over every present bundle (it takes no `--format`; see below for several). Concepts are on the left, grouped by type, filterable by type (`t` cycles) and tag (`g` cycles, `c` clears). For the selected concept there is a Detail tab (title, description, status, tier, integrity, stale, tags, verified entries and a scrollable body) and a Neighbours tab (outgoing and incoming links; Enter follows one). Keys: up/down/pgup/pgdn/home/end move, left/right/Tab switch tabs, `j`/`k` scroll the body or move through neighbours, Esc or `q` quit. Quitting exits `0` (a read-only browser has nothing to cancel); Ctrl-C exits `130`. It needs a terminal: when the run is not interactive it exits `64` ("run in a terminal to browse interactively; use okfit query list/get/neighbors"). Bare `okfit query` opens the browser on a terminal and otherwise prints help. With several bundles the rows are grouped under each bundle's heading, a row is a bundle and an id, and the detail header names the bundle. A neighbour that lies in another bundle shows as `<bundle>: <id>`, and Enter follows it when that bundle is browsed (otherwise it is drawn dim and nothing happens). Read-only bundles are browsed too. A bundle that is not mounted or invalid is a line on stdout. A bundle that cannot be read is skipped with `note: could not read bundle "<name>"` on stderr before the screen opens, and when none can be read the failure is the one a single bundle gives. Exit `0`; `get` takes one or more concepts (ids or paths) and prints a JSON array for more than one, a bare object for one; `64` for an unknown target, an undeclared type or tag or for `--verified` with `--unverified`. `--verified` keeps concepts whose verification is current, `--unverified` keeps those with no current verification (tier unverified), `--drifted` keeps those edited since their verification was bound or verified before their last change, and `--stale` keeps those past `stale_after`. `--code-changed` keeps those that cite a file that changed since a human verified them. The filters combine with AND. `--current` keeps draft and stable concepts and drops deprecated and unknown-status ones; it is intersected with `--status`, so `--current --status deprecated` lists nothing. A list line reads `id status trust type title`; the trust cell ends `,stale` past `stale_after`, or `,malformed-stale_after` when it cannot be read. `query get` adds tier, integrity and `staleness:` lines (`fresh`, `stale`, `unknown` or `malformed`, as in the JSON) and, in JSON, a `drift` object with `reason`, `edited_by` and `edited_at`. It also adds a `replacement: <id>` line when the concept is deprecated and its `superseded_by` chain ends at a current concept (the JSON `replacement` is that id or `null`). A concept with no `status` reads as `stable`, so `query list --status stable` includes it. A concept whose `status` is outside the vocabulary has status `unknown`, printed `unknown(<raw>)` in text and carried in JSON as `status: "unknown"` with `raw_status` set to the value as written (`null` for every other concept); every JSON summary also carries `staleness`. The status list is `query list --status`; there is no `okfit status` command. `stale` and `graph` stay top-level.

Each summary carries `cited`, the state of [the files the concept cites](integrity-frontmatter.md#how-it-is-checked). In the list, `code-changed` follows the trust tier of a concept with a changed file. `query get` prints `cited code: <state>` unless the state is `none`, with the changed values after it. Its JSON has them in `cited_changed`.

A concept whose file changed while the bundle was being read (an editor save landing mid-read, the `read-changed` diagnostic) is not "not found". `query get`, `query neighbors` and `okfit verify <id>` (and an absolute or relative path to it) answer `"<target>" changed while it was read; try again` instead of `no concept`. The exit code is that of the neighbouring not-found error: `64` from target resolution, `3` from the engine's `QueryConceptNotFoundError` and `VerifyConceptNotFoundError`, which carry the reason `changed-during-read`. Running the command again, once the save has finished, succeeds.

## okfit sync

`okfit sync [--root <dir>] [--config <file>] [--only <mode>]... [--dry-run] [--format human|json] [--since <YYYY-MM-DD>] [--staged] [--publication <id>] [--yes]` is the one command that regenerates every derived-content family:

- `generated.at` and `x-okfit-integrity.generated.body`: per concept, the digest always accompanying the date.
- `index.md`: every directory that holds a concept, whether or not the profile layout names it. A custom type's directory is indexed the same way.
- `log.md`: the root log, curated prose topped up by date.

It runs all three modes, generated then index then log, in that fixed order, unless one or more `--only` flags narrow it to a subset. `--dry-run` computes every result and writes nothing: its per-file lines say `would write <id>` where a real run says `wrote <id>`, matching the summary line (#542; the JSON envelope carries `dry_run: true`). Log mode considers every committed concept dated on or after the newest logged date, appending into that day's group unless it already names the concept (see [the log decision](../decisions/sync-log-days.md)). `--since` replaces that floor. The title and any prose before the first group are kept as written (#523), and so is every `##` section whose heading is not a date. Such a section stays, verbatim, right after the dated group above it (one before the first group is part of the text under the title). It is never reordered or rewritten, however the dated groups around it are added to or sorted. A `--since` that is not a calendar date in the `YYYY-MM-DD` form, an impossible day such as `2026-02-30` included, is a usage error, exit `64`. `sync --only generated` no longer rewrites an authoritative `generated.at`. When a concept's recorded `x-okfit-integrity.generated.body` still matches its current body, the concept is reported `unchanged` and neither key is touched, even though a fresh git walk would compute a different `at` — see [Every okfit digest lives in one integrity family](../decisions/integrity-family.md). A one-time migration moves a legacy `generated.body_sha256` to `x-okfit-integrity.generated.body` and a Publication's `renders[].body_sha256` to `x-okfit-renders[].body` (16 hex). It also renames the old `integrity` key and the built-in profile fields to their `x-okfit-` spellings. The plan and the JSON/human output report them as `migrated`, and a concept that cannot be spliced safely is skipped as `integrity-unsupported` or `renders-unsupported`. A concept that holds both spellings of a key is skipped as `legacy-key-conflict`. One whose old key cannot be renamed in place (flow style, an alias or a `<<` merge in the old integrity block, a duplicated key, an explicit `?` key) is skipped as `legacy-key-unsupported`. The `untracked` and `dirty` skip lines end in their step (`not tracked by git; add the file to git and commit it, then run okfit sync again`, `has uncommitted changes; commit the change, then run okfit sync again`). An id in `migrated` may also appear in `skipped`, because a concept sync cannot stamp still has its keys renamed. The key names are explained in [okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md). `generated.at` is the derived instant (the last body-changing commit's author date; under `--staged`, the hook's clock). When the concept's `x-okfit-integrity.verified` binds its latest human entry and covers exactly the current content, sync stamps `min(derived instant, binding.at)` instead, so the edit, verify, commit sequence leaves the verification current (OKF v0.3 §5.2, §5.3). The `[actors].humans` allow-list does not gate this. Sync re-stamps a `generated.at` more than five minutes later than now to now (whole seconds), even when the recorded digest matches (the one case where an authoritative stamp is rewritten), and clamps a drifted concept's new stamp to now (#471). It skips the re-stamp when it would make a verification dated between now and the stamp count: the concept is reported `skipped` with the reason `verified-after-now`, the exit code is unchanged, and a human corrects `generated.at` or that verification. When the clamp would make one count, sync writes the derived stamp unclamped and reports the concept `skipped` as `verified-after-now` on that run; the lint `generated-at-future` also reports it once it is more than five minutes ahead. A drifted concept's new stamp is never moved back below the stamp it replaces when a verification falls between the two. The existing stamp stays and the digest is re-recorded, and a kept stamp more than five minutes ahead is reported `verified-after-now` on that run. Such a changed concept is still written, so it may be in both `written` and `skipped`. A kept stamp more than five minutes ahead that guards no verification dated after now is re-stamped to now on the same run. A hold within the five-minute tolerance is not reported (#509). A run that selects the generated mode may see a `generated.at`, or a commit's author date for a concept whose body changed, more than five minutes later than now. It then prints one warning line on stderr (human output only). The line names the number of concepts, now and the latest time, and says the clock may be behind. Sync keeps acting and the exit code is unchanged. It never touches `verified` and never writes `x-okfit-integrity.verified` and takes no clock — the same `now`-as-argument discipline as the rest of core. Exit `0` whether or not anything was written, `3` on any typed failure, `64` on an unknown `--only` mode or a malformed `--since`; there is no `1`/`2` content tier, since `sync` never runs conformance or lint checks.

Interactive `okfit sync` (a human audience with a terminal on stdin and
stdout, not `--format json`) computes the plan, then shows it above a `Write N
file(s)?` question on one screen. Yes applies exactly that plan, with no recomputation; no or Esc
exits `130` with nothing written. There is no prompt for an empty plan, nor
under `--yes`, `--staged`, `--dry-run` or `--publication`, nor for `--format
json` and non-interactive runs, which behave as before. `--yes` skips the
prompt and writes. The engine splits `runSync` into `planSync` (compute and
collect the pending writes) and `applySyncPlan` (write them); `runSync` is
the two composed. `applySyncPlan` fails `SyncPlanStaleError` (exit `3`,
nothing written, re-run sync) when a target changed since the bundle was loaded, or an `index.md` that the load did not find has been created since. `sync --publication` takes the same baseline: a Publication edited between the load and its write fails `SyncPlanStaleError` the same way, and the edit stands (#526).

`--staged` is the pre-commit shape: only concepts in the git index are
considered, stamped with `now` and re-added. The default modes stay all
three: log mode writes the commit's own `log.md` entry for each staged
concept, dated with the same `now`, `Added` for a path HEAD lacks and
`Updated` otherwise, and re-adds `log.md`. A `log.md` with unstaged edits
is skipped `dirty` rather than staged. `--only` narrows `--staged` like
any other run ([decision](../decisions/sync-staged-stamps.md)).
Index mode under `--staged` lists only concepts in the git index, with
their staged titles and descriptions; an untracked concept on disk is not
listed until it is staged.

Before it writes any bundle, `--staged` looks for [secrets](okfit-config-schema.md#secret-detected-and-the-betterleaks-config)
in every staged Markdown file of the bundles it would write, concept or not, as the index holds it and as the working tree
does when that differs. Findings go to stderr in every format. One at `error` refuses the whole run: exit `1`, nothing stamped
in any bundle. At `warn` or `info` it is printed and the run goes on. Where secrets could not be checked it says so on stderr,
with the reason, and goes on too. `--dry-run` answers the same. A sync without `--staged` does not look.

`okfit sync --format json` prints a `SyncEnvelope` (schema 1): `schema`, `okfit_version`, `engine_version`, `distribution`, `root`, `dry_run`, `exit_code`, `generated`, `index`, `log`. `exit_code` is the code the process exits with: `0`, or `1`/`2` when the run met an `invalid` bundle, whose finding's severity gives it. `generated`, `index` and `log` are each an object with `selected`, `written`, `unchanged`, `skipped`. The optional `clock_behind` (`now`, `latest`, `concepts`) is present only when the run saw a `generated.at` or (for a concept whose body changed) commit date more than five minutes ahead of its clock, in which case stderr stays empty. A root or subdirectory `index.md`, or the root `log.md`, that is a symbolic link out of the bundle (a dangling link included) is never read or written. It is listed in `skipped` with the reason `symlink-escape`, and the exit code is unchanged. No write goes through a link. A concept, a root or subdirectory `index.md` or the root `log.md` that is, or sits under, a link that stays inside the bundle (an alias of another file) is not read or written either. It is listed in `skipped` with the reason `symlinked`, in plain, dry-run and `--staged` runs (the file it points to is synced under its own name), and the exit code is unchanged. `okfit verify` refuses an alias the same way (exit `64` for one id, `verify --revoke` included; a `symlinked` skip in a batch or an id list). `sync --publication` refuses a Publication that is a link (exit `64` for both, `symlinked` or `symlink-escape`, as for every other reason of `PublicationNotFoundError`). Verify and `sync --publication` tell a link out of the bundle from an alias as sync does. The verify error (`VerifyConceptNotFoundError`), the batch and revoke skips and the `sync --publication` error (`PublicationNotFoundError`) carry the reason `symlink-escape` for a link that leaves the bundle or cannot be resolved, and `symlinked` for one that stays inside. The `symlink-escape` text does not tell you to verify, revoke or name the file the link points to. Each write is confined to the bundle root. A link swapped in after the plan is met first by the stale check, which reads every target as it now stands, following the link. When the link's destination holds different text than the plan was built from, sync fails `SyncPlanStaleError` (exit `3`, nothing written, re-run sync; a FIFO or a device there is refused, not waited on). When the destination holds the very text the plan was built from, the write itself is refused and the file moves from `written` to `skipped` (`symlink-escape`, or `symlinked` for a link that stays inside). The file it points to is unchanged. A link swapped in between the kit's last check and its rename call can still redirect that one call, as for `mv`, `verify` and `sync --publication`. A root or subdirectory `index.md` that exists but could not be read (its frontmatter never closes or does not parse) is never rewritten either: it is listed in `skipped` with the reason `index-unparseable`, and the exit code is unchanged. A file that changed while sync was reading it (replaced under the read) is not rewritten and is listed with the reason `changed-during-read`, a transient skip: running `okfit sync` again reads it afresh; the exit code is unchanged. The same holds for a concept that changed while the bundle was being read (an editor's atomic save). The load leaves it out and says `read-changed`. Because anything rendered from that bundle would silently drop it, sync writes nothing derived from the affected directories. It lists the concept id in `generated.skipped` and `log.md` in `log.skipped`. In `index.skipped` it lists the root `index.md` and the `index.md` of every directory at or above the changed file that still has an index to derive. Each has the reason `changed-during-read` (other directories' indexes are still written). A directory whose only concept was the changed one drops out of the index set, so its `index.md` is neither listed nor written; run `okfit sync` again. A root `index.md` that declares no `okf_version` is given the config's `okf_version` when the config sets one and is otherwise left undeclared.

`--publication <id>` acts on the one bundle that holds the id as a Publication (a concept of another type at that id does not count; with `--bundle` it is that bundle). Several holders are exit `64` naming them and asking for `--bundle`; a holder that is read-only is refused with `64` unless the run is a `--dry-run`. A bundle that cannot be read is not a holder, and when exactly one other holds the id a `note: could not read bundle "<name>"` line goes to stderr. A render source is a path in the holder bundle, or `<name>:<path>` with a name the holder's `[references]` declares. A named source that is a concept of another mounted bundle is stamped from that bundle, whatever its access: only the Publication's own file is written. One whose bundle is not mounted here keeps its digest as it was and gets one `note: source "<source>" of <id> is not mounted here, so its digest was left as it was` line on stderr, in every format. An undeclared name, a path that is missing there and a file that is no concept of a bundle okfit loads here are each exit `64` with nothing written. So is a relative path that leads out of the bundle. A bundle that cannot be read fails the run only when a source is in it. It restamps one Publication's `x-okfit-renders` digests from the current bodies of its source concepts, after its page has been re-rendered, and runs nothing else (`--dry-run` and `--format` still apply). Combining it with `--only`, `--staged` or `--since` is a usage error, exit `64`. So is an unknown id, a concept that is not a Publication, or an `x-okfit-renders` entry that points at no concept, each with nothing written. An unknown id or a non-Publication also gets a hint to run `okfit query list --type Publication`. A Publication or render source that changed while the load read it is the same exit `64` with the transient message "changed while it was read; try again" and no hint; run the command again. An `x-okfit-renders` value that is not a block-style list of entries fails exit `64`, like any other unsupported frontmatter shape. Success exits `0`. Plain `okfit sync` never restamps Publications. `okfit validate` reports `software-project/publication-drift` for a source in another mounted bundle too, until the page is restamped. In the JSON envelope the three modes are all `selected: false` and an extra `publication` member carries `id`, `written` and `digests`, one `{ path, body }` per source in the order of `x-okfit-renders`. A source that is not mounted has `state: "not-mounted"` and the `body` it kept; `body` is absent when that source was never stamped.

## okfit lint

`okfit lint [targets...] [--root <dir>] [--config <file>] [--format human|json] [--skip-provenance] [--require-secrets] [--fix [--code <code>]... [--dry-run]]` shares `validate`'s whole handler: the same config resolution, the same engine `run`, the same human and JSON renderers. That includes its optional targets, which scope the reported diagnostics only, so link lints stay right. Both the conformance and lint tiers still run internally, and `--skip-provenance` still means exactly what it means for `validate`. The exception is that the CONFORMANCE tier is dropped from what it collects and reports. Only lint and profile diagnostics ever appear on its stdout; `summary.conformance_errors` in its JSON envelope is always `0`. Exit `1` on a lint or profile error, `0` otherwise — never `2`, since conformance never surfaces here. A bundle that fails only on conformance (frontmatter parsing, a missing required key at the OKF spec level) reports clean under `lint`, even though `okfit validate` would exit `2` against it.

### Markdown outside the bundles

When the project's config sets [`[markdown] files`](okfit-config-schema.md#markdown-files-and-exclude), `okfit lint` also judges those
files, by the `markdown/*` rules and `hard-wrapped-paragraph` ([the repository scope](../decisions/repository-scope.md)). `validate` does not.

- Their findings follow the bundles', under `files outside the bundles (<project root>)`, with paths relative to the project root.
  They count toward the exit code. stderr says how many files were linted.
- A file over 1 MiB, or one that cannot be read or parsed, is named on stderr as not linted; the exit code does not change.
- A target may be the path or a glob of such a file. When every target is one, no bundle is run. `--bundle` leaves the files out.
- A target may begin with `./`, and may spell a file in another case or Unicode form when the disk finds the file by it. A target that is in no bundle and is not one of these files is a usage error that names `[markdown] files`, exit `64`.
- A list of files that git or the walk cannot give is an error, exit `3`. So are globs that cannot be compiled together.
- When git ignores the project's own directory there are no files, and stderr says so.
- `--fix` writes them too, confined to the project root, and never a file the config does not name. When a write fails the run still reports what is there and exits `3`; JSON has the failure in `lint_fixes.outside.failed`.
- They are not checked for secrets. `--require-secrets` with only these files in the run is a usage error, exit `64`; with a bundle too, stderr says they were not checked.

### okfit lint --fix

`okfit lint --fix [--dry-run] [--code <code>]...` applies the [fixes the findings carry](../decisions/fixes-on-diagnostics.md),
then reports what remains and exits with the code of what remains. Only safe fixes are applied. Today those are the ones
[most `markdown/<alias>` rules](../decisions/fixes-on-diagnostics.md) know, that of `hard-wrapped-paragraph`, and any a profile's check marks safe. A suppressed finding and a code that is `off` are left alone.

- `--dry-run` prints the plan and writes nothing; the report and the exit code are of the bundle as it is. After any other run
  that wrote or refused something the bundle is read again for the report.
- `--code` keeps to one code, or to every code of a namespace (`markdown`, or a loaded profile's name), and may be repeated.
  One that no core code and no loaded profile of the run has is a usage error, exit `64`. So is `--code` or `--dry-run` without
  `--fix`.
- Positional targets narrow the fixes as they narrow the report.
- It prints `Fixed <n> files` (or `Would fix`) and one line per file with the codes. Then it prints a `refused:` line for each file it did not write and why. That is a link, a file that changed after the plan, cannot be read or is not UTF-8, or one whose fixes keep changing each other after ten rounds. Last it prints the verified concepts whose integrity the edits ended. It never touches `generated`, `verified` or a recorded digest.
- A file that mixes line endings and has a markdown fix applied comes out with the one it uses most, as `markdownlint --fix` leaves it.
- Over several bundles it acts on
  [every writable one](../decisions/cli-acts-on-every-writable-bundle.md): a read-only bundle gets a note on stderr, and one whose
  write fails is reported there and sets the exit code while the others go on. A read-only bundle named with `--bundle` is exit
  `64`, except for a dry run. A write that fails exits `3` and names the files already written (the first three and how many, in the message); nothing is rolled back.
- `validate --fix` is the OKF migration and nothing else.

### Secrets that were not checked

`validate` and `lint` check for [secrets](okfit-config-schema.md#secret-detected-and-the-betterleaks-config). A bundle that could
not be checked gets one line on stderr, `secrets: not checked (<reason>)`, or `secrets: not checked in a, b (<reason>: <config>)`
when several bundles are in the run or a config is to blame. The reason is one of a closed set, such as `Betterleaks has no build
for this platform`, `the Betterleaks SDK is not installed`, `its config was rejected` or `its config has no rules`. The exit code
does not change, so a report with no finding and that line is not a clean bill.

The scanner is [installed by the project](../limitations/betterleaks-sdk-install.md), as `@betterleaks/sdk`.

`--require-secrets`, on both commands, exits at least `1` when any bundle of the run was not checked, `secret_detected = "off"` and
a bundle that is not mounted included. It is for CI. It does not look at single files: one that an override turns the check off for, or one too
large to scan at a level below `error`, does not change the exit code. In `--format json` each `bundles` entry carries `secrets`: `checked`, and for one that was not, `reason` and
`config_path`. `okfit context` lists the `secrets` check as `unavailable` with the same reason, for the bundle it describes.

## okfit graph

`okfit graph [--root <dir>] [--config <file>] [--format mermaid|dot|json]` loads the bundle and renders its link graph — frontmatter path fields and body links, both concept-to-concept and concept-to-file, including dangling links to a target that does not exist (D-25). `--format` defaults to `mermaid`, unlike every other command's `human` default. `mermaid` and `dot` print the graph's own Mermaid flowchart or GraphViz DOT text raw to stdout, with nothing else on stdout and no summary line, so either can be piped straight into a renderer. Loading the bundle never fails on content (D-9's "loading never fails on content" rule) — a bundle that would fail `validate`'s conformance tier still graphs cleanly. Exit `0` always; `graph` never runs conformance, lint, or profile checks.

`okfit graph --format json` prints a `GraphEnvelope` (schema 1): `schema`, `okfit_version`, `engine_version`, `producer`, `distribution`, `okf_version`, `root`, `profile`, `summary` (`nodes`, `edges`), `nodes`, `edges`. A node has `id` and `kind`: `concept` | `file` | `missing`. An edge has `from`, `to`, `source` (`body` | `frontmatter`), `field` and `raw`. The `field` key is omitted unless the edge came from a named frontmatter path field.

## okfit stale

`okfit stale [--root <dir>] [--config <file>] [--format human|json] [--verify [--dry-run]]` loads the bundle and lists every concept whose `stale_after` instant has already passed as of now, sorted by id, each with how many whole days past it. `OKFIT_NOW` (K-47) substitutes for the wall clock the same way it does for every other command. This is a report, not a check: a stale concept never changes the exit code, though a finding of the set itself or a named `invalid` bundle can (see the bullets on both above). The `stale` lint rule, part of `okfit validate`/`okfit lint`, is where staleness can fail a run (at whatever severity `[lint].stale` is configured). The human format prints one line per stale concept, `<id> <stale_after ISO> (<N> days past)`, to stdout, then a one-line summary, `<N> stale concepts of <M> in <root>`, to stderr. Each id links to its concept file for a human on a terminal. A concept whose `stale_after` cannot be read is never fresh and never stale: it is listed apart, after the stale lines, under a `malformed stale_after:` heading with the value as written, and is never offered for re-verification.

`okfit stale --verify [--dry-run]` turns the report into a re-verification. Interactive only (a human audience with a terminal on stdin and stdout, not `--format json`): it prints the report, then opens the picker `Re-verify which stale concepts?` over the stale concepts, then the confirm step with the promote toggle. The picked ids are written in one all-or-nothing `runVerifyIds` with `refreshStaleAfter`: each is attested and its `stale_after` rolled forward to the attestation instant plus `lifecycle.default_stale_after`, so it stops being stale. A re-attest by the same actor overwrites that actor's own `verified[].at` instead of appending a second entry. `--dry-run` prints what would be written and writes nothing. A non-interactive `stale --verify` is exit `64`, as is `--dry-run` without `--verify`; Esc, `q`, Ctrl-C or answering no exits `130` with nothing written. Bare `okfit stale` is unchanged, a report whose exit code stale concepts never change. Over several bundles `--verify` opens one picker over the stale concepts of every bundle it may write. The rules are those in [okfit verify](#okfit-verify) (grouped by bundle, refusals in the footer and on stderr, the highest exit code). Each picked concept is written in its own bundle. See [stale --verify rolls stale_after forward](../decisions/stale-verify.md); like `verify`, this is a human-run command.

`okfit stale --format json` prints a `StaleEnvelope` (schema 1): `schema`,
`okfit_version`, `engine_version`, `producer`, `distribution`,
`okf_version`, `root`, `profile`, `as_of` (an ISO-8601 instant), `summary` (`concepts`, `stale`, `malformed`), `items` (`id`,
`stale_after`, `days_past`; `days_past` stays a number) and `malformed` (`id`, `stale_after` as written).

## okfit mv

`okfit mv <from> <to> [--root <dir>] [--config <file>] [--dry-run] [--format human|json]` moves one concept and rewrites every reference to it across the bundle. `<from>` resolves like any concept target. `<to>` is an absolute path, a cwd-relative path inside the bundle or a bundle-relative id (`.md` is added when missing; a leading `/` is the id spelling when the absolute reading falls outside the bundle). A `<to>` naming an existing bundle directory, or ending in `/`, moves the concept into that directory keeping its file name, as shell `mv` does. A `<to>` containing whitespace is refused. Rewritten kinds: body links and reference definitions, path-kind frontmatter fields, `x-okfit-supersedes` and Publication `x-okfit-renders[].path`; each keeps its spelling (rooted, bare, file-relative, `./`, dropped `.md`, fragments, quoting). The moved file's own outbound relative links are recomputed, including angle-bracketed body links whose path holds a space.

In a project with several bundles `mv` also rewrites the references to the moved concept that the other present, writable bundles hold. Those are named references (`kit:decisions/old.md`) in a body or a path field, and relative body links between sibling bundles, in concepts and in Markdown files that are not concepts. Each keeps its spelling, and an edited concept's body digest is re-recorded under its own bundle's config. A reference it cannot change never refuses the move. It is left as it was and listed with one of five reasons:

- `read-only`: its bundle is.
- `unreadable`: the bundle, a file, or a path the reference names cannot be read, so it may still refer to the old path.
- `outside-root`: no path under the reference's root names the new place.
- `symlinked`: a link stands at the file, or on the reference's way to the concept.
- `unrewritable`: its text cannot be located, or the new path cannot be written where it stands.

Bundles that are not mounted get one note on stderr that names them. What is neither rewritten nor listed: [okfit mv does not follow a relative path into another bundle from frontmatter](../limitations/mv-cross-bundle-references.md). That page also lists four smaller cases, such as a body link that reaches the concept through a directory link, wherever that link stands.

`mv` does not change the globs in `[overrides.<id>] files`. An override whose glob matched the old path and does not match
the new one stops applying to the concept, and `override-unmatched` reports it only when the glob then matches no file.

A file that changed since it was read, in any bundle `mv` read (a read-only one included), refuses the move
(`MoveError` `changed-during-read`, exit `64`, naming the files, another bundle's as `<path> (bundle
<name>)`) and nothing is written; run it again. Every file read is compared with the disk before the first
write, and each edited file once more just before its own. An edit saved between that last comparison and the
replacement is lost: the file system has no compare-and-replace. `mv` looks again for a file at the
destination before the first write (`destination-exists`, exit `64`) and just before the rename, and does not
replace one it finds.

The other bundles are written first, then the concept's own bundle, then the file is renamed. Nothing is rolled back. A refusal before anything was written is exit `64`. A failure after the first write, or a write or the rename that itself fails, is `MoveWriteError`, exit `3`, with one exception. A link found at a file `mv` is about to write is `write-refused`, exit `64`, even after other files were written (below). `MoveWriteError` is one line that names the file that failed, the files already written and one of two ways to finish. One is to run `okfit mv` again. The other, once the moved file's own links were recomputed for its new place, is to rename the file by hand, since a second run would recompute them from the old place and break them. A file that changed after the first write, or a file at the destination or a link at its directory that appeared by the time of the rename, fails the same way.

`mv` never writes through a link (#534). Every read and write of a file inside the bundle is confined to the bundle root. A move whose source is a link that stays inside the bundle (an alias), or that would have to rewrite one, is refused at plan time, a dry run included (`MoveError` `symlinked`, exit `64`, naming the files, nothing written). The one exception is an alias whose planned text is its target's own planned text (an alias beside its target): it is left a link and not written, and it reads through to the target's rewrite. A link swapped in after the plan at a referrer or at the moved file is `changed-during-read` when the comparison before the first write meets it, and `write-refused` (`MoveError`, exit `64`) when a write reaches it later. One at the destination directory is `write-refused` before the first write and `MoveWriteError` (exit `3`) at the check before the rename: remove the link first, then finish the move as the message says. For `write-refused` the first line of its detail is the refused file, the rest are the files already rewritten, one per line, and nothing is moved, since the rename is last. The files already rewritten stay rewritten; their links name the destination. The destination's directories are made one level at a time, each confined to the bundle root, before any file is written, so a link swapped in after the plan has nothing created through it. A link swapped in between two levels can have one empty directory made through it, and no file. A link swapped in between the kit's last check and its rename call can still redirect that one call. The final rename acts on both the source and the destination path and is confined only on the destination side (the directory check just before it). A parent of the source swapped for a link after the confined write of the moved file is the same class of race.

A move whose file is named by an alias (a link inside the bundle whose real path is the moved file) is refused at plan time, a dry run included (`MoveError` `aliased`, exit `64` as the other refusals, nothing written). The alias would be left pointing at nothing, with or without a link in it to rewrite. The message is one sentence, then one line per alias (its bundle-relative path, in order); remove or repoint each, then move the file.

A rewritten concept that a human had verified drifts by the ordinary rule: `mv` never writes `verified`, `x-okfit-integrity.verified` or `generated.at`, and the plan lists the concepts whose current human verification it voids. `mv` keeps a file's leading UTF-8 byte-order mark, and for a concept whose links it rewrites it re-records `x-okfit-integrity.generated.body` only when that digest matched the body before the move, so the next `sync` keeps `generated.at`. A concept whose digest was already stale, has no recorded `x-okfit-integrity.generated.body` (one that records only `generated.body_sha256` included) or is still on okfit's old key names (a legacy `integrity:` block) is re-linked but not re-recorded. The next `sync` then re-stamps its `generated.at`. A concept that carries both key spellings, has an old okfit key that `sync` cannot rename in place, or has an integrity block in a layout `mv` will not edit, is not re-recorded either. `sync` reports it as skipped (`legacy-key-conflict`, `legacy-key-unsupported`, `integrity-unsupported`) instead of re-stamping it. A concept whose `x-okfit-integrity` block has such a layout, and whose recorded digest matched before the move, is listed in the plan's `drifts`, even if no human had verified it. `--dry-run` prints the plan and writes nothing. `mv` never edits `index.md` or `log.md`; run `okfit sync` next to regenerate them and the generated stamps; the order for this repository is bundle edit, commit, `pnpm exec okfit sync`, commit the stamps. Each of these is exit `64` with nothing written:

- A destination that exists, contains whitespace or equals the source.
- A destination that lies outside the bundle (a `..` that climbs out or a symlinked directory that leads out included).
- A destination that is a reserved file: `index.md` or `log.md`, in any letter case. `Index.md` or `sub/LOG.md` are refused, since on a case-insensitive file system they are the file sync writes. So is a directory of the destination named that way, such as `index.md/x`. An existing `Index.md` concept is still an ordinary one and can be moved away.
- Moving the bundle's project file (`project.md`), which must stay at the bundle root.
- Any Markdown file in the bundle whose frontmatter is unclosed or cannot be parsed. It cannot be scanned, so a link to the moved file inside it would go stale. `okfit validate` names it; fix it first.
- A link that would need rewriting for this move and whose URL cannot be located. An unrelated link the locator cannot read does not block it.

`--format json` prints a `MoveEnvelope` (schema 1): `from`, `to`, `path`, `dry_run`, `edits` (`path`, `count`), `drifts`, and two keys about other bundles, each left out when it would be empty. They are `rewritten` (`bundle`, `path`, `count` and `drifts`, a boolean) and `left` (`bundle`, `reason`, and `path` and `reference` when they are known). A Markdown file that is not a concept (no frontmatter, or frontmatter with no `type`, such as a `README.md`) does not block a move. Its body links, and any path fields of a typeless frontmatter block, are rewritten like a concept's, and it is listed in `edits` only when it changes. `mv` rewrites `resource`, `sources[].resource`, `computation`, `executor.resource`, `attester.resource` and `superseded_by`. A rewritten file keeps the leading UTF-8 byte-order mark it had and never gains one. Why files are named for topics: [concept files are named for their topic](../decisions/topical-concept-names.md).

## okfit new

`okfit new <type> [--set name=value]... [--bundle <name>] [--root <dir>] [--config <file>] [--no-local] [--verbose] [--dry-run] [--format human|json]` makes one concept through its type's scaffold (the `scaffold` of that type in `okfit context`: the file pattern, the frontmatter, the body and the options `--set` fills). `--set` is repeated once per option; a name and a value are both required, a value may hold `=`, and a later `--set` of the same name replaces an earlier one. `<type>` must be a type the bundle's config declares; a type the config does not declare is exit `64` naming the declared ones. A type with no `[types.<Name>.scaffold]` of its own is made from the derived scaffold. That is `title`, `description`, every required key that is plain text, `status: draft`, the file `<directory>/{slug}.md`, and a body. The body is the title and the heading of each section the type's [shape](okfit-config-schema.md#typesnameshape) requires, in order, each left empty. The command takes no prompt: a missing required option is exit `64`.

The bundle is the one `--bundle` names (it must be present), else the project's own bundle, else the only
present one; with several present and none the project's own it is a usage error asking for `--bundle`. A
read-only bundle is refused (`BundleReadOnlyError`, exit `64`) unless `--dry-run`, which writes nothing in
any bundle.

The file is written whole or not at all, inside the bundle, with the kit's confined exclusive create (`AtomicFile.create`, after `AtomicFile.makeParents` for the directories above it). It is never written over an existing entry (a dangling link included), never through a link, never outside the bundle root. The plan checks the destination first, and a dry run reports the same refusals. Every refusal is exit `64` (a `NewError`, or `BundleReadOnlyError`), an error line on stderr (an error envelope on stdout with `--format json`), and no file written:

- A type the config does not declare.
- A scaffold that cannot be built or rendered:
  - A required option left out, or an option the scaffold does not take.
  - A value outside its `values`, or one that is not one line of text or holds a control, bidi or invisible character.
  - A `/` in a value placed in the file name unless its option is `kind = "path"`.
  - A file name that is absolute, climbs with `..`, holds a NUL or a Windows device name, or is `index.md` or `log.md` in any letter case.
- A link at the destination or in a directory above it (`symlinked` inside the bundle, `symlink-escape` out of it).
- A file already there.
- A path that cannot be made on this file system (`path-unusable`: a regular file stands where a directory is needed, or the path is longer than the file system allows).
- A file in the destination directory whose name differs from the new one only in letter case or Unicode form (`name-clash`, so `Use-Effect.md` beside `use-effect.md` and an NFD `café.md` beside an NFC one). Letter case is folded in full, as macOS does: `ς` is `σ` and `ß` is `ss`, but a dotless `ı` is not `i`. Every directory above the file is checked for a twin too.

A refusal the plan finds writes nothing at all, not a directory. A link or file swapped in after the plan is refused when the write reaches it, and no file is written, but directories made before that refusal stay. A file system failure that is none of these refusals (a directory okfit may not write, a file system with no hard links) is exit `3` with the platform error's own message, not `64`. Every command that refuses to write through a link does so with exit `64` (see [Exit codes](#exit-codes)). The kit publishes the file with a hard link, so the file system must support them. A link swapped in between the kit's last check and its write call can still redirect that one call.

The file is stamped by the clock and the config: with `[actors] agent` set, its `generated` block is `by` that actor and `at` the clock's time (`OKFIT_NOW` in tests); with none, there is no `generated` block. It never writes `verified`, `x-okfit-integrity` or an index entry. A scaffold that sets `verified`, `x-okfit-integrity`, `type` or `generated` in its frontmatter is refused when the config or the profile manifest is read, so `okfit init` refuses it too. Run `okfit sync` next to regenerate `index.md` and the stamps (bundle edit, commit, `pnpm exec okfit sync`, commit the stamps), and `okfit validate`. A key the type requires that the file lacks is listed as "still to add by hand" and in `pending`. That is a list or structured key, such as a Reference's `sources` or a Publication's `x-okfit-renders`, or a key the scaffold does not write. Until it is added `okfit validate` reports it missing. `--format json` prints a `NewEnvelope` (schema 1): `bundle`, `type`, `file` (bundle-relative), `path` (as shown from the working directory), `dry_run`, `pending`, `generated_by` (`null` with no agent), `exit_code` `0`. `okfit init` writes `project.md` through the `Project` scaffold the same way (the built-in template when the config declares none, or when the scaffold cannot be rendered, with a note on stderr). The plugin's authoring skill creates concepts with this command.

## okfit trust

`okfit trust [--yes] [--dry-run] [--track] [--foreign-owner] [--list] [--bundle <name>] [--root <dir>] [--config <file>] [--no-local] [--format human|json]` grants the working repository's profile code on this machine, in the per-user grants file (`<data dir>/profile-grants.json`). It is a person's command: an agent never runs it, and the plugin's guard denies it ([profile code also needs a grant](../decisions/profile-code-grants.md)). The project's own `[profiles] allow_code = true` must already be set; this never turns it on, and a project that has not set it is refused (exit `64`) with nothing written. The command resolves the repository under no grants, so nothing it reads is imported. It reads each held profile's manifest and code module as text and shows the bundle, the profile, the manifest and module paths, the digest it would pin and the size. Then it asks "Allow this repository's profile code to run on this machine?", with No chosen, so a bare Enter declines. The grant is `pinned` unless `--track` follows later edits instead. A pinned grant is of the digest of the manifest and the entry module it showed. Files the entry module imports are not checked, and the prompt and `--dry-run` say so. With `--track` the prompt and `--dry-run` say it covers every profile and rule module under the root now and later, whatever its code becomes. Only the user grants. When the run's audience is an agent (`--agent`, `OKFIT_AUDIENCE=agent`, or detected, in that order) every `okfit trust` that would record a grant is refused with exit `64` before anything is read, `--yes` and `--track` included. The words say only the user grants profile code and to give the user the command to run in their own terminal. `--list` and `--dry-run` stay allowed, and so does `okfit untrust` (it only removes privilege). A person who runs it from a shell an agent host was detected in says who they are with `--human` or `OKFIT_AUDIENCE=human`. The audience is the CLI's own one, so an agent with a shell can say it too. That is why this refusal is a second layer behind the plugin's guard and not a boundary. `--yes` grants without asking; without it and without a terminal the command asks nothing and exits `64` (`okfit trust asks before it grants and there is no terminal to ask in`), and an answer of no is exit `130`. `--dry-run` prints the plan and writes nothing, and `--list` prints every grant on the machine (root, mode, time, the uid a `--foreign-owner` grant accepts, and each pinned manifest with a short digest) and reads no repository. `--foreign-owner` accepts a repository whose files another user owns and records that user's id in the grant; two other owners are refused (`64`). A profile that lies outside the repository cannot be pinned and is left out of a pinned grant, listed under `skipped` with why: only `--track` covers it, and a track plan shows its paths relative to the repository, never absolute. When that leaves nothing to pin and nothing kept from an earlier grant, the command is refused (exit `64`, nothing written) and says so. Also listed under `skipped` is a profile that did not load (its manifest or module is refused). So is a bundle whose code a grant cannot lift (a checkout that is not `trusted`, a nested repository no checkout declares, a config above the repository). None of them is pinned, and `okfit trust` says "no profile or rule module ... needs a grant" only when nothing was left out. A bundle in an undeclared nested repository is held as `nested-repository` before the repository is granted, not as `ungranted`. When `OKFIT_TRUSTED_ROOTS` is set the command says so and records the grant all the same. Granting a root that already holds exactly this grant changes nothing (`unchanged`). A pinned grant on a root that already holds a pinned grant of the same owner is merged by manifest path. The profiles the run reviewed replace their earlier entries and every other earlier entry is kept unchanged (granting from a subdirectory does not drop the root's other profiles). The prompt, `--dry-run` and the envelope's `kept` list the entries kept. A change of mode (`--track` over a pinned grant, or the reverse) or of owner replaces the whole earlier grant, keeping none of it, and the prompt and the envelope's `replaces` (`{ reason, was, now }`, else `null`) say so.

`--format json` prints a `TrustEnvelope` (schema 1; a failure prints its own error envelope instead, as the other commands do):

- `schema`, `okfit_version`, `engine_version` and `distribution`.
- `command`: `trust` or `untrust`.
- `root`: the real path of the repository, `null` for a list.
- `action`: `recorded`, `unchanged`, `dry-run`, `nothing` when no profile needs a grant, `listed`, `removed`, `absent`, `pruned`.
- `mode`: `pinned`, `track` or `null`.
- `profiles`: `{ kind, bundle, name, manifest, module, digest, pinned, bytes }` for each profile the grant covers or would cover, `kind` `profile`. `pinned` is `false` for a profile outside the repository, which only a `--track` grant lists and whose digest no grant records. It also has each [module of the project's own markdown rules](okfit-config-schema.md#markdowncustom_rulesid), `kind` `markdown-rules`, with an empty `bundle`, its id as `name` and its path as both `manifest` and `module`.
- `skipped`: `{ bundle, because }`.
- `kept`: `{ manifest, module, digest }` for each entry of the root's earlier pinned grant that this one leaves as it was.
- `replaces`: `null`, or why the earlier grant is replaced whole.
- `grants`: the `--list` rows, `{ root, at, mode, owner, profiles: [{ manifest, module, digest }] }`.
- `removed`: roots an `untrust` took out.
- `exit_code`: `0`.

A root (`root`, a `grants` row's `root`, each of `removed`) is the exact stored path, with no character removed (the rule of an own-machine path a program reads back). JSON escapes a control character itself, so a root with an escape character in its name is still one JSON string and still one root. The human output cleans every path and writes each hidden or control character of a root as a visible marker (`<U+001B>`), so two roots that differ only by such a character read differently. Every other path is verbatim text a program can pass back to `okfit`; every sentence is one plain line.

Exit codes:

- `0` for a grant, a dry run, a list and `nothing`.
- `64` for a refusal about what was asked:
  - The project does not allow profile code.
  - There is no terminal and no `--yes`.
  - The audience is an agent.
  - There are two foreign owners.
  - `--track` is given together with `--foreign-owner`.
  - The repository's `.git` is a link or cannot be inspected, or there is any other hold a grant cannot lift: the message is the hold's own. A grant that, once written, would still leave the code held is taken back and refused the same way.
  - The grants file would pass its bounds of 1,024 grants, 64 profiles per grant or 256 KiB. The message says `okfit untrust --prune`.
- `3` when the grants file cannot be trusted: a link, not a regular file, another user's, writable by group or other, too large, not valid UTF-8 or malformed. It is never overwritten, and the message says what to do for that cause: move it aside or delete it. When the data directory is the problem, the message says to remove group and other write permission from that directory, or to replace it with a real directory when it is a link. A symlinked data directory makes every grant unusable, even one to a directory you own.
- `1` when another run holds the file's lock or the file could not be written. For a held lock the message names the lock file and says to remove it if no other okfit is running. A lock left by a run that is no longer running, or older than 15 minutes, is taken over.
- `130` when the user declines or interrupts.

## okfit untrust

`okfit untrust [--prune] [--all] [--bundle <name>] [--root <dir>] [--config <file>] [--no-local] [--format human|json]` takes a grant
back. With neither flag it removes the working repository's grant, so its profile code is held again (`absent` when it had
none, exit `0`); `--all` removes every grant on the machine and `--prune` the grants whose directory no longer exists. The two
together are exit `64`. It never grants anything, so the plugin's guard allows it. A grants file that cannot be trusted is exit `3`
and is not rewritten, and a lock held by another run is exit `1`. `--format json` prints the same `TrustEnvelope` with
`command` `untrust` and `action` `removed`, `absent` or `pruned`, `removed` listing the roots.

## okfit markdown import

`okfit markdown import <path>` reads one markdownlint or `markdownlint-cli2` options file and prints the `okfit.toml` tables that lint Markdown the same way: `[lint.markdown]`, `[markdown] files` and `exclude`, and one `[markdown.rules.<rule>]` for each rule with settings. It takes no other flag, resolves no config and writes nothing. It is the only place okfit reads a markdownlint file: linting never does.

- The file is parsed as data, by its extension: JSONC for `.json` and `.jsonc`, YAML for `.yaml` and `.yml`, and either for any other name. A `.js`, `.cjs`, `.mjs` or TypeScript config is a program: it is refused with exit `64` before it is read, and never run. A file that cannot be read, is over 1 MiB or holds no table is exit `3`; the message repeats none of its text.
- It is read as an options file of `markdownlint-cli2` when its name or one of its keys (`config`, `globs`, `ignores`, `customRules`, `overrides`, `markdownItPlugins`) says so, else as a rule object. A rule is found by its number or any of its names, in any case, and the last key to name it wins, as in markdownlint. With no `default` every rule is on.
- `no_invisible_characters`, which markdownlint does not have, is printed at okfit's own default, `warn`.
- Each pattern of `ignores` that may name a directory also leaves out what the directory holds, since `markdownlint-cli2` enters none of them.
- What has no equivalent is named in a comment, never guessed:
  - `extends`, `customRules` and `overrides` (the comment says how to write an override).
  - A key that is a tag (the comment lists the rules it stands for).
  - A rule okfit does not have.
  - A glob or a setting okfit's config refuses.
  - Every other key.
- Text from the file is untrusted. In a comment it is one line with no hidden character; in a value every control, line-break and hidden character is a TOML escape, so what a terminal shows is what the config says.

## okfit bundles

`okfit bundles [--fetch] [<name>...]` lists the checkouts the project declares
(`[checkouts.<name>]`, in the project config and in `okfit.local.toml`), and
`okfit bundles mount [<name>...]` and `okfit bundles update [<name>...]` act on them, and `okfit bundles submit` sends their edits back (below). The list, `mount` and `update` take
`--root`, `--config`, `--no-local` and `--format human|json`; there is no `--bundle` (they act on
checkouts, not bundles). Names filter the run to those checkouts; an unknown name is exit `64` and
lists the declared ones, and a name given twice runs once. `--fetch` exists on the list only: `mount`
and `update` always fetch what they need.

- **The list** changes nothing and runs no network command unless `--fetch` is given (and then only
  for a managed checkout that is present; a `kind = "path"` checkout is never fetched).
- **`mount`** makes each declared, managed checkout present: it clones a missing `kind = "clone"` and
  adds or initialises a missing `kind = "submodule"` (the new `.gitmodules` entry and gitlink are
  staged, never committed). A submodule that is already there stays at its pinned commit: `mount`
  never moves a pin. A clone gets a `.git/info/exclude` entry in the project's repository.
- **`update`** fast-forwards each managed checkout to the remote branch it follows (the declared
  `branch`, else the remote's default). For a submodule the new commit is staged as the new pin and
  never committed.
- **Local work is never discarded.** A checkout that is dirty, ahead, diverged, on another branch, detached, wired to another remote, in the middle of a git operation, or whose own git config okfit cannot vouch for is skipped with its reason. A skip is a note, never an error. A repository that is already at a submodule's path and not initialised as one (`not-initialized`) is skipped too: a repository is never adopted. At a registered path `mount` never runs `submodule update --init` over it (run `git submodule init -- <path>` yourself); at a path the project does not register, `mount` and `update` never run `submodule add` over it (run `git submodule add <url> <path>` yourself). A submodule `update`, or a `mount` that would add or initialise one, also skips while the project's own repository is mid-merge, mid-rebase, mid-cherry-pick, mid-revert or mid-bisect (a paused multi-commit sequence included), or the gitlink is in conflict. The reason is `in-progress`, and the skip comes before anything is fetched or changed. In the project's own repository okfit runs no `git status` (or anything else that descends into a nested repository). The origin is compared as written in the checkout's config, so a global `url.<base>.insteadOf` rewrite or a credential helper works for `mount` and `update`, and a relative `.gitmodules` URL (`../sub.git`) is resolved as git does, against the project's default remote. No command runs `reset`, `clean`, `stash`, a forced checkout, `commit` or `push`.
- **Only `kind = "submodule"` or `"clone"` is managed.** A `kind = "path"` checkout (or none) is
  reported and never written to, and `mount` and `update` say `not managed by okfit`.
- **Every path is placed first** by the bundle set's resolver: a checkout whose path goes through a
  link stored in another checkout that leaves it is `invalid` and gets no git command at all, read or
  write. A `kind = "submodule"` declared in `okfit.local.toml`, or one outside the project root, is a
  config error (exit `64`) for `mount` and `update`; the list reports it as an `invalid` row. A `mount`
  or `update` that meets an `invalid` row in scope (named or not) still processes every other checkout,
  prints the row, then exits `64` with one stderr line, `error: <n> checkout(s) cannot be mounted as
  declared: <names>; fix the config (see the invalid rows above)`, and `config_error` in the JSON
  envelope. The list is `0` with invalid rows, but a list that NAMES an invalid checkout exits `64` the same way
  (`error: <n> checkout(s) cannot be used as declared: <names>; …`).

Human output is one block per checkout, in declaration order. It starts with a line naming the checkout (name, repository, path, kind, access, `(private)` when the config marks it so, `(local config)` when declared there, `(not managed by okfit)`). Then come indented lines for its state in words, anything else git said, the bundles the checkout contributes (one that is private in a checkout that is not says so beside its state) and its `purpose`. In JSON a private checkout, and each private bundle in its `bundles`, carries `private: true`; the key is absent otherwise. After `mount` and `update` each block starts with an outcome line (`mounted shared (added)`, `cloned private`, `updated shared (fast-forwarded)`, `updated shared (pin moved; staged, not committed)`, `unchanged shared`, `skipped private: <reason>`, `unavailable private: <git's line>`, `failed private: <error>`). A project that declares no checkout prints `no checkouts declared` and exits `0`. Text that came from config, git or the checkout (names, paths, `detail`, dirty paths) is drawn on one line with escape sequences removed. A dirty path, nested submodule path, config key or branch name is cut at 80 characters with an ellipsis in text (JSON carries it whole).

The state line, in the order its parts come:

- `present`.
- Where the checkout is when that is not "on the branch it follows": `on branch side (follows main)`, or `detached at <first 7 of HEAD>` for a clone, and for a submodule only when it has no pin. A submodule detached at its pin says nothing, and one off it says `HEAD is not on the pinned commit`.
- How it compares with the remote branch: `up to date with origin/main`, `3 behind origin/main`, `2 ahead of origin/main`, `2 ahead, 1 behind origin/main (diverged)`, `pinned commit is behind origin/main by 1` for a submodule on its pin, `origin/main not fetched yet`, `cannot compare with origin/main`.
- `new pin staged, not committed`, when a submodule's new gitlink is staged in the project's repository and not committed.
- `uncommitted changes: a.md, b.md, and 2 more`.
- `rebase in progress` (or another operation).

**A comparison says `as last fetched` unless THIS command fetched the checkout**: the list with `--fetch` when the fetch worked, a checkout `mount` or `update` fast-forwarded, left unchanged or skipped after fetching (`ahead`, `diverged`), or one `mount` just cloned or added. `mount` of a submodule that is already initialised fetches nothing, and `update` skips a dirty, detached or other-branch checkout before it fetches, so their counts are as last fetched. A `--fetch` the remote refused adds the line `could not reach the remote: <git's line> (counts are as last fetched)` and never changes the exit code.

After a `mount` or `update` the set is resolved again and each checkout is read again (no network), so the state and the `bundles` shown are what is on disk now. The outcome (and whether it fetched) is the write's own. A row that is `unavailable` or failed keeps the state the write reported. **When the set cannot be resolved again** (the new checkouts make a set that cannot exist, for example two mounted repositories that each hold a bundle named `plan`) the write is never hidden. The outcome and state of every checkout print from the write's own reports (no `bundles:` line, as it cannot be known). Stderr gets `error: <the set error>`, a `hint:`, and `the checkouts above were changed on disk; fix the config and run okfit bundles again`; exit `64`. The hint names the checkouts (or this project's own bundle) that each hold the clashing bundle and what to narrow (`checkouts alpha and beta each hold a bundle named "plan"; set bundles = [...] on one of them to take only the bundles you want`). The list (and every later run) then fails with the same error and hint, as the bundle set always has for a duplicate name. `bundles add` prints its `added` line and the mount's outcome the same way.

A git failure on one checkout (a fetch that fails as a git error, not a refusal) is said in the text list too: `failed <name>: <git's line>` above its row, as `mount` and `update` say it; the exit code is `1`. A checkout with no commit reads `present, no commits yet`. A managed one whose own git config stopped okfit from running git there reads `present, git state not read`. A `path` checkout is the user's own, so its git config is never remarked on. `update` of a checkout that is not mounted (nothing there, an empty directory, or a submodule registered and not initialised) prints `skipped <name>: not mounted (run okfit bundles mount <name>)` (reason `not-mounted`, exit `0`). A directory of other things still reads `the directory exists but is not a git repository`. A regular file or FIFO at the path reads `a file is in the way at <path>` (state `unmanaged-directory`, `file_in_the_way: true`). `mount` skips it the same way (reason `not-a-repository`, exit `0`) before any clone or submodule command runs. In the text output `failed <name>:` carries git's own `fatal:`, `error:`, `remote:` and `ssh:` lines. The command line is left out, and a `fatal:` inside a path on it is not git's. The joined lines, or with none of those the text, are cut at 300 code points. `--format json` keeps the whole text in `error`.

A checkout named like a subcommand (`add`, `mount`, `settle`, `submit`, `update`) is addressed after `--`: `okfit bundles --
mount` lists the checkout `mount`, and `okfit bundles update -- mount` updates it. `bundles add` refuses those
five names for a new checkout (use `--name`).

A checkout whose path equals the project's own bundle directory (a repository that is the bundle) is legal. The checkout's access narrows that bundle's access to the checkout's own, `read` by default, so declare `access = "read-write"` on the checkout when the bundle is to stay writable.

`--format json` prints `BundlesEnvelope` (schema 1; its fields are `BundlesCheckout` in `@okfit/engine`'s `render/bundles.ts`). Its keys are:

- `command` (`bundles`, `bundles mount` or `bundles update`) and `project_root`.
- `checkouts`: each has `name`, `repo`, `path`, `kind`, `managed`, `access`, `declared_in`, `state` and `bundles`. Its optional keys are `action`, `reason`, `detail`, `error`, `git`, `resolved_path`, `leftover_module`, `file_in_the_way`, `worktree_elsewhere`, `bundles_problem` (why a mounted repository's own `okfit.toml` could not be read), `no_bundles` (why a present repository gives no bundle although nothing went wrong; the text list prints it as `bundles: none: <reason>`), `purpose` and `url_set`.
- `set_error` (only when the set could not be resolved again after the write: the message).
- `config_error` (only when `mount` or `update` met an `invalid` row).
- `exit_code`.

`git.not_initialized: true` marks a repository at an uninitialised submodule's path (the list adds `mount will skip it`). In `git`, `fetched_now: true` says this command fetched the checkout (absent: the counts are as last fetched), `fetch_problem` is the remote's refusal of a `--fetch`, and `pin.staged: true` a new pin staged and not committed. A project with no checkout prints `checkouts: []`. The exit code is the envelope's `exit_code`:

- `0`, including when a checkout is `unavailable` or skipped.
- `1` when any checkout has an `error` (a git failure on that checkout; the others still ran).
- `64` for an unknown name, a config error, a `set_error`, an `invalid` row in scope of `mount` or `update`, or an `invalid` row the list named. It wins over a `1`, and every row still prints. Under `--format json` it is an error envelope, except for `set_error`, which keeps the envelope of the write.
- `1` also when git cannot be asked about the project's own repository at all (git missing, an unreadable repository). The engine's `ProjectGitError` carries exit code `1`, so it is reported on stderr as `error: <git's message>` and, under `--format json`, as an error envelope with `exit_code` `1`.

The JSON error envelope's `exit_code` is `1`, `3` or `64`.

### okfit bundles add

`okfit bundles add <repo> [--name <n>] [--path <p>] [--kind submodule|clone] [--url <fetch-url>] [--branch <b>] [--bundles a,b] [--access read|read-write] [--purpose <text>] [--local] [--no-mount]` declares a checkout and mounts it. It takes `--root`, `--config` and `--format human|json`. It has no `--no-local`: `--local` is declared without a negated form, so `--no-local` is an unrecognised flag (exit `64`, named in the error, in human and `--format json` alike). That is because everywhere else `--no-local` means "ignore the local file" and `add` always reads it.

- **`<repo>`** is the repository's identity as the config's `repo` key reads it: `owner/name`,
  `host/owner/name`, or an https, ssh or scp URL. A local path or a `file://` URL names no repository
  (exit `64`): give the identity as `<repo>` and where to fetch from with `--url`.
- **Defaults.** `--name` is the last segment of the identity, lower-cased. It must satisfy the checkout name pattern, else exit `64` asking for `--name`; `add`, `mount`, `settle`, `submit` and `update` are refused because they are subcommands. `--kind` is `submodule`, or `clone` with `--local`. `--path` is `bundles/<name>`, relative to the config file. `--bundles` is a comma-separated list; `--access` is omitted.
- **Where it writes.** The project config file discovery found (or `--config`); with `--local` the git-ignored `okfit.local.toml` beside it (`localConfigPath`), created when absent with only the new table. That exact file is made git-ignored. When the repository does not already ignore it, its project-relative path is added to the project's `.gitignore` as an anchored entry, once. A `--config x/custom.toml` puts the file at `x/custom.local.toml`, which the standard names do not cover. A standard name, `okfit.local.toml`, `.okfit.local.toml` or `.config/okfit.local.toml`, gets the three standard entries as `okfit init` writes them. Outside a git repository no `.gitignore` is created. If git already tracks the local file the table is still written and the `config-local-tracked` warning is printed on stderr. With no project config it is exit `64` (run `okfit init` first): `add` never creates a project config.
- **The edit** keeps every other byte of the file (comments, key order, blank lines, a byte order mark, the file's own newline). The `[checkouts.<name>]` table goes after the last existing `[checkouts...]` table, else at the end, one blank line apart, its keys in the order `repo`, `url`, `path`, `kind`, `branch`, `bundles`, `access`, `purpose` (values rendered by the kit's TOML writer). Comments directly under the last key of the last `[checkouts...]` table stay with it (the new table follows them); comments after a blank line belong to what follows; a following header is never glued to the new table. The write is atomic and confined to the config file's own directory. A config FILE that is a symbolic link is exit `64` (`<config> is a symbolic link; okfit does not write through links: edit the file it points to, or pass --config <that file>`) and nothing is written. A symbolic link on a directory ABOVE the file is followed (a link the consumer holds is followed everywhere in okfit), so the table lands in the real file behind it. A file whose layout cannot take the table (an inline `checkouts = { ... }`) or that is not TOML is exit `64`.
- **One edit at a time, one lock per project.** The validation, the read, the splice and the write all run under ONE lock file beside the PROJECT config, `<project config file name>.okfit-lock`, whichever of the two files is being written. The validation is the config read again under the lock, the duplicate-name check over both files and the placement rules. The lock is the kit's `AtomicFile.update`: exclusive create of an empty file, removed on success, failure and interruption. A held lock is retried for about two seconds, then exit `1`: `another okfit process is editing <config> (lock <lock file>); if none is running, delete the lock file`. The lock records no process or time. okfit never removes a lock itself: it cannot tell a dead holder from a slow one, and a wrong guess loses a write. A lock path that is a directory or a link reads the same way (the exclusive create fails on it). Two simultaneous adds never lose a table, and the same name added to the project file and the local file at once lands in exactly one of them (the other is refused as already declared). A leftover lock is not a config name, so discovery and `okfit validate` ignore it. A file that changed between the read and the rename is exit `1` and nothing is written. A project config that was deleted after it was found is exit `1` (`<config> no longer exists; nothing was written`) and is never created; the local file is created when absent. A config that cannot be read or written (read-only, an unwritable directory, a directory in the file's place) is exit `1` in one sentence (`cannot write <config>: permission denied ...`), never a raw platform error. A config that cannot be read at all during config resolution is exit `3` with the same one-line report `okfit validate` prints. A schema refusal of a value names its flag (`--branch: ...`).
- **Credentials.** A `--url` (or `<repo>`) that carries a credential is refused for the PROJECT config, exit `64`: use `--local`, an ssh URL, or git's credential helper. The value is committed, and for a submodule copied into `.gitmodules`; the message never echoes it. A credential is a password, a query, a fragment, or a user on any scheme but the ssh family `ssh`, `git+ssh`, `ssh+git`: there it is a login name. A bare https `user@` with no password counts. With `--local` a credential is allowed and stderr says `the local config now holds a credential; keep <local file> out of version control`. An scp address and an ssh URL with a user and no password are not credentials.
- **Validate, then write, then mount.** Before any byte is written the declaration is checked against the config schema and against the engine's own per-checkout rules over the set it would make. The rules refuse a name already declared in either file and a submodule in the local file. They refuse a path under `.git`, inside or around another checkout, or strictly inside a bundle the project holds. They refuse a submodule outside the project or in a project that is no work tree, and a clone that is or contains the project root. Each is exit `64` with both files byte-identical. Then the mount runs for that one checkout (`bundles mount <name>`), unless `--no-mount`.
- **Output.** `added checkout <name> to <config path relative to cwd>`, then the `bundles mount`
  output. A mount that did not finish leaves the declaration in place and says so: `the checkout is
  declared; run okfit bundles mount <name> when the repository is reachable` after `unavailable`, `the
  checkout is declared; it was not changed (<reason>)` after a skip, `the checkout is declared; the mount
  failed, see above` after a git failure, and nothing after a fast-forward. The exit code is the mount's
  (`0` including `unavailable` or skipped; `1` for a git failure). A typed failure of the mount step under
  `--format json` is one `BundlesAddEnvelope` with `added` and `error`.
- **`--format json`** prints one document (`BundlesAddEnvelope`, in `@okfit/cli`): `schema` (1),
  `command` (`bundles add`), `added` (`name`, `config_path` absolute, `local`), `mount` (the
  `BundlesEnvelope` of the mount, `null` with `--no-mount`) and `exit_code`.

### okfit bundles submit

`okfit bundles submit [<name>...] --topic <slug> --title <text> [--body <text>] [--check] [--confirm-removed] [--root <dir>] [--config <file>] [--no-local] [--format human|json]` sends the finished edits of writable, mounted checkouts to their knowledge repositories: one pull request per checkout, or a direct push when the repository's `[contribute]` says `flow = "push"`. The change is built off to the side (a temporary worktree), so the checkout is never reset or left half-moved. Afterwards the checkout holds the submitted change as one local commit on `okf/local` (a pull request) or a fast-forward (a push), only when it still holds exactly the edits that were submitted. For a push it must also sit on the followed branch or detached, behind the pushed commit. Otherwise it is left as it is and the outcome says so. With no names it acts on every checkout that has edits and skips one that is not a candidate (invalid, not present, unmanaged, read-only); an unknown name is exit `64`. There is no token flag and no flag that lets a push reach a local repository.

Only changed files under the root of a bundle the consumer may write are carried, read with rename detection off so each side of a rename counts on its own. Any other changed path (the knowledge repository's root `okfit.toml`, its workflows, scripts or README, a bundle the consumer narrowed to `read`, a link out of its bundle) is left in place and named, and never fails the submit. With nothing carried left, or a replay that changes only generated files, the outcome is `nothing-to-submit`. The checkout is not moved when the move would destroy anything it did not carry. That is a tracked change to any other path, or anything the filesystem finds (case and Unicode folding included) where the submitted commit writes, that `HEAD` does not track under that exact name. An untracked file the move does not write is kept through it.

- **Requests.** `--topic` (a kebab-case slug of at most 60 characters: lower-case letters and digits joined by single hyphens) and `--title` (the commit subject and pull request title) are required unless `--check`. A missing one, or a `--topic` that is not a slug (checked whenever it is given), is a usage error, exit `64`, before any checkout is read. `--body` is the pull request body. A submit that updates a marked pull request (`updated`, below) applies `--title` to the new commit and to the pull request, and ignores `--body`: the body stays as it is. A submit with nothing to push sends no title.
- **`--confirm-removed`** is the user's answer to a `change-incomplete` refusal (below): the changes it lists may leave the pull request. It covers the whole list, and a file lost since the refusal was read, so the outcome names every one. Without such a file it changes nothing. An agent asks the user first and never adds it as a retry.
- **`--check`** runs the local checks only (no network, no token, nothing written, the in-flight record read but not
  refreshed) and says what a submit would do: `<name>: would submit <n> file(s)`.
  In check mode a would-submit outcome has no `pr` and no `branch`, so a caller tells check mode from a real submit
  by `branch`.
- **The token** is `GH_TOKEN`, then `GITHUB_TOKEN`, then `gh auth token`; none is a refusal (`no-token`). It is held
  as a redacted value and never printed.
- **Outcomes**, one per checkout:
  - `submitted`: the pull request opened, or the push made; `waiting_on_approval` when a changed path matches `needs_approval` and the pull request waits for a review.
  - `already-open`: an in-flight change with the same topic has its pull request open.
  - `held`: one change is in flight at a time, and the checkout waits behind `pr`, or a pull request sharing a path.
  - `nothing-to-submit` and `refused`.
  - `conflict`: the replay conflicts with the remote, `paths` names the files, or the push raced.
  - `invalid`: the edited tree fails validation after its index and log files are regenerated; `message` and `paths` say where.
  - `failed`: a git or GitHub step failed; `code` is the step.
- **Refusal `code`s** (every refusal is a refused request):
  - `read-only`, `unmanaged`, `not-present` and `invalid` (the checkout's state).
  - `no-contribute` and `invalid-contribute`: the repository's `[contribute]` is absent or does not decode, its branch pattern lacks `{topic}`, or a `needs_approval` glob does not compile.
  - `untrusted-config`: the checkout's own git config sets keys okfit will not run git under.
  - `signing-not-set-up`: commits must be signed and the user's signing setup is not usable.
  - `no-token` and `invalid-topic`.
  - `rules-mismatch`: the live branch rules disagree with the `[contribute]` choice.
  - `origin-mismatch`: `origin` is not the declared repository.
  - `mid-operation`: a merge, rebase or similar is in progress.
  - `not-github`: a pull request needs github.com; use `flow = "push"`.
  - `needs-approval`: a push cannot wait for a review.
  - `local-remote`: `origin` is a local path or a `file://` URL, whose own hooks a push would run.
  - `checkout-moved`: the checkout left `okf/local`, its in-flight local commit is gone, or, off `okf/local`, `HEAD` holds commits beyond `origin/<followed>`, so moving it would lose work.
- **Output.** Human: one line per checkout, `alpha: submitted #12 https://github.com/o/kb/pull/12`, `alpha:
  already open as #12`, `alpha: held behind #12 (one change in flight at a time; submit again once it is merged)`,
  `alpha: nothing to submit`, `alpha: refused (<code>): <message>`, `alpha: conflict in <paths>`, `alpha: conflict: the remote branch moved while
  okfit pushed, so nothing was pushed; submit again later` (the push raced), `alpha: invalid:
  <n> error(s) in <bundles>: <first finding>`, `alpha: failed (<step>): <message>`, `alpha: pushed <sha> to
  <branch> (<n> file(s))`. A submit that left the checkout as it is ends its line with `(checkout left as it is)`, and
  when paths outside the bundles kept it there, `(checkout left as it is: moving it would change <paths>; <what to
  do>)`; a `submitted` or `nothing-to-submit` line with paths left behind ends with `; left in place (outside the
  bundles okfit may write): <paths>`.
  Every value from git, GitHub or a file is cut to one line.
- **`--format json`** prints one document: `schema` (`"okfit.bundles.submit/1"`) and `outcomes`, one object per checkout. Each has:
  - `checkout`, and `path`: the checkout's directory relative to the project root, POSIX, `.` for the root itself.
  - `outcome`: `submitted`, `already-open`, `held`, `nothing-to-submit`, `refused`, `conflict`, `invalid`, `failed`.

  Where the outcome has them, it also has:
  - `pr`: `number`, and `url` for a pull request opened; `held` and `already-open` carry the number only.
  - `branch`, `message`, `paths` and `waiting_on_approval`.
  - `code`: the refusal code, or the failed step.
  - `pushed`: the commit a push-flow submit pushed.
  - `checkout_moved`, on a submit that ran, not a `--check`: whether the checkout now holds the change as a commit.
  - `not_carried`, on `submitted` and `nothing-to-submit`: the changed paths left in place outside every bundle okfit may write, present only when there are some.
  - On a submit those paths kept in place, `checkout_kept_by` (the paths) and `remediation` (the submitted edits are still working changes; discard them once the change is merged).
  - `overwritten_generated`: the generated `index.md` and `log.md` files whose local content a move replaced with the regenerated ones. The human line adds `; local generated files replaced by the regenerated ones: <paths>`.
  - On a `nothing-to-submit` whose edits the followed branch already holds, `already_on` (`branch`, `paths`) and `remediation` (discard them; the human line says the same in parentheses).

  An `already-open` or `nothing-to-submit` whose own entry settle marked `needs-resolution` has a `remediation` too, which the human line adds in parentheses. It says to edit the files and submit the topic again, and to look first at the patches saved under `okfit-settle/`. It says to put back what the files lack with `okfit bundles settle <checkout> --restore <topic>`, or, as the user's call, to give the change up with `okfit bundles settle <checkout> --drop <topic>`. A failure that is not an outcome (an unknown name, the usage errors, a config that cannot be read) prints the error envelope instead.
- **Exit codes.** `0` when every checkout is `submitted`, `already-open`, `held` or `nothing-to-submit`; `1` for a
  `conflict`, `invalid` or `failed` checkout; `64` for a refused one, which wins over `1`; `3` for a config that
  cannot be read.

### okfit bundles settle

`okfit bundles settle [<name>...] [--check] [--remote-only] [--drop <topic|'#n'>]... [--restore <topic>] [--format json] [--root <dir>] [--config <file>] [--no-local]` brings the pull requests okfit opened for writable checkouts up to date. A merged one is landed into the checkout, and a closed one is withdrawn (its change saved as a patch under the checkout's git directory, `okfit-settle/`). A run that finds the same patch there already, byte for byte, does not write it again. A conflict or a failed required check is repaired or marked `needs-resolution`, and an auto-merge that was dropped is asked for again. Only managed, present, `read-write` checkouts with something in flight are settled; a checkout with nothing in flight makes no network call. The GitHub token comes from `GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`, never a flag. `submit` runs the same step first.

- **Modes.** The default is a foreground run, which does everything. `--remote-only` (the background monitor's mode) never changes the checkout's files, index, `HEAD` or branches, but for the `okfit-submit/<topic>` branch and temporary worktree a killed run left. It removes those when it can tell they are okfit's and sees no edit of a person's beside okfit's commit there. What needs the checkout is reported `needs-foreground`. `--check` reads only: no push, no merge request, nothing written. `--check` with `--remote-only` is a usage error (`64`). `--drop <topic>` (repeatable) forgets an in-flight entry of the one named checkout and leaves its pull request open; it is foreground only and needs exactly one checkout, else `64`. An entry whose topic is not a topic is named `#<n>`, its position from 1 as a report shows it; quote it (`--drop '#2'`), since an unquoted `#` starts a shell comment. `--drop` also takes the topic (or the `#<n>` its row shows) of a commit an earlier update left in the checkout with no entry any more. Its change is saved as a patch and the commit is taken out of the checkout. Until every such commit is named in one run, settle does not move the checkout.
- **`--restore <topic>`** puts back into the working files what the pull request of that marked entry changes and they lack: the files a `change-incomplete` refusal of `submit` lists. It is foreground only and needs exactly one checkout, else `64` (`restore-needs-foreground`, `restore-needs-one-checkout`). The change is merged into each file as it is, so no edit is overwritten, and the edits of those files are saved as a patch first. A clash gets conflict markers, listed in `conflicted`. The other entries are settled as always, and nothing else is done for this one. A topic with no entry, and an entry that is not marked or whose change is a local commit, is a `failed` row with `operation` `restore`.
- **A stopped move is finished first.** When an earlier run stopped after it took working edits out of the checkout, a foreground run puts them back before anything else, with no token and no network, and lists the files in `put_back`. An edit made since stays. What cannot go back is in `unapplied`, and its backup in `saved`, once. When the backup is gone, a new one is written first. The other modes report `needs-foreground` with action `finish` and change nothing.
- **Lock.** A checkout is settled under a lock in its git directory. The CLI gives the engine this process's id and a probe (`process.kill(pid, 0)`: `EPERM` is running, `ESRCH` is gone), so a lock whose holder died is taken over at once, for `settle` and `submit` alike. A lock held by a running process is `busy`.
- **Outcomes**, one per in-flight entry:
  - `landed`, `repaired` and `requeued`.
  - `waiting` (`on`: `queue`, `checks`, `approval`).
  - `needs-resolution` (`reason`, `paths`, and a failed `check`).
  - `withdrawn` (`patch`), `needs-foreground` (`action`) and `failed` (`operation`).
  - `dropped`. It has `patch` when one was saved. It has `unsaved`: `true`, only when the entry had a commit and none of its commits could be read, so nothing was saved. It has `from`, only when the patch was read from a commit nothing shows okfit made: that commit's id.
  - `restored` (`paths`, the files written, empty when nothing was missing; `conflicted`, the ones of them that hold markers).

  A commit left in the checkout with no entry has a row of its own after the entries', with `pr` `0`. A checkout is `settled`, `busy` or `refused` (`code`).
- **Output.** Human: one line per outcome, `kb: landed fix-a (#12): ...`. A `needs-resolution` entry adds the reason and the files. An outcome whose `next` (below) asks for a step adds it as `next: <command>`: `submit` is `okfit bundles submit <checkout> --topic <topic> --title "<text>"`, `drop` is `okfit bundles settle <checkout> --drop <topic>` (`'#<n>'` for an entry whose topic is not a topic), `settle` is `okfit bundles settle <checkout>`. A command several outcomes share is printed once per checkout, under the last of them. Commits left behind by earlier updates, invalid entries and entries whose local commit is not trusted share one `--drop` command that names them all, since settle moves the checkout off none of them while another stays. Their rows come before the others, whose own commands may be refused until then (the JSON keeps the record's order). An unfinished entry's command names all of those and the entry, since it can be dropped only with them; dropping the others first may be enough for its move to finish. A failed finishing move names its real failed step, and its unfinished entry's `next` is `drop`. Pin drift names `okfit bundles update <checkout>`. Patches this run saved are listed with how to take one back (`git apply` from the checkout, then delete the file). `backups left behind` lists files that may hold edits that are not in the checkout, with no command, since some of those edits may be back already; okfit never deletes them. A backup made while a topic's conflict was resolved is listed with `for <topic>` after its path. A foreground run lists a backup whose move stopped also when nothing is in flight. An edit okfit could not confirm in the working tree is `saved, check it`. With nothing in flight and nothing to list it prints `nothing in flight`. Diagnostic text (a failed step's message, a refusal's message) goes to stderr only. Everything printed from the in-flight record is okfit's own text or a validated value: a reason only when it is one of okfit's fixed reasons, a topic only when it is a topic, paths relative to the checkout.
- **`--format json`** prints `{ "schema": "okfit.bundles.settle/1", "checkouts": [...] }`. Each checkout has `checkout` and `status`. A settled one also has `outcomes` (each `status` the kebab-case word, `topic`, `pr`, `next`, and its own keys), `behind`, `pin_drift`, `on_followed`, `conflicted`, `saved`, `unapplied`, `leftover`, `overwritten_generated`, and `put_back` when a stopped run's edits were put back. No free-form message is in the document. `next` is one fixed word okfit decides:
  - `submit`: fix the files and submit the same topic, which updates the pull request. It is only for an entry settle marked for a conflict, a failed required check, a rebuild that does not validate, or edits that no longer apply on the followed branch; and after a restore.
  - `drop`: no submit can fix it. That is a cap, a commit okfit did not push, a pull request that is not okfit's, no recorded commit, an unfinished update move or an invalid entry. It is also an entry whose local commit is neither in the checkout nor one okfit made for it, and a commit in the checkout whose entry is gone.
  - `settle`: run a foreground settle.
  - `none`.
- **Exit codes.** `0` for landed, repaired, requeued, waiting, withdrawn, needs-foreground, dropped, restored, busy and nothing in flight. `1` for `needs-resolution` or a failed step (a `--drop` or `--restore` that matched nothing included); `64` for a refusal, which wins over `1`; `3` for a config that cannot be read.

`okfit bundles submit` also reports what settle added:

- `updated`: a marked pull request updated. It has:
  - `pr`, `branch`, `paths` and `checkout_moved`. When the checkout was left as it is the next `okfit bundles settle <checkout>` finishes it, except after a conflict was resolved, where the submitted edits stay working changes until the pull request is merged.
  - `title_kept`: `true`, only when GitHub did not confirm the pull request's new title, which the pushed commit has and which changes no exit code.
  - `removed`, only under `--confirm-removed`: every file whose change left the pull request, which the human line names too.
  - `remediation`: what to do about either, as the human line says.
- A `held` that names `resolve_topic` when the change waits behind a `needs-resolution` entry.
- The refusal codes `busy`, `unsettled`, `unresolved-conflict`, `change-incomplete`, `foreign-commit`, `in-merge-queue` and `pull-request-not-open` (all `64`).

`submit --check` is refused `unsettled` while an update's move is unfinished, or while the edits of a stopped move are still set aside. A plain `submit` finishes that move in its own settle step first, and is refused only when that step could not. Both are refused `unsettled` while the checkout holds a commit whose entry is gone. When the settle step a submit runs first did something to the checkout, the outcome carries `settled` in JSON. That is `landed` and `withdrawn`, each `topic` and `pr`, a withdrawn one's `patch`; `saved`, `unapplied`, `leftover`, `conflicted`, each checked and placed as settle's own. The human output prints settle's lines for them under the submit line. Nothing is added when it did nothing. `settled.overwritten_generated`, present only when it names something, lists the generated files whose local content the settle step's move replaced. `settled.outside`, present only when it names something, lists the conflict paths the submit stopped waiting for because a link in a directory above leads them out of the checkout. The human output says so on a line of its own. Such a path is dropped only when git does not track it and no `needs-resolution` entry names it; otherwise the submit is refused `unresolved-conflict` and asks for the directory to be put back. `settled.put_back`, present only when it names something, lists the files a stopped run's edits were put back into.

`change-incomplete` is for a marked pull request whose change is working edits, with no local commit. The files lack a part of what the pull request changes, so an update would take it out of it. Nothing is pushed and no file is touched. The message lists the files, and says that either the edits were lost or the followed branch's version, or an earlier one of the change, was kept on purpose. It asks to check the list with the user, and prints two commands: `okfit bundles settle <checkout> --restore <topic>`, and the same submit with `--confirm-removed`. Both work as printed: a title or a name a shell would split is quoted. How a file is judged is in [the settle Decision](../decisions/bundles-settle-flow.md).

## Config discovery

With no `--config` flag, `okfit` resolves config tier by tier:

1. The project tier checks each directory from `--root` up to the root of the repository that holds it (the nearest directory with a `.git` entry; outside a repository, up to the filesystem root). It looks for `.okfit.toml`, then `okfit.toml`, then `.config/okfit.toml`, and the first file found wins.
2. The XDG tier (`$XDG_CONFIG_HOME/okfit/config.toml`, `$XDG_CONFIG_DIRS`).
3. The native tier (`~/.config/okfit/config.toml` or the platform-native directory).
4. The system tier (`/etc/okfit/config.toml` on Linux and macOS, nothing on Windows).

`--config <file>` bypasses discovery entirely; a path that does not exist is a hard failure, exit `3` (the Config discovery section of `packages/cli/README.md`).

## Exit codes

| Code | Meaning |
| --- | --- |
| `130` | Interrupted (Ctrl-C), or the user declined the question `okfit trust` asks |
| `64` | Usage error, or a refused request: okfit could read what it needed and declines to do what was asked |
| `3` | Infrastructure failure: a file, the config or git could not be read or written; for `okfit trust` and `okfit untrust`, a grants file that cannot be trusted |
| `2` | One or more conformance errors |
| `1` | One or more lint or profile errors; for `okfit bundles`, a git failure on a checkout (an invalid checkout is `64`); for `okfit bundles submit`, a conflict, an invalid edited tree or a failed step; for `okfit lint` and `okfit validate` with `--require-secrets`, a bundle that was not checked for secrets |
| `0` | Otherwise |

A command that refuses a write exits `64`, and one that could not read or write exits `3`, so a caller can tell a refused request from a broken disk. Refused requests are a link `init`, `new`, `mv`, `verify` or `sync --publication` will not write through, a file `init` or `new` would overwrite, a bundle that is read-only, and every refusal of `verify` and `verify --revoke`. Those last refusals are a target that is no concept or that changed since it was read, and an identity `[actors].humans` does not list. They are also a status or a `generated.at` that keeps a verification from counting, nothing to revoke, and frontmatter or content okfit cannot edit or hash. Nothing is written to a refused target. `3` stays the code of a config that is missing or malformed, a git identity that is missing or malformed, a file that is not valid UTF-8, a failed write, and a plain `sync` whose files changed under its plan. `okfit query get` and `query neighbors` write nothing and keep `3` for an unknown id.

A run over several bundles exits with the highest code of any of them, so a refusal (`64`) in one can hide a failed read or write (`3`) in another: read the report of each bundle to tell them apart.

okfit reads regular files only. A FIFO, a socket or a device at a path okfit itself reads, there or behind a link, never holds the command up. At a `.md` path of a bundle it is the finding `walk-unreadable` (`symlink-escape` when a link leads to it outside the bundle) and the file is left out. At a file the command cannot do without, such as the config it discovers or an index `sync` would write, the command ends with exit `3` and a message that names the file. A path given to `--config` that is not a regular file is refused before it is read, with exit `64`. The files git opens for okfit (`.gitignore`, `.gitattributes`, `.git/HEAD`, `~/.gitconfig`) are not covered: git waits on a FIFO there, and okfit ends each such git call after 30 seconds, so a command that makes several can take longer.

A usage error (`64`) prints its help and parse errors on stderr and leaves stdout empty, so a hook that parses stdout as JSON never sees help text. When the command takes `--format` and the arguments hold `--format json` or `--format=json`, a usage error the argument parser raises (an unknown flag or subcommand, a bad or missing flag value) also prints one error envelope on stdout. The envelope has `exit_code` `64`, `error.tag` the first parse error's tag, and the messages joined with a semicolon and a space, with help still on stderr. A command without `--format` (`init`, the bare `query` group) prints no envelope: there `--format json` is itself the usage error. `--format human|json` is declared once as a global setting and attached to each command that takes it (`validate`, `context`, `lint`, `stale`, `mv`, `new`, `sync`, `verify`, `trust`, `untrust`, `query list|get|neighbors`, and `bundles` with its subcommands), so `--help` lists it under the global flags. The usage envelope is printed through `CliRuntime.main`'s `renderUsageError`. `graph` keeps a local `--format mermaid|dot|json` (default `mermaid`), because effect rejects two global settings that share a flag name; `main.ts` checks `graph`'s arguments directly for that one command (effected#1435 tracks removing this). An explicit `--help` and a bare command group print help on stdout and exit `0`.

Higher wins when several apply; warnings and info never change the exit
code. `okfit lint` uses this same
table minus the `2` row — it never runs the conformance tier, so its own
exit is always `0`, `1`, or one of the process-level codes above.
`okfit graph` and `okfit stale` are reports, not checks: what they list never changes the exit code. Both exit `0` except for the process-level codes above (`64`, `3`, `130`). `okfit stale` also exits with the code of a finding of the set itself ([okfit stale](#okfit-stale)).

## JSON envelopes

`okfit validate --format json` prints `JsonEnvelope` (schema 1): `schema`, `okfit_version`, `engine_version`, `producer`, `distribution`, `okf_version`, `root`, `profile`, `exit_code`, `summary`, `diagnostics`. Every run adds, as optional keys, `bundles` and `config_sources` (`{ path, tier }` for each loaded config file). `bundles` has one entry per bundle of the run: `name`, `path` relative to the project root, `access`, `state` of `present`, `not-mounted` or `invalid`, `declared_in` of `project` or `local`, `concepts`, `okf_version`, `profile`, and `secrets`, whether it was [checked for secrets](#secrets-that-were-not-checked). A `not-mounted` entry has `reason`, and [a mounted code repository's own bundle](#a-mounted-code-repository) has `uncounted`. Each diagnostic gains `bundle`, absent for a finding of the set itself. With one bundle in the run, `root`, `profile` and `okf_version` are that bundle's; with several they are the project root and `null`, and `summary` counts add up. The same additive keys appear on `lint`, `stale` (each item and malformed value also carries `bundle`), `query` (each concept summary and neighbour carries `bundle`) and `graph` envelopes. `graph` adds `cross_edges` (`{ from, to, via }`, each end `{ bundle, id }`, `via` of `reference` or `sibling`) and a `bundle` on each node and edge. `sync` adds `by_bundle` (each bundle's own `generated`, `index` and `log` blocks). Its top-level `generated`, `index` and `log` are that of the one bundle when the run holds one, else the project's own `[bundle]` bundle's when it is in the run. When it is not, they are the "not selected" value. So a reader of the single-bundle shape keeps reading the project's own bundle. A diagnostic's `source` is an open string: a consumer must accept a value it does not know. The known values are `core.conformance`, `core.lint`, `profile`, `migrate` and `markdown` (the source of a `markdown/<alias>` code, a family core owns).

`summary` counts a finding once, by where it came from: `conformance_errors` for a core conformance error, and for a core lint finding `lint_errors`, `lint_warnings` or `lint_info` by its severity. A finding of a code family core owns (`source` `markdown`) counts as a core lint finding does, so its error is in `lint_errors` and exits `1`. A profile's finding (its `source` is `profile`) counts in `profile_errors` when it is an error and in `lint_warnings` or `lint_info` when it is a warning or info. So `lint_warnings` and `lint_info` hold core and profile findings together and `lint_errors` holds core ones alone. The exit code is `1` when `lint_errors` or `profile_errors` is not `0`. `summary` gains `migration_findings` (the count of `migrate` diagnostics, whether or not `--target` was given: 0 without it), and the envelope gains `target` when `--target` is given and `fixes` (`applied`, `refused`, `drifts`, `dry_run`) after `--fix`.

Four of those fields are about versions, and only two of them are worth comparing. `engine_version` is the `@okfit/engine` that produced the report and `okf_version` is the version the bundle's root `index.md` declares, or `null` when it declares none; the engine stamps `engine_version` itself, so no front end can omit or misreport it. `okfit_version` is the version of the front end that produced the report and `producer` names it (`okfit` here, `@okfit/mcp` from the MCP `validate_bundle` tool). The CLI and the MCP server version independently and cannot know each other's version, so two reports over one bundle legitimately differ there ([#75](https://github.com/okfit-dev/okfit/issues/75), [#137](https://github.com/okfit-dev/okfit/issues/137)). `distribution` is `{ "name", "version" }` for the meta-package the bin was installed through (`@okfit/plugin`) and `null` for a direct install of `@okfit/cli` or `@okfit/mcp`. The rule, from [The engine version, not the producer version, is what a report is compared on](../decisions/comparable-version.md): compare `engine_version` and `okf_version`; everything else is packaging. `okfit --version` prints the same numbers in one line, plus the config schema version — `okfit <cli> (engine <engine>, okf <okf>, config-schema <schema>)`, with `via <distribution name> <version>` at the end of the line when there is one (appended by `@effected/cli-kit`'s `CliRuntime.main` `distribution` option).

`okfit context --format json` prints a distinct `ContextEnvelope` (schema 1) where every field is present even when `null`: `config_path`, `profile`, `profile_requested`, and `actors.agent` are never an omitted key. It carries:

- `trust`: `null` unless `--trust` was given, else `concepts`, `drifted`, `stale`, `unverified`, `drifted_ids`, `stale_ids`, `code_changed` and `code_not_recorded`. The last two count the concepts whose cited code changed since a human verified them, and those with a cited file that has no recorded digest. The human output has a `cited code:` line when either is not zero.
- `bundles` and `config_sources`: the declared bundles with `description` and `purpose`, and the loaded config files.
- `bundle_root` and `index_path`, which are `null` for a set with no bundle of its own.
- `config_schema_version`, core's `CONFIG_SCHEMA_VERSION`: the `major.minor` label of the schema the loaded config was checked against (`okf/interfaces/okfit-config-schema.md`).

It also carries `cli_version`, the running `@okfit/cli` version (`null` only when the envelope is built outside the CLI). The agent plugin's SessionStart hook compares it to the minimum CLI the plugin declares and treats a missing value as an outdated CLI ([the minimum-CLI Decision](../decisions/plugin-declares-minimum-cli.md)). Its last key is `security` ([what is checked and what is not](#what-is-checked-and-what-is-not)). `okfit verify --format json` prints a distinct `VerifyEnvelope` with `schema`, `okfit_version`, `engine_version`, `distribution`, `id`, `path`, `verified`, `status` (`{ from, to }` or `null` without `--stable`/`--draft`), `dry_run`, `exit_code`. `okfit verify --all`/`--type --format json` prints a distinct `VerifyBatchEnvelope` instead, with `schema`, `okfit_version`, `engine_version`, `distribution`, `verified_by`, `verified_at`, `concepts`, `skipped`, `dry_run`, `exit_code`. A run over several bundles prints an array of them, each with a `bundle`; an entry for a bundle that refused or failed has `refused` (`reason`, `message`) instead of `verified_by` and `verified_at`, and `exit_code` is that bundle's own. `okfit query list --format json` prints `QueryListEnvelope` (`schema`, `okfit_version`, `engine_version`, `distribution`, `total`, `items`); `query get` prints `QueryGetEnvelope` (same header, `concept`: the summary fields plus `frontmatter`, `links` and `drift`); `query neighbors` prints `QueryNeighborsEnvelope` (same header, `id`, `outgoing`, `incoming`). `okfit lint --format json` reuses `JsonEnvelope` unchanged — same shape as `okfit validate`'s — with `summary.conformance_errors` always `0` and no `core.conformance`-sourced entry ever in `diagnostics`. With `--fix`, and only then, it has `lint_fixes`: `dry_run`, and `bundles`, one entry per bundle the run covered. Each has `bundle`, `applied` (`path`, `codes`), `refused` (`file`, `codes`, `reason`), `drifts`, `settled` (`false` when a file in `refused` is one whose fixes keep changing each other). It also has `failed` (`message`, `exit_code`, `written`) or `skipped: "read-only"` when it was not fixed. When the run covered [Markdown outside the bundles](#markdown-outside-the-bundles) it has `outside` (`files`, how many were linted, and `unread`, each with `file` and `reason`), their findings carry no `bundle`, and `lint_fixes.outside` holds `applied`, `refused`, `settled` and, when a write failed, `failed`. `okfit graph --format json` prints a distinct `GraphEnvelope` with `schema`, `okfit_version`, `engine_version`, `producer`, `distribution`, `okf_version`, `root`, `profile`, `summary` (`nodes`, `edges`), `nodes`, `edges`. `okfit stale --format json` prints a distinct `StaleEnvelope` with `schema`, `okfit_version`, `engine_version`, `producer`, `distribution`, `okf_version`, `root`, `profile`, `as_of`, `summary` (`concepts`, `stale`, `malformed`), `items`, `malformed`. An infrastructure failure under `--format json` prints `JsonErrorEnvelope` — `schema`, `okfit_version`, `engine_version`, `distribution`, `exit_code`, `error` — and nothing else on stdout. `exit_code` is `3` for most errors, or `64` when the underlying typed error is one of the usage-tier errors that carries its own `[Runtime.errorExitCode]` (`SyncStagedLogError`, `VerifySelectionError`, `UnknownBundleError`, `BundleReadOnlyError`, `BundleSetConfigError`). It is `1` when git cannot be asked about the project's own repository (`ProjectGitError`). A usage error the argument parser raises prints the same envelope with `exit_code` `64` and the parser's error tag — it always matches the process's own exit code.

## Message conventions

Every message is lowercase, starts `error:` or `warning:`, never ends with
a trailing period, and renders a path relative to the current directory
when the path falls under it, absolute otherwise.
