# Convention

* [Commits are conventional, DCO signed, never on main](commit-rules.md) - Every commit uses a conventional-commit subject, carries a DCO sign-off trailer, and never lands directly on main.
* [Effect v4 pinned to catalog:effected](effect-v4-pinned-version.md) - Every okfit package uses Effect v4 at the version pinned in catalog:effected, served by @effected/pnpm-plugin-effected; node_modules wins over the vendored source on disagreement.
* [Every paragraph and list item is one source line](one-line-per-paragraph.md) - In okf/ pages, a paragraph or a list item is written on one source line and never hard-wrapped. A page wrapped before the rule is unwrapped only when it is edited anyway, because rewrapping a verified page makes it read as changed.
* [Never flip private in a source package.json](private-in-source.md) - effected package build flips "private" in the built manifest; a source package.json never sets "private": false itself, and no changeset is written before the initial release.
* [No process.cwd() or environment reads in profiles](profiles-process-reads.md) - @okfit/profiles never calls process.cwd() or reads an environment variable; writer and cwd are always explicit arguments.
* [Relative imports use .js extensions](relative-imports-js-extension.md) - Relative imports end in .js; built-ins use the node: prefix; type-only imports are separate import type statements.
* [Routers point into bundles and import nothing from a mount](router-links.md) - CLAUDE.md and AGENTS.md name bundle files by path or Markdown link, which an agent opens when it needs them; an @path import loads the whole file every session, a mounted bundle is linked at its root index.md, and a missing mount leaves the pointer in place.
* [Tests live in \_\_test\_\_/, never in src/](test-location.md) - Every package's tests sit under \_\_test\_\_/; nothing under src/ is a test file.
* [process reads confined to the CLI's boundary files](cli-process-reads.md) - Only bin.ts, main.ts, and commands/\*.ts read process; every other file under packages/cli/src is pure or Effect-typed.
