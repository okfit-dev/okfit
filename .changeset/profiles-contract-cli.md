---
"@okfit/cli": minor
---

## Breaking Changes

### Five lint codes are renamed, and their config keys moved

`publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` are now `software-project/publication-drift` and so on. They appear under the new names in `okfit validate`, `okfit lint` and their JSON, and the check id `publications` is now `software-project/publications` in the `checks` list of `okfit context`. There are no aliases. The `project-*` codes can now be configured like any other.

Because these are now findings of the `software-project` profile, their JSON diagnostics carry `"source": "profile"` instead of `"core.lint"`, and an error among them counts in `summary.profile_errors` instead of `summary.lint_errors`. The exit code is still `1`.

**Migration:** move `publication_drift` and `publication_orphan` from `[lint]` to `[lint.software-project]`, where a profile's codes are set with each hyphen written as an underscore. A key left under `[lint]` is ignored, and `okfit validate` warns `config-unknown-key` and names the new home.

```toml
[lint.software-project]
publication_drift = "off"
```

Update scripts and JSON consumers that match on the old codes, the old check id, or the `source` of these findings.

### Profile code runs only with your consent

A profile that a project names by `path` or `package` can ship code. That code now runs only when the project's config says `[profiles] allow_code = true` and you have granted the repository on this machine with `okfit trust`. Cloning a repository that opts in no longer runs its code on your first `okfit validate`. The profile's manifest still applies, its code is never imported, and `okfit validate` reports one `profile-code-skipped` finding (info) that says why and what to run.

* `[profiles] allow_code` defaults to `false`, and `false` wins wherever it is written. A `false` in a user-level or system config holds profile code in every project on the machine; a `true` there grants nothing.
* An `okfit.local.toml` that git tracks grants nothing, because a clone would bring it. `--no-local` never lifts a refusal written there.
* A bundle in a declared checkout also needs `[checkouts.<name>] trusted = true` in the project's config, which defaults to `false`. A bundle in a nested repository that no checkout declares is held.
* The project's config must lie inside the working repository, and the repository's `.git`, the config file, the profile's manifest and its entry module must belong to you.
* Built-in profiles, and profiles without a code module, need none of this.

**Migration:** set `[profiles] allow_code = true` in the project's own config, then run `okfit trust` once in the repository. In CI, where nobody can answer a prompt, set `OKFIT_TRUSTED_ROOTS` for the job to the absolute path of the checkout (several paths are separated by `:`, or `;` on Windows; `*` means every root). `okfit context` shows `profile_source.held` with the reason and the exact command or edit that lifts the hold.

## Features

### `okfit trust` and `okfit untrust`

```bash
okfit trust --dry-run   # what would be granted, and the digest it would pin
okfit trust             # ask, then record the grant (the answer defaults to No)
okfit trust --list      # every grant on this machine
okfit untrust           # take this repository's grant back
```

`okfit trust` reads each held profile's manifest and entry module as text, shows the files and the digest, and asks before it records anything. A bare Enter declines. The grant is pinned by default to the digest of the manifest and the entry module, so editing either holds the code again until you grant again. The pin does not cover files the entry module imports, and the prompt says so. `--track` follows later edits instead, `--yes` grants without asking, and with no terminal and no `--yes` the command refuses. `--foreign-owner` accepts a repository whose files another user owns. `okfit untrust` removes the grant, `--all` removes every grant and `--prune` removes the grants whose directory is gone. `okfit trust` needs `[profiles] allow_code = true` already set and never turns it on.

Only a person grants. When the audience is an agent (`--agent`, `OKFIT_AUDIENCE=agent`, or detected), `okfit trust` exits `64` before it reads anything, whatever other flags it has, except `--list` and `--dry-run`. If you run it yourself in a shell where an agent host was detected, say so with `--human`.

Exit codes: `0` done, `64` refused, `3` the grants file cannot be trusted, `1` another run holds its lock, `130` you declined. `--format json` prints a `TrustEnvelope`.

### Profiles from a path or a package

A bundle's `[bundle.profile]` can now be a table that names a profile by `path` (a directory holding `okfit-profile.toml`, inside the project) or `package` (an npm package of the project), with exactly one of the two. Only a project's config can name one. The profile's code is subject to the grant above.

```toml
[bundle.profile]
path = "tools/profile"

[profiles]
allow_code = true
```

### `okfit new`

`okfit new <type> --set name=value` makes one concept through its type's scaffold: the frontmatter, body and file name the bundle's config or profile declares. It never overwrites a file or writes through a link, and it lists the keys you still have to add by hand. `--dry-run` shows the file, and `--format json` prints the result. Run `okfit sync` afterwards.

### `okfit init` and `okfit context`

* `okfit init` creates the directories the profile's layout names and writes `project.md` through the `Project` scaffold.
* `okfit context` and its JSON show where the profile came from (`profile_source`: origin, path, contract, code state, `held`, `grant`), the profile's codes and core's (`codes`), and each type's origin and scaffold, with a `scaffold:` line per type in the human output.
* A profile's own findings count in the JSON `summary` by severity: errors in `profile_errors`, warnings and info in `lint_warnings` and `lint_info`.
