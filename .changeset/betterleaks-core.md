---
"@okfit/core": minor
---

## Features

* `secret-detected` (`secret_detected` in `[lint]`, `error` by default) is the code for a secret in a bundle's file. An `okfit-disable` comment cannot cover it.
* A check can declare `requires: ["secrets"]` and ask the new `SecretFacts` service for the secrets in a text.
