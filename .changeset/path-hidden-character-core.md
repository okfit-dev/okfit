---
"@okfit/core": minor
---

## Features

* `path-hidden-character` (`[lint] path_hidden_character`, default `warn`) reports a file or directory name that holds a character a reader cannot see, such as a zero-width space or a direction override. It shows the character as `<U+200B>` and reports a directory once; a directory with no file in it is not seen.
* `hiddenPathMessages` gives what the check says of one path.
* `LintCode` has a new member, `path-hidden-character`, so an exhaustive match over it needs a case.

## Bug Fixes

* `missing-index` shows a hidden character of the directory's name as a marker in its message.
