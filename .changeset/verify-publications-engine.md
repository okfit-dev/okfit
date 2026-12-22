---
"@okfit/engine": minor
---

## Breaking Changes

* `PickerCandidate` and `DriftInspection` carry a required `content`: the content digest of the concept as it was read, or `null` when it cannot be hashed.
* `PublicationEnvelope.digests[].body` is optional. It is absent for a source that is not mounted and was never stamped, and such a row has `state: "not-mounted"`.
* `VerifyBatchSkipReason` gains `changed-since-shown` and `content-unhashable`, `VerifyConceptNotFoundError` gains the reason `changed-since-shown`, and `PublicationNotFoundError` gains `reference-undeclared`, `reference-missing` and `reference-not-a-concept`.

## Features

* `runVerifyIds` and `runVerify` take `shown`, the digest of what a person was shown, and write nothing to a concept that no longer matches it.
* `stampPublication` takes `set` and stamps a source written `name:path` in another mounted bundle.
* The `references` check reports `reference-undeclared` for a Publication's `name:path` render source in a bundle that declares no references.

## Bug Fixes

* Every verify and revoke writer compares the file with the text it read, when it plans the edit and again before it writes. An edit or a deletion made in between used to be overwritten.
