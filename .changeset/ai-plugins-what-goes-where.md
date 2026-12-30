---
"@okfit/ai-plugins": minor
---

## Features

* The `okf-context` skill explains how to tell agents what goes where: it looks at the bundles a project really has, asks what the files do not show, and writes a few lines in `CLAUDE.md` or `AGENTS.md`. It has sample texts for five common shapes of a bundle set.
* The `okf-authoring` skill follows what `CLAUDE.md` or `AGENTS.md` says about where a page goes, and asks the user when no bundle fits in a project that has none of its own.

## Bug Fixes

* The session start lists the mounted bundles of a project that also has a bundle of its own, with the description of each. It named their checkout only.
* When no bundle is there because its checkout is not mounted, the session start says so. It said that none was declared.
