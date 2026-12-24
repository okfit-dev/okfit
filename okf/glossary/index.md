# Glossary

* [Bundle set](bundle-set.md) - The bundles one okfit config describes, each validated by its own rules; not a workspace.
* [Checkout](checkout.md) - A repository present at a local path, however it got there; not a git checkout command and not a working-tree switch.
* [Document shape](document-shape.md) - The sections a concept body of one type holds, declared in config; not the shape of its frontmatter and not a template.
* [Ghost workspace](ghost-workspace.md) - A pnpm workspace member that is real to the tooling but excluded from release, CI and coverage -- committed shell, gitignored working areas.
* [Knowledge repository](knowledge-repository.md) - A repository of bundles and config only, one directory per bundle, that consumers mount; not a code repository's docs directory.
* [Reference root](reference-root.md) - A name a bundle declares for a repository, and optionally a directory in it, that its concepts refer into as name:path.
* [Repository scope](repository-scope.md) - The Markdown files outside every bundle that a project's config asks okfit to lint; nothing is in it unless \[markdown\] files says so.
