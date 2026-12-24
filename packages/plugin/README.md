# @okfit/plugin

The one package to install for [okfit](https://github.com/okfit-dev/okfit) in a repository. It brings the `okfit` CLI, the `okfit-mcp` server and the `okfit-lsp` server onto your PATH so the okfit Claude Code plugin can find them.

```bash
pnpm add -D @okfit/plugin
```

## Versions

`okfit --version` prints four numbers: `okfit 0.5.4 (engine 0.6.0, okf 0.3, config-schema 1.0) via @okfit/plugin 0.3.7`. The engine, OKF, and config-schema versions are the ones that determine what a report says and what a config may contain; the CLI, MCP server, and this package version independently and are packaging. Every `--format json` report carries `engine_version`, `okf_version`, and `distribution`; `okfit context --format json` adds `config_schema_version`.

## Status

All three bins install. `okfit` has five subcommands (`validate`, `init`, `context`, `verify`, `sync`); `okfit-mcp` serves eight read-only MCP tools, one write tool for the safe migration fixes, plus static concept resources over stdio; `okfit-lsp` serves an LSP server over stdio, publishing engine diagnostics for a discovered OKF bundle.

## License

[MIT](LICENSE)
