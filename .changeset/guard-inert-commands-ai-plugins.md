---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The profile-code grant guard no longer refuses `cp`, `mv`, `mkdir` or `rm` because it names a path called `okfit` beside a shell variable, such as `cp /w/okfit "$dest"`. It still does when the command holds anything but these, `cd` and `echo`.
* A refusal of the grant guard quotes the words of the command that matched, so a false one can be recognized.
