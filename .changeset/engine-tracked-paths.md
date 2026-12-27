---
"@okfit/engine": patch
---

## Performance

* The check for untracked cited files lists a repository's tracked paths once per run, not once per concept. Validating a bundle of 475 concepts in a repository of 11,700 files takes 2.8 s instead of 4.3 s.
