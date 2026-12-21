---
"@okfit/mcp": minor
---

## Breaking Changes

### Renamed lint codes and check id in tool results

`validate_bundle` and `describe_vocabulary` report `publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` as `software-project/publication-drift` and so on, with no aliases, and the check id `publications` is now `software-project/publications` in `checks`. A client that matches on a code or a check id must use the new ones.

These findings now carry `"source": "profile"` instead of `"core.lint"`. In the `summary` of `validate_bundle`, an error among them counts in `profile_errors` instead of `lint_errors`, and a profile's warnings and info count in `lint_warnings` and `lint_info`.

**Migration:** a `[lint] publication_drift` or `publication_orphan` key in the project's config is ignored and shows up as a `config-unknown-key` warning that names the new home; move the setting to `[lint.software-project]`.

### `docs_presets[].surfaces[].frontmatter` is a record of strings

A docs preset surface's `frontmatter` in `describe_vocabulary` was a fixed set of Surface keys (`type`, `status`, `title`, `kind`, `audience` and so on). It is now an object of string values keyed by whatever the profile's manifest declares, because a profile that is not built in may carry keys of its own.

**Migration:** a client that read the fixed keys must read them by name from the record.

### Profile code is held until you grant it

A profile named by `path` or `package` runs its code only with `[profiles] allow_code = true` in the project's config and a grant made with `okfit trust` (or `OKFIT_TRUSTED_ROOTS` in the server's environment). Until then its checks are listed with status `profile-code-disallowed` or `checkout-untrusted`, its code never runs, and a `profile-code-skipped` finding says why. The server cannot grant.

**Migration:** run `okfit trust` in the repository, or set `OKFIT_TRUSTED_ROOTS` for the server, to run the code of a profile you have reviewed.

## Features

* `describe_vocabulary` returns `profile_source`: the profile's origin (`builtin`, `path` or `package`), version, contract, code state, `held` (`reason` and the `remedy` command) and `grant` (`state`, `at`, `digest_matches`).
* `describe_vocabulary` returns `codes`: every code the profile declares with its default and its severity under the config, and core's lint codes with owner `core`.
* Each type in `describe_vocabulary` carries `origin` and `scaffold` (the file pattern and the options `okfit new` takes), and each tag carries `origin`. A profile's own words in these fields come back as one plain line.
* `config_states` lists a profile that was refused with tier `profile`, its manifest path and the reason.
