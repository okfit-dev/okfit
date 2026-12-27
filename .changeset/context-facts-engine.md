---
"@okfit/engine": minor
---

## Features

* `ContextType` carries `pending`, the required keys `okfit new` leaves for the author to add by hand. The list is empty when there are none.
* `ContextProfileSource` carries `code_owner_note`, which says that the owner of the working directory was taken to be the user. It is `null` when the user is known. `describeProfile` takes it as `codeOwnerNote`.
