---
"@okfit/core": minor
---

## Breaking Changes

* `LintCode` has a new member, `override-unmatched`, so an exhaustive match over it needs a case.
* A top-level `[markdown]` or `[overrides]` in a config is a table okfit reads, where it was an unknown key that drew a warning. An existing one of the wrong shape (`markdown = "x"`) now fails the load of the config: correct it or rename it.
* A `markdown/<alias>` code that nothing sets resolves to `off`, where it was `error`. No check reports such a code yet.

## Features

* `[overrides.<id>]` sets severities for some of the files. `files` (globs, relative to the project root of the config) and `kinds` (`concept`, `index`, `log`, `bundle-file`) say which, and `lint` holds the severities. It beats `[lint]` for those files, and overrides apply in the order of their ids. A severity an existing config sets does not change. An empty glob, or a `!` alone, is refused.
* `[lint.markdown] default` sets every code of the `markdown` family that has no key of its own.
* `[markdown.rules.<id>]`, also inside an override, holds the settings of one markdown rule. No rule reads it yet.
* A profile manifest may carry `[overrides]` and `[markdown.rules]`. Its overrides may set only the codes its `[lint]` may, and each must have `files` or `kinds`. A profile's override beats a general `[lint]` key of the project, and the project changes it by writing the same override id.
* `override-unmatched` (`[lint] override_unmatched`, default `warn`) reports a glob in an override's `files` that matches no file of the bundle, and an override with neither `files` nor `kinds`. An override whose `files` are the profile's is not judged.
* `OkfitConfig.scopedSeverityFor` gives a code's base severity and the overrides that set it, and `OkfitConfig.severityFor` takes the file as an optional last argument. `severityAt`, `severitiesOf` and `selectsFile` read the scoped value.
* `unknownFamilyKeys` lists the lint keys of a config that set nothing, those in its overrides included, and `unknownConfigKeys` gives the messages for every unknown key of a config.
