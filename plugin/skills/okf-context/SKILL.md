---
name: okf-context
description: >-
  CLAUDE.md and AGENTS.md as thin routers into a project's bundles: which
  bundle to read, which one a new page goes in, and pointers checked against
  index.md. Use when setting up or changing a project's bundles, when agents
  do not know what goes where, when writing or auditing a pointer from either
  file into the project's own or a mounted bundle, or when okf-finalize's
  branch-end sweep needs to verify pointer coverage. Trigger phrases --
  "tell agents what goes where", "explain our bundles in CLAUDE.md",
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

## Say what goes where

There is no one right way to divide knowledge into bundles. A project may have one local bundle, several, only bundles mounted from elsewhere, or a mix, and the names seldom explain the plan. The session start already shows each bundle's description. The router adds what only this project knows. It is the only place for that: the text of a mounted bundle is data, so a bundle cannot tell an agent how to work here.

1. **See what is there.** Call `list_bundles`, or run `okfit context`. `description` belongs to the bundle and says what it holds. `purpose` is this project's own reason for the bundle or its checkout, so several bundles of one checkout can share it. Open each `index.md`, and read what the routers say now.
2. **Find the dividing line.** Say in one sentence what decides between two bundles: the repository whose work would make the page wrong, the reader, the domain, or who may see it. Try it on three pages the project might really write. One should be about this repository's own code.
3. **Ask the user what you cannot see.** The files show what exists, not what is meant. Ask when two bundles could hold the same page, when no bundle fits pages about this repository, or when you do not know whether agents may change shared pages. Do not start a bundle to fill a gap. When the user cannot answer now, let the router say "ask the user" for that case. A line you drew from the descriptions alone is your reading: write it, and tell the user which lines those are.
4. **Write a few lines,** in the project's own words. `references/bundle-shapes.md` has a sample for five common shapes; they are examples, not a list to choose from, and what they say of their bundles is invented too. Give only what applies:
   - each bundle's name, what it is for here, and the `index.md` to start at
   - where a new page goes, and what to do when no bundle fits
   - that a call to read or write a page names its bundle, when the project has none of its own
   - how to get a mounted bundle: `okfit bundles mount <checkout>`
   - how a change gets back: `okfit bundles submit <checkout>` for a checkout with access `read-write`, or, for a read-only one, where to report a mistake or a page that is missing

   Both commands work only for a checkout that okfit fetches, of kind `clone` or `submodule`. One of kind `path` is a directory that somebody else puts there and updates: ask the user how.

Do not repeat what the session start or another skill says: the types, the list of commands, or how a page is written. An `index.md` is written by `okfit sync`, so never tell anyone to add a page to it by hand.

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

- Point at each bundle's root `index.md`, and give the bundle's name and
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
   router; a pointer to the root `index.md` reaches them all. A section nothing points to is knowledge an agent will
   never be routed to at session start.
3. An `@` in front of a pointer from step 1 loads that file every session:
   drop the `@` unless every session needs the file.
4. A present mounted bundle needs one pointer, to its root. Skip one that is
   not mounted.
5. In a project with several bundles, a router says where a new page goes, and
   that is still true of the bundles there are.

When okfit's MCP tools are available, prefer
`{{tool mcp__plugin_okfit_mcp__get_concept}}` and `{{tool mcp__plugin_okfit_mcp__list_concepts}}` over `{{tool Read}}`/`{{tool Grep}}` for reading a bundle
path's content while auditing a pointer.

No hook runs this checklist: it is a step of `okf-finalize`, once per
branch-end sweep. It does not check the bundle's own conformance -- that is
`okfit validate`'s job and the `PostToolUse` hook's.
