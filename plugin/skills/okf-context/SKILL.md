---
name: okf-context
description: >-
  CLAUDE.md and AGENTS.md as thin routers into a project's bundles, checked
  against index.md. Use when writing or auditing a pointer from either file
  into the project's own or a mounted bundle, or when okf-finalize's
  branch-end sweep needs to verify pointer coverage. Trigger phrases --
  "does this CLAUDE.md pointer still work", "check CLAUDE.md against the
  bundle", "should this go in CLAUDE.md or the bundle", "link a mounted
  bundle from AGENTS.md".
allowed-tools: Read, Grep, mcp__plugin_okfit_mcp__list_bundles, mcp__plugin_okfit_mcp__list_concepts, mcp__plugin_okfit_mcp__get_concept, mcp__plugin_okfit_mcp__concept_neighbors
---

# okf-context

A router is a `CLAUDE.md` or `AGENTS.md` that sends an agent into a bundle.

## The router rule

A router orients an agent at session start; it is not the deep
documentation itself. Every token loaded unconditionally costs the same
whether or not the agent needs it this session, so a router should point
into the bundle -- naming a concept file and what it covers -- rather
than restating that concept's body inline. If a paragraph of a router
duplicates what a concept already says, replace it with a pointer.

## A link loads or points

- **Loads:** `@path` outside a code span. Claude Code and Copilot CLI put
  the whole file in the context at session start, and follow the imports
  inside it. The path is relative to the file that holds it.
- **Points:** a path in backticks, a Markdown link, or a sentence. The
  agent opens the file only if it decides to, so say what the file covers.

Point at concepts; do not import them. Import only a short file every
session needs. Write a pointer with no `@` at all: Claude Code skips an
`@path` in a code span, and Copilot does not document that it does.

By default Claude Code reads `AGENTS.md` only where no `CLAUDE.md` or
`CLAUDE.local.md` sits in the working directory or above it. In a repository
with both, put `@AGENTS.md` in `CLAUDE.md` or the pointers in `AGENTS.md`
are never seen.

## Mounted bundles

- Point at the bundle's root `index.md`, and give the bundle's name and
  what it is for. A mounted bundle's concepts are renamed in another
  repository, where nobody sees your link. Never import from a mount: that
  loads another repository's text as instructions.
- A file the public can read should not name a private bundle's concepts:
  an id or a title already says something. Link the bundle's root instead.
  `list_bundles` shows `private: true` on a bundle the config marks so, and
  `okfit validate` reports a router or README that names one of its concepts
  (`private-concept-named`), without repeating the name.
- Never name a bundle in a committed router that only `okfit.local.toml`
  declares. Nobody else has it.
- A pointer into a mount that is not there is not broken. Look the bundle
  up with `list_bundles` or `okfit context`: `not-mounted` means this
  checkout does not have it, which okfit never treats as an error. Keep
  the pointer, work without the bundle, say in your report what you could not
  read, and create nothing at that path. To get it, the user can run
  `okfit bundles mount <checkout>`.

## Naming the CLI in a router

A router that tells an agent how to browse or check the bundle must name
only subcommands `okfit --help` lists: run it before writing a name down.
There is no `okfit list` and no `okfit show <path>`; a router written from
memory has invented both. For "how do I browse the bundle" the answer is
the MCP tools -- `list_bundles` first when the project has several bundles
(then pass `bundle`), `list_concepts`, `get_concept`, `concept_neighbors` (the
links and back-links grep cannot show),
`stale_report`, `describe_vocabulary`, `validate_bundle` -- with
`okfit context --format json` and `okfit validate` as the shell fallback
(run as the SessionStart context's `Run okfit as:` line says), grep only
when the server is not connected,
and `index.md` as the map a plain `Read` can follow.

## The checklist

Run by hand as a step of `okf-finalize`, in both directions:

1. Every path into the project's own bundle that a router names must appear
   somewhere in that bundle's `index.md` files. Extract the pointers from the
   repo root (for a bundle at another path, put that path in place of `okf`):

   ```sh
   git grep --untracked -noE '(^|[` (])@?(\.\.?/)*okf/[^` )]+' -- '*CLAUDE.md' '*AGENTS.md'
   ```

   It takes every spelling (backticks, `@`, a Markdown link, `./`, `../`)
   and leaves out the `okf/` inside a URL. `git grep` stays out of ignored
   directories and mounted submodules, whose routers are not yours. A
   pointer to a concept no `index.md` lists is a pointer to a file the
   bundle itself does not consider indexed -- run `okfit sync` or fix the
   pointer.
2. Every top-level `index.md` section should be reachable from some
   router. A section nothing points to is knowledge an agent will
   never be routed to at session start.
3. An `@` in front of a pointer from step 1 loads that file every session:
   drop the `@` unless every session needs the file.
4. A present mounted bundle needs one pointer, to its root. Skip one that is
   not mounted.

When okfit's MCP tools are available, prefer
`{{tool mcp__plugin_okfit_mcp__get_concept}}` and `{{tool mcp__plugin_okfit_mcp__list_concepts}}` over `{{tool Read}}`/`{{tool Grep}}` for reading a bundle
path's content while auditing a pointer.

No hook runs this checklist: it is a step of `okf-finalize`, once per
branch-end sweep. It does not check the bundle's own conformance -- that is
`okfit validate`'s job and the `PostToolUse` hook's.
