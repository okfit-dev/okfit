---
"@okfit/cli": patch
---

## Bug Fixes

* An unknown word with a single dash, such as `-verbose`, is a usage error. It printed the version, because it holds a `v`.

## Maintenance

* Runs on Effect 4.2.2. `--help` shows a flag's default value, such as `(default: "human")` for `--format`.
