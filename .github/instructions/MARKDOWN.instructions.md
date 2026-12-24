---
applyTo: "**/*.md"
---

When editing any Markdown file (`*.md`), always run:

```bash
pnpm lint:md:fix
```

This command fixes what has a safe fix in every Markdown file and displays any remaining errors. For one file, run `node lib/lint-md.mjs --fix <file>`; a changeset is checked by `pnpm lint:md:fix` only. Any unresolved errors should be reviewed and, if necessary, filed for further attention.
