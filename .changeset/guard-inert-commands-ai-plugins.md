---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The profile-code grant guard no longer refuses a command that starts no program because it names a path or a repository called `okfit` beside a shell variable: `cp /w/okfit "$dest"`, `mv`, `mkdir`, `rm`, the list of a `for`, `git clone https://github.com/okfit-dev/okfit "$dir"` and `npm view @okfit/cli "$field"`. It still refuses them beside any command that could run what they name.
* A refusal of the grant guard quotes the words of the command that matched, so a false one can be recognized.
