---
"@okfit/engine": minor
---

## Features

* `enclosingCheckout` also answers the checkout's `path`, its `access` for the project that declares it, every checkout that project mounts read-only (`readOnly`), whether the checkout has a config of its own (`ownConfig`), and the config files it read (`sources`). `contextEnvelope` takes it as `enclosing` and prints it as `enclosing_checkout`.
