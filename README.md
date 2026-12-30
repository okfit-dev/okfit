# okfit

Node.js tooling for the [Open Knowledge Format (OKF)](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) v0.3 (and still reads v0.2 bundles), built on [Effect](https://effect.website).

OKF is a directory of markdown files with YAML frontmatter that captures what a project is and should be, with provenance, trust, and lifecycle as first-class fields. okfit gives humans and agents a CLI, an MCP server, and an agent plugin for Claude Code and GitHub Copilot for authoring, validating, and querying those bundles.

## Packages

| Package | Purpose |
| --- | --- |
| `@okfit/core` | Spec-level schemas, bundle loading, link graph, validation |
| `@okfit/profiles` | The plugin okfit ships, with the `software-project` profile |
| `@okfit/sdk` | What a plugin is written with: `definePlugin`, the functions for style rules, and the types |
| `@okfit/cli` | The `okfit` command line |
| `@okfit/mcp` | The `okfit-mcp` Model Context Protocol server |
| `@okfit/lsp` | The okfit-lsp language server |
| `@okfit/plugin` | The one package to install in a repository |

The agent plugin lives in `plugin/`: one [pluginfinity](https://github.com/spencerbeggs/pluginfinity)
source built into a Claude Code plugin (`plugin/builds/claude/`) and a GitHub
Copilot plugin (`plugin/builds/copilot/`).

## Using a plugin

A plugin adds concept types, tags, writing rules and styles, checks and profiles to okfit. It is one module, a file of your project or an npm package. Declare it in `okfit.toml`, and choose one of its profiles if you want one:

```toml
[plugins.recipes]
path = "tools/recipes.ts"

[bundle]
profile = "recipes/cookbook"
```

An npm package can be in your project's `node_modules`, or `okfit plugins install` downloads the declared version for okfit alone.

Declaring a plugin is trusting it: okfit then runs its code with your permissions, and so does everyone else who runs okfit in the repository. Read `[plugins]` before you run okfit in a repository you do not know, or set `load_plugins = false` in your user-level config. To write one, start with [`@okfit/sdk`](packages/sdk/README.md).

## Working with Claude Code

Run `pnpm claude` to start a session with this repository's own plugin
loaded (`claude --plugin-dir plugin/builds/claude`) -- ten skills, the
`okf-docs` and `okf-publisher` agents, the MCP and LSP servers, and the
session-start/validate hooks documented in `plugin/README.md`. After
editing anything under `plugin/`, run `pnpm plugin:build`.

## Status

Early development. Nothing is published yet.

## License

[MIT](LICENSE)
