---
"@okfit/mcp": minor
---

## Features

* Each concept has a `cited` state, `get_concept` names the cited files that changed, and `list_concepts` takes `code_changed`. An agent can tell that it should read the code before it trusts a concept.
* `validate_bundle` reports `resource-changed` and `checkout-unsettled`.
