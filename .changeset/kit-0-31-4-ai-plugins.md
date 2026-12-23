---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The profile-code grant guard also refuses a grant handed, as a here-string or a heredoc, to a shell that `eval` or `bash -c` starts
