---
"@okfit/core": minor
---

## Features

* `IntegrityVerified` reads `resources`, an optional map from each file a concept cites to a digest of that file at the time a human verified the concept. An unreadable entry is reported as `value-malformed` and dropped alone, so it never voids the verification. No okfit command writes or checks the map yet. `ResourceDigests` is its schema.
