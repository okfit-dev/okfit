# Module

* [AI Plugins](ai-plugins.md) - The pluginfinity source of the okfit agent plugin, built into a Claude Code plugin and a GitHub Copilot plugin that teach agents OKF v0.3 and keep a repository's okf bundle current.
* [CLI](cli.md) - The okfit command line -- validate, init, context, verify, query, and sync, built on effect/cli and @effected/cli-kit, with audience flags and interactive prompts.
* [Core](core.md) - The no-internal-deps base package -- OKF frontmatter schemas, bundle loading, the link graph, derivation, and validation, with no opinions about bundle content.
* [Engine](engine.md) - The shared okfit engine -- platform layer, config discovery, and the validate/verify/sync/init/context programs both the CLI and the MCP server depend on directly.
* [LSP](lsp.md) - The okfit-lsp language server, publishing engine diagnostics for a discovered bundle over stdio to Claude Code and any LSP client.
* [MCP](mcp.md) - The okfit-mcp Model Context Protocol server, exposing nine read-only tools and three write tools (the safe OKF migration fixes, the safe lint fixes and the generated stamps) over the bundles of the project's set, one bundle per call, with the project's own bundle's concept resources over stdio.
* [Plugin](plugin.md) - The meta-package a consuming repository installs to get the okfit CLI, okfit-mcp, and okfit-lsp bins on PATH.
* [Profiles](profiles.md) - The opinionated layer over core -- the plugin okfit ships, with its software-project profile and the names and Publication helpers it shares with the engine.
* [SDK](sdk.md) - What a plugin author imports -- definePlugin, defineProfile and the types of a plugin, with nothing imported at run time.
* [VS Code Extension](vscode-extension.md) - The okfit VS Code extension -- a language client for @okfit/lsp plus a concept explorer, Language Status item and commands, publishable to the Marketplace and Open VSX (first release pending).
* [Workspace](workspace.md) - The monorepo root -- workspace layout, shared rules, and the build, lint, and release commands every package uses.
* [pnpm Plugin](pnpm-plugin.md) - The @okfit/pnpm-plugin-okfit config dependency, serving catalog:okfit and catalog:okfit:peers so a consumer pins every okfit package through one plugin version.
* [scratchpad](scratchpad.md) - A committed but never-published pnpm workspace member that lets agents write typed probes fast against the kit's own @okfit packages and the catalog effect prerelease.
