---
"@okfit/profiles": minor
---

## Features

### Document shapes in `software-project`

Ten types declare the sections their concepts hold: `Project`, `Module`, `Decision`, `Convention`, `Runbook`, `Glossary`, `Limitation`, `Roadmap`, `Surface` and `Publication`. A `Decision` holds Context, Decision, Alternatives rejected and Consequences, for example, and the Steps of a `Runbook` hold a numbered list.

The profile sets the six `shape_*` lints to `off`, so a bundle's report does not change on upgrade. Turn on the ones you want in `okfit.toml`:

```toml
[lint]
shape_section_missing = "warn"
```

* The `off` also covers a shape your project declares under this profile, so set the keys you want for that too
* `[types.<Name>.shape.sections.<id>]` changes one section of a shape, and `shape = false` under `[types.<Name>]` drops it
* `okfit context` and the MCP server's `describe_vocabulary` list the `shape` check as `disabled-by-config` until you turn a `shape_*` key on
