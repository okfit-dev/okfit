---
"@okfit/engine": minor
---

## Breaking Changes

* `ResolvedProjectConfig` says why profile code is held in one field, `codeHold`, with the `reason`, `because` and `remedy` of the hold that decided. It is `undefined` when nothing holds the code. The fields it replaces are gone:
  * `profileCode`, `profileCodeOff` and `profileCodeOffReason`: read `codeHold`. The code is switched off when its `reason` is `host`, `config-false`, `config-unset` or `not-project`.
  * `projectTier`: it was `false` exactly when `codeHold.reason` is `not-project`.
  * `configHeld`, `configHold` and `grantHold`: read `codeHold`.
  * `profileHeld` and `profileHeldReason`: read `codeHold` when its `covers` is `profile`.

  What is held, the reasons, the words and the remedies are the same.

## Features

* `CodeHold` is the type of that field. Its `covers` says whether the hold reaches every bundle the config governs (`project`) or only the profile the config names itself (`profile`). `insteadOfOwner` marks a `grants-unreadable` hold where ownership holds the code as well.
