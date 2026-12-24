---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The profile-code grant guard also refuses a grant that another command hands to `env -S` with `env`'s own escapes for the blanks, such as `xargs env -S 'okfit\_trust'`
