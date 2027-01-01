---
"@okfit/cli": minor
"@okfit/engine": minor
---

## Features

* `okfit context --type <Type>` prints one concept type alone and in full: its guidance, required keys, fields with their allowed values, scaffold and body sections. Repeat the flag for more types. It works with `--bundle` and `--format json`, and refuses a type the config does not declare with the names of the ones it does. The whole context is too long for an agent that is about to write one concept.
* `@okfit/engine` exports `ContextTypesEnvelope` and `contextTypesEnvelope`, the JSON behind it.
