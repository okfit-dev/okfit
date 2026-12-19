---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The settle lines from the session-start hook, the settle monitor and the Stop reminder now present dropping a pull request entry as the user's call, not an order. The hook and the monitor first tell the agent to run `okfit bundles settle <checkout>` to see why.
* The settle monitor now reports a failure of a whole checkout, and an entry it can name only by its position (`#<n>`). A line that repeats within one poll is printed once.
* The session-start hook keeps a "needs your resolution" line when it cuts its checkouts block to fit.
* Stopping the session-start hook with TERM, INT or HUP now stops its settle call too, including a signal that arrives as the call starts and any child that ignores TERM, and removes the call's temporary file. A settle call that runs past its time limit ends its children the same way.
* The settle monitor now starts when `NODE_OPTIONS` imports a module the plugin does not ship, and prints one line on stderr when its script cannot load. It also ignores an inherited `OKFIT_HOST_NODE_OPTIONS`.
