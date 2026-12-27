---
"@okfit/engine": minor
---

## Features

* `BundleEntry.unmanagedCheckout` (also on `PathPlacement`) marks a bundle that only checkouts of `kind = "path"` hold. `repositoryTrustFor` reads the git of such a bundle in the pin form, as it does the project's own. A staged `planSync` stays strict in every checkout.
