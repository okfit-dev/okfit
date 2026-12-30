# Log

## 2026-12-30

* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A non-empty actors list is an allow-list and okfit never stores emails
* Updated A verification is bound to the content it covered
* Updated Contributor guide -- making a pull request
* Updated Effect v4 pinned to catalog:effected
* Updated Engine
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated LSP
* Updated No process.cwd() or environment reads in profiles
* Updated Profiles
* Updated Relative imports use .js extensions
* Updated Telemetry export at the three entry points
* Updated Tests live in __test__/, never in src/
* Updated Verification drift is a signal to weigh, never a gate
* Updated integrity frontmatter family
* Updated okfit sync is the one command that regenerates every derived-content family
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Added A pattern in a style rule can hang okfit
* Updated A plugin is a module the project declares, and declaring it is trusting it
* Updated AI Plugins
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Core
* Updated MCP
* Updated Plugin
* Updated SDK
* Added Style rule
* Added Style rules are plugin data
* Updated The plugin contract
* Updated Workspace
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale, style
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Updated A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated A body digest inside generated detects real drift, not a rewritten date
* Updated A cited file that other checkouts cannot see is a lint, split by whether it is ignored
* Updated A comment in a document suppresses lint findings, never conformance ones, and one that suppresses nothing is reported
* Updated A concept outside the repository is a typed failure
* Updated A confined read can still be redirected on macOS and Windows
* Updated A fix travels on its diagnostic, and one planner and one writer apply it
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated A non-empty actors list is an allowlist and okfit never stores emails
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated A profile resolves from a path or a package, inside the repository that names it
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated A refused link is classified by the file's whole real path
* Updated A regular expression in a Markdown rule's settings can hang okfit
* Updated A shared @okfit/engine package replaces cli-as-copy-contract
* Updated A walk past maxDepth fails typed, never silently truncates
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Betterleaks alone judges secrets, by the project's rules in every bundle
* Updated Code that changed since a concept was verified is its own quiet signal, apart from drift
* Updated Commits are conventional, DCO signed, never on main
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated Every okfit digest lives in one integrity family, outside the spec's families
* Updated Exactly one Project concept, at the bundle root
* Updated Exit codes are a fixed six-value total order
* Updated Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions
* Updated Ghost workspace
* Updated Human actor ids resolve through a five-step fallback order
* Updated Integration worlds, from okfit's own repository to a city-guide organization
* Updated Markdown outside the bundles is linted only where the project's config asks
* Updated Markdown that is not a concept is skipped, not an error
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated Mount bundles in CI
* Updated Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Profile code runs only where the consumer's own config lets it, and false wins
* Updated Publish the VS Code extension
* Updated Repository resources are classified by where they resolve
* Updated Several bundles, mounted bundles and visibility
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The MCP server is Effect-native and speaks the legacy protocol era
* Updated The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated The declared OKF version gates the v0.2 fallbacks
* Updated The engine version, not the producer version, is what a report is compared on
* Updated The fact graph is the kit's @effected/facts, a contract over effect/reactivity
* Updated The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load
* Updated The language server runs the reference vscode-languageserver library behind an Effect transport seam
* Updated The language server serves every present bundle, one bundle per document, chosen by path
* Updated The root index's metadata is read and kept
* Updated The software-project vocabulary grows from what migrations could not express
* Updated The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
* Updated Tool packages pin the kit exactly; libraries keep carets and peers
* Updated VS Code Extension
* Updated mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository
* Updated okfit
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated okfit manages only the checkouts that declare a kind, and shares nothing with silk's .repos/
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated okfit's own frontmatter keys carry the x-okfit- prefix
* Updated pnpm Plugin
* Updated process reads confined to the CLI's boundary files
* Updated scratchpad
* Updated stale --verify rolls stale_after forward, and plain verify never does

## 2026-12-29

* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A fix travels on its diagnostic, and one planner and one writer apply it
* Added A plugin is a module the project declares, and declaring it is trusting it
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated A profile resolves from a path or a package, inside the repository that names it
* Updated Agent plugin hooks contract
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule
* Updated Exactly one Project concept, at the bundle root
* Updated Exit codes are a fixed six-value total order
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated Interactive prompts are gated by audience and terminal, and the audience refuses nothing
* Updated Markdown outside the bundles is linted only where the project's config asks
* Updated Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Profile code runs only where the consumer's own config lets it, and false wins
* Updated The local config file is a project-tier overlay, never part of discovery
* Added The plugin contract
* Updated The software-project profile ships ten document shapes with their lints off
* Updated Work is planned as slices toward end-state worlds, and every feature is represented in the fact graph before its logic
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Added An editor may need a restart to see that a plugin can load now
* Updated CLI
* Updated Core
* Updated Document shape
* Updated Engine
* Updated Integration worlds, from okfit's own repository to a city-guide organization
* Updated LSP
* Added Plugin
* Added Profile
* Updated Profiles
* Added SDK
* Updated VS Code Extension
* Updated Workspace
* Updated okfit
* Updated scratchpad
* Updated An edit to a file that a plugin's module imports is not seen until a restart
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent

## 2026-12-28

* Updated Agent plugin hooks contract
* Updated The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds
* Updated The language server serves every present bundle, one bundle per document, chosen by path

## 2026-12-27

* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated Core
* Updated Engine
* Updated Profiles
* Updated Several bundles, mounted bundles and visibility
* Updated The profile contract
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Updated LSP
* Updated Telemetry export at the three entry points
* Updated The language server serves every present bundle, one bundle per document, chosen by path
* Updated Two narrow interrupt windows in the LSP session registry are documented, not closed
* Updated Agent plugin hooks contract
* Updated The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A bundle's project root is its own, and a reference root widens what okfit may read
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Checkout
* Updated VS Code Extension
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated MCP
* Updated Tests run in tiers chosen by file name and three named lists, and e2e children run built siblings
* Added The programs ship bundled, and the libraries do not
* Updated Tool packages pin the kit exactly; libraries keep carets and peers
* Updated AI Plugins
* Updated A file that is not valid UTF-8 is refused by name, never rewritten
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself
* Updated The language and MCP servers survive a stray crash once serving, and exit on one before
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated Code that changed since a concept was verified is its own quiet signal, apart from drift
* Added Some changes to cited code are seen late or not at all
* Updated integrity frontmatter family
* Updated A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated CLI

## 2026-12-26

* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated A profile resolves from a path or a package, inside the repository that names it
* Updated AI Plugins
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Engine
* Updated MCP
* Updated Markdown outside the bundles is linted only where the project's config asks
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Profile code runs only where the consumer's own config lets it, and false wins
* Updated Repository resources are classified by where they resolve
* Updated Telemetry export at the three entry points
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself
* Updated The software-project profile ships ten document shapes with their lints off
* Updated Time is an explicit argument, never a Clock service
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract

## 2026-12-25

* Updated A fix travels on its diagnostic, and one planner and one writer apply it
* Updated Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Repository resources are classified by where they resolve
* Updated Run a review agent in CI over mounted bundles
* Updated Time is an explicit argument, never a Clock service
* Updated scratchpad
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated Engine
* Updated Core
* Updated okfit config file schema
* Updated CLI
* Updated A profile resolves from a path or a package, inside the repository that names it
* Updated LSP
* Updated MCP
* Updated okfit-mcp — MCP tool and resource contract
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent

## 2026-12-24

* Updated Code that changed since a concept was verified is its own quiet signal, apart from drift
* Updated integrity frontmatter family
* Added Every paragraph and list item is one source line
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A fix travels on its diagnostic, and one planner and one writer apply it
* Updated AI Plugins
* Updated CLI
* Updated Core
* Updated Engine
* Updated LSP
* Updated MCP
* Added Markdown outside the bundles is linted only where the project's config asks
* Added Repository scope
* Updated The MCP server writes through one tool, and only the two safe migration fixes
* Updated The language server serves every present bundle, one bundle per document, chosen by path
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Updated VS Code Extension
* Updated Engine
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated Publish the VS Code extension
* Updated Tests run in tiers chosen by file name and three named lists, and e2e children run built siblings
* Updated pnpm Plugin
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated A verification is bound to the content it covered
* Updated An unknown status is not current knowledge
* Updated Exit codes are a fixed six-value total order
* Updated stale --verify rolls stale_after forward, and plain verify never does
* Updated The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load
* Updated Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Profile code runs only where the consumer's own config lets it, and false wins
* Updated The profile contract
* Updated Agent plugin hooks contract
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Workspace
* Updated A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agent plugin hooks contract
* Updated The software-project profile ships ten document shapes with their lints off
* Updated Profiles
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated Repository resources are classified by where they resolve
* Updated Telemetry export at the three entry points
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout

## 2026-12-23

* Updated A profile resolves from a path or a package, inside the repository that names it
* Updated Engine
* Updated Profile code runs only where the consumer's own config lets it, and false wins
* Updated VS Code Extension
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated okfit config file schema
* Updated A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
* Updated A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated Exactly one Project concept, at the bundle root
* Updated Exit codes are a fixed six-value total order
* Updated Interactive prompts are gated by audience and terminal, and the audience refuses nothing but a profile-code grant
* Updated Markdown that is not a concept is skipped, not an error
* Updated Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings
* Updated The MCP server writes through one tool, and only the two safe migration fixes
* Updated The fact graph is the kit's @effected/facts, a contract over effect/reactivity
* Updated Workspace
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated okfit-mcp — MCP tool and resource contract
* Added Integration worlds, from okfit's own repository to a city-guide organization
* Added Work is planned as slices toward end-state worlds, and every feature is represented in the fact graph before its logic
* Updated A bundle is a path, and a mount is how it gets there
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated The carrier keeps its front ends' bin names, proven under allowSharedBins
* Updated The language and MCP servers survive a stray crash once serving, and exit on one before
* Updated The software-project vocabulary grows a second time from the effected and tsdoctor migrations
* Updated The software-project vocabulary grows a third time from the silk action migrations
* Updated The software-project vocabulary grows from what migrations could not express
* Updated mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository
* Updated okfit manages only the checkouts that declare a kind, and shares nothing with silk's .repos/
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated Core
* Updated Core
* Updated The profile contract
* Updated LSP
* Updated MCP
* Updated Several bundles, mounted bundles and visibility
* Updated The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The language server serves every present bundle, one bundle per document, chosen by path
* Updated Two narrow interrupt windows in the LSP session registry are documented, not closed
* Updated Tests live in __test__/, never in src/
* Updated Tests run in tiers chosen by file name and three named lists, and e2e children run built siblings
* Updated Contributor guide -- making a pull request
* Updated AI Plugins
* Updated A bundle's project root is its own, and a reference root widens what okfit may read
* Updated A cited file that other checkouts cannot see is a lint, split by whether it is ignored
* Updated A concept outside the repository is a typed failure
* Updated A file that is not valid UTF-8 is refused by name, never rewritten
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated A refused link is classified by the file's whole real path
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule
* Updated Heading anchors match github-slugger, through the kit's slugger
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Telemetry export at the three entry points
* Updated The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load
* Updated The local config file is a project-tier overlay, never part of discovery
* Updated The plugin declares a minimum CLI version and the context envelope reports the CLI's
* Updated The software-project profile ships ten document shapes with their lints off
* Updated The software-project vocabulary grows a fourth time from open migration findings
* Updated The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
* Updated Tool packages pin the kit exactly; libraries keep carets and peers
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated okfit's own frontmatter keys carry the x-okfit- prefix
* Added A regular expression in a markdown rule's settings can hang okfit
* Added A comment in a document suppresses lint findings, never conformance ones, and one that suppresses nothing is reported
* Added Betterleaks alone judges secrets, by the project's rules in every bundle
* Added Secrets are not checked on macOS
* Added The Betterleaks SDK scans this bundle in about 20 ms after a start of about 260 ms, with no network
* Added A project that adds the Betterleaks SDK can fail to install with npm ci or Yarn
* Added A fix travels on its diagnostic, and one planner and one writer apply it
* Added Document shape
* Updated Profiles
* Updated Mount bundles in CI
* Added Routers point into bundles and import nothing from a mount
* Added Run a review agent in CI over mounted bundles
* Added The config marks a bundle private, and okfit never looks its visibility up
* Added Code that changed since a concept was verified is its own quiet signal, apart from drift
* Updated integrity frontmatter family
* Updated A verification is bound to the content it covered
* Updated An unknown status is not current knowledge
* Updated stale --verify rolls stale_after forward, and plain verify never does
* Added Markdown outside the bundles is linted only where the project's config asks
* Added Repository scope

## 2026-12-22

* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated CLI
* Updated Engine
* Updated Several bundles, mounted bundles and visibility
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated MCP
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated Exit codes are a fixed six-value total order
* Updated Some commands still need one bundle, and sync --publication reads sources from its own bundle only
* Updated The language server serves every present bundle, one bundle per document, chosen by path
* Updated okfit mv does not follow a relative path into another bundle from frontmatter
* Updated A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated Profiles
* Updated Some commands still need one bundle
* Updated okfit config file schema
* Updated Engine
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated Agent plugin hooks contract
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings
* Updated Workspace
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated Core
* Updated Engine
* Updated The profile contract
* Updated okfit config file schema
* Updated Markdown that is not a concept is skipped, not an error
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated integrity frontmatter family
* Added The software-project profile ships ten document shapes with their lints off
* Updated LSP
* Updated LSP
* Updated The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load

## 2026-12-21

* Updated A profile resolves from a path or a package, inside the repository that names it
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Engine
* Updated Exit codes are a fixed six-value total order
* Updated LSP
* Added Profile code also needs a grant the user made on this machine, and an agent cannot make one
* Updated Profile code runs only where the consumer's own config lets it, and false wins
* Added The guard that keeps agents from granting profile code reads a shell command, not what a script, an alias or an environment file holds
* Updated VS Code Extension
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Updated Interactive prompts are gated by audience and terminal, and the audience refuses nothing but a profile-code grant
* Added A profile is a manifest plus an optional module that gets okfit's runtime as an argument
* Updated Core
* Updated Profiles
* Added The profile contract
* Updated A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
* Updated A bundle is a path, and a mount is how it gets there
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A bundle's project root is its own, and a reference root widens what okfit may read
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A cited file that other checkouts cannot see is a lint, split by whether it is ignored
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated AI Plugins
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule
* Updated Heading anchors match github-slugger, through the kit's slugger
* Updated Several bundles, mounted bundles and visibility
* Updated Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings
* Updated The MCP server writes through one tool, and only the two safe migration fixes
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated The carrier keeps its front ends' bin names, proven under allowSharedBins
* Updated The fact graph is the kit's @effected/facts, a contract over effect/reactivity
* Updated The language and MCP servers survive a stray crash once serving, and exit on one before
* Updated The plugin declares a minimum CLI version and the context envelope reports the CLI's
* Updated The software-project vocabulary grows a fourth time from open migration findings
* Updated The software-project vocabulary grows a second time from the effected and tsdoctor migrations
* Updated The software-project vocabulary grows a third time from the silk action migrations
* Updated The software-project vocabulary grows from what migrations could not express
* Updated mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated okfit manages only the checkouts that declare a kind, and shares nothing with silk's .repos/

## 2026-12-20

* Updated A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A bundle's project root is its own, and a reference root widens what okfit may read
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A documentation site at okfit.dev
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated AI Plugins
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agent plugin hooks contract
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated Core
* Updated Engine
* Updated Profiles
* Updated Several bundles, mounted bundles and visibility
* Updated Sub-package READMEs
* Updated Telemetry export at the three entry points
* Updated The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
* Updated VS Code Extension
* Updated Workspace
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated okfit config file schema
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated okfit-mcp — MCP tool and resource contract
* Updated Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule
* Updated Exactly one Project concept, at the bundle root
* Updated A refused link is classified by the file's whole real path
* Updated Core
* Updated Engine
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Added A confined read can still be redirected on macOS and Windows
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Exit codes are a fixed six-value total order
* Updated Markdown that is not a concept is skipped, not an error
* Updated The MCP server writes through one tool, and only the two safe migration fixes
* Updated okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
* Updated okfit-mcp — MCP tool and resource contract
* Updated Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings
* Updated The fact graph is the kit's @effected/facts, a contract over effect/reactivity
* Added A profile resolves from a path or a package, inside the repository that names it
* Added Profile code runs only where the consumer's own config lets it, and false wins
* Updated The local config file is a project-tier overlay, never part of discovery
* Updated LSP
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain

## 2026-12-19

* Updated Engine
* Updated Markdown that is not a concept is skipped, not an error
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated Agent plugin hooks contract
* Updated Core
* Updated The MCP server writes through one tool, and only the two safe migration fixes
* Updated okfit-mcp — MCP tool and resource contract
* Updated okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
* Updated CLI
* Updated okfit-mcp — MCP tool and resource contract
* Updated The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
* Updated okfit config file schema
* Updated AI Plugins
* Updated Agent plugin hooks contract
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Updated A bundle's project root is its own, and a reference root widens what okfit may read
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated Several bundles, mounted bundles and visibility
* Updated The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
* Updated okfit-mcp — MCP tool and resource contract
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated Engine
* Updated Reference root
* Updated Profiles
* Updated okfit config file schema
* Updated Core
* Updated The fact graph is okfit's own contract over effect/reactivity, kept inside one folder
* Updated Telemetry export at the three entry points
* Updated VS Code Extension
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated Engine
* Updated The fact graph is the kit's @effected/facts, a contract over effect/reactivity
* Updated Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings
* Added A confined read can still be redirected on macOS and Windows
* Updated Exit codes are a fixed six-value total order
* Updated A documentation site at okfit.dev
* Updated Sub-package READMEs
* Updated Workspace
* Removed Website, User docs live under /docs; package hierarchies live at the site root beside their generated API and Documentation site: the in-repo RSPress site is gone and okfit-dev/website will rebuild it

## 2026-12-18

* Updated The fact graph is okfit's own contract over effect/reactivity, kept inside one folder
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated Core
* Updated Engine
* Updated Telemetry export at the three entry points
* Updated Engine
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated VS Code Extension
* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated Core

## 2026-12-14

* Updated Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings

## 2026-12-13

* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A deprecated concept's replacement is followed
* Updated CLI
* Updated Engine
* Updated Time is an explicit argument, never a Clock service
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit-mcp — MCP tool and resource contract

## 2026-12-12

* Updated A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated A cited file that other checkouts cannot see is a lint, split by whether it is ignored
* Updated A deprecated concept's replacement is followed
* Updated A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Updated CLI
* Updated Core
* Updated Engine
* Updated Heading anchors match github-slugger, through the kit's slugger
* Updated LSP
* Updated MCP
* Updated Profiles
* Updated Telemetry export at the three entry points
* Updated Time is an explicit argument, never a Clock service
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit-mcp — MCP tool and resource contract
* Updated A body digest inside generated detects real drift, not a rewritten date

## 2026-12-11

* Updated Telemetry export at the three entry points
* Updated okfit-mcp — MCP tool and resource contract
* Updated LSP
* Added A check is declared in core as data with an Effect run, and the engine reruns it by what it read
* Updated Core
* Updated Engine
* Updated MCP
* Updated Profiles
* Updated The fact graph is okfit's own contract over effect/reactivity, kept inside one folder

## 2026-12-10

* Updated Contributor guide -- making a pull request
* Updated Tests live in __test__/, never in src/
* Added Tests run in tiers chosen by file name and two named lists, and e2e children run built siblings
* Updated Workspace
* Updated scratchpad

## 2026-12-09

* Updated Engine
* Updated LSP
* Updated Telemetry export at the three entry points

## 2026-12-08

* Updated CLI
* Updated Engine
* Updated MCP
* Updated Telemetry export at the three entry points
* Updated The fact graph is okfit's own contract over effect/reactivity, kept inside one folder
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated LSP
* Updated Repository resources are classified by where they resolve
* Added The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load
* Updated The language server serves every present bundle, one bundle per document, chosen by path
* Updated Two narrow interrupt windows in the LSP session registry are documented, not closed
* Updated Several bundles, mounted bundles and visibility
* Updated The VS Code extension serves one bundle

## 2026-12-07

* Updated The fact graph is okfit's own contract over effect/reactivity, kept inside one folder
* Updated CLI
* Updated Engine
* Updated LSP
* Updated MCP
* Added Telemetry export at the three entry points

## 2026-12-06

* Updated Engine
* Added The fact graph is okfit's own contract over effect/reactivity, kept inside one folder

## 2026-12-05

* Updated okfit-mcp — MCP tool and resource contract
* Updated Several bundles, mounted bundles and visibility
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated LSP
* Updated MCP
* Updated The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The VS Code extension serves one bundle
* Added The language server serves every present bundle, one bundle per document, chosen by path
* Updated VS Code Extension
* Updated Engine
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
* Updated Agent plugin hooks contract
* Added A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
* Updated CLI
* Updated Some commands still need one bundle, and sync --publication reads sources from its own bundle only
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout

## 2026-12-04

* Updated Agent plugin hooks contract
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated Engine
* Updated LSP
* Updated MCP
* Updated Several bundles, mounted bundles and visibility
* Added The MCP server serves the bundle set one bundle per call, chosen by a bundle input
* Updated The language server and the VS Code extension serve one bundle
* Updated VS Code Extension
* Updated okfit-mcp — MCP tool and resource contract
* Updated AI Plugins
* Updated Ghost workspace
* Updated scratchpad

## 2026-12-03

* Updated A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
* Updated Agent plugin hooks contract
* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated The validate hook fires PostToolUse, not PreToolUse
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated Workspace
* Updated okfit config file schema
* Updated AI Plugins
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated CLI
* Updated Engine
* Updated Several bundles, mounted bundles and visibility
* Updated mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository
* Added okfit bundles settle follows each submitted pull request until it lands, repairing it by a lease-guarded rebuild and handing real conflicts to the agent
* Updated okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent

## 2026-12-02

* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Updated AI Plugins
* Updated CLI
* Updated Engine
* Updated Several bundles, mounted bundles and visibility
* Updated Profiles
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated Agent plugin hooks contract
* Updated A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
* Added The access guard does not read PowerShell or input sent to a running shell
* Added The access guard does not read a write target built from an expansion

## 2026-12-01

* Updated Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Added A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
* Updated AI Plugins
* Updated Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Updated Agent plugin hooks contract
* Updated Several bundles, mounted bundles and visibility
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Added pnpm Plugin
* Updated okfit config file schema
* Updated A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Updated Agents submit per task and generated files are regenerated, not merged
* Updated mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository
* Added okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale

## 2026-11-30

* Updated okfit config file schema
* Updated Exit codes are a fixed six-value total order
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated A bundle is a path, and a mount is how it gets there
* Updated A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Updated CLI
* Updated Engine
* Added Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
* Added Mount bundles in CI
* Updated Several bundles, mounted bundles and visibility
* Added mount holds a submodule's pin, update moves and stages it, and okfit never commits
* Added okfit manages only the checkouts that declare a kind, and shares nothing with silk's .repos/
* Updated Agent plugin hooks contract
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated Repository resources are classified by where they resolve
* Updated okfit-mcp — MCP tool and resource contract

## 2026-11-29

* Added A bundle is a path, and a mount is how it gets there
* Added A bundle's own config governs validation and the consumer's governs presence, location, access and context
* Added A bundle's project root is its own, and a reference root widens what okfit may read
* Added A file that is not valid UTF-8 is refused by name, never rewritten
* Added A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
* Added A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
* Added A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
* Added A refused link is classified by the file's whole real path
* Added A shell write into a bundle of a set with no bundle of its own is not validated
* Added Access is read or read-write, and okfit's own writers refuse a read-only bundle
* Added Agents submit per task and generated files are regenerated, not merged
* Added Bundle set
* Added Checkout
* Added Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule
* Added Knowledge repository
* Added Reference root
* Added Several bundles, mounted bundles and visibility
* Added Some commands act on one bundle and need --bundle when several are present
* Added The MCP server, the language server and the VS Code extension serve one bundle
* Added The local config file is a project-tier overlay, never part of discovery
* Added The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
* Added okfit mv does not rewrite references held by other bundles
* Updated AI Plugins
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated Core
* Updated Engine
* Updated Exit codes are a fixed six-value total order
* Updated LSP
* Updated MCP
* Updated Repository resources are classified by where they resolve
* Updated The validate hook fires PostToolUse, not PreToolUse
* Updated VS Code Extension
* Updated okfit
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract

## 2026-11-28

* Updated CLI
* Updated Engine
* Updated Generated.at is the author date of the last commit that changed the body
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated Every okfit digest lives in one integrity family, outside the spec's families
* Updated A verification is bound to the content it covered
* Updated LSP
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated MCP
* Updated okfit-mcp — MCP tool and resource contract
* Updated AI Plugins
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Added The MCP server writes through one tool, and only the two safe migration fixes
* Updated The language and MCP servers survive a stray crash once serving, and exit on one before

## 2026-11-27

* Updated Core
* Updated Loading never fails a concept for a bad family
* Updated LSP
* Updated okfit config file schema
* Updated Heading anchors match github-slugger, through the kit's slugger
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated The declared OKF version gates the v0.2 fallbacks
* Updated The root index's metadata is read and kept
* Updated Markdown that is not a concept is skipped, not an error
* Updated okfit-mcp — MCP tool and resource contract
* Updated Engine
* Updated Generated.at is the author date of the last commit that changed the body

## 2026-11-26

* Updated A verification is bound to the content it covered
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated An unknown status is not current knowledge
* Updated Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions
* Updated stale --verify rolls stale_after forward, and plain verify never does
* Updated Engine
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated Core
* Updated Markdown that is not a concept is skipped, not an error
* Updated okfit config file schema
* Updated MCP
* Updated okfit-mcp — MCP tool and resource contract
* Updated A concept outside the repository is a typed failure

## 2026-11-25

* Updated AI Plugins
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Core
* Updated Engine
* Updated Markdown that is not a concept is skipped, not an error
* Updated Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated A verification is bound to the content it covered
* Updated Every okfit digest lives in one integrity family, outside the spec's families
* Updated Generated.at is the author date of the last commit that changed the body
* Updated LSP
* Updated Repository resources are classified by where they resolve
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest
* Updated okfit's own frontmatter keys carry the x-okfit- prefix
* Updated stale --verify rolls stale_after forward, and plain verify never does
* Updated An unknown status is not current knowledge

## 2026-11-24

* Updated A cited file that other checkouts cannot see is a lint, split by whether it is ignored
* Added A deprecated concept's replacement is followed
* Added An unknown status is not current knowledge
* Updated CLI
* Updated Core
* Updated Engine
* Updated LSP
* Updated Loading never fails a concept for a bad family
* Updated MCP
* Updated Markdown that is not a concept is skipped, not an error
* Updated Profiles
* Added Repository resources are classified by where they resolve
* Updated The declared OKF version gates the v0.2 fallbacks
* Updated The root index's metadata is read and kept
* Updated VS Code Extension
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Updated stale --verify rolls stale_after forward, and plain verify never does
* Updated A verification is bound to the content it covered
* Updated Every okfit digest lives in one integrity family, outside the spec's families
* Updated Verification drift is a signal to weigh, never a gate
* Updated integrity frontmatter family
* Updated Generated.at is the author date of the last commit that changed the body
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest
* Updated A shared @okfit/engine package replaces cli-as-copy-contract
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The engine version, not the producer version, is what a report is compared on
* Updated The language and MCP servers survive a stray crash once serving, and exit on one before
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated AI Plugins
* Updated Agent plugin hooks contract
* Added Migration to a newer OKF version is a report on validate, with two safe fixes
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated A body digest inside generated detects real drift, not a rewritten date
* Updated Open Knowledge Format v0.3 specification
* Updated The MCP server is Effect-native and speaks the legacy protocol era
* Updated The validate hook fires PostToolUse, not PreToolUse
* Updated okfit
* Updated A concept outside the repository is a typed failure
* Updated A documentation site at okfit.dev
* Updated A non-empty actors list is an allow-list and okfit never stores emails
* Updated A walk past maxDepth fails typed, never silently truncates
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Bundle, Graph, Derive, and Validate are static facades, not services
* Updated Commits are conventional, DCO signed, never on main
* Updated Concept files are named for their topic; ids stay paths
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated Contributor guide -- making a pull request
* Updated Contributor guides
* Updated Documentation site
* Updated Effect v4 pinned to catalog:effected
* Updated Exactly one Project concept, at the bundle root
* Updated Exit codes are a fixed six-value total order
* Updated Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions
* Updated Ghost workspace
* Updated Heading anchors match github-slugger, through the kit's slugger
* Updated Human actor ids resolve through a five-step fallback order
* Updated Interactive prompts are gated by audience and terminal, and the audience never refuses a command
* Updated Never flip private in a source package.json
* Updated No process.cwd() or environment reads in profiles
* Updated One engine query layer serves the MCP tools, the CLI and the verify picker
* Updated Plugin
* Updated Publish the VS Code extension
* Updated Relative imports use .js extensions
* Updated Repository README
* Updated Sub-package READMEs
* Updated Tests live in __test__/, never in src/
* Updated The VS Code extension lives at vscode/, not under plugins/ or packages/
* Updated The carrier keeps its front ends' bin names, proven under allowSharedBins
* Updated The language server runs the reference vscode-languageserver library behind an Effect transport seam
* Updated The plugin declares a minimum CLI version and the context envelope reports the CLI's
* Updated The software-project vocabulary grows a fourth time from open migration findings
* Updated The software-project vocabulary grows a second time from the effected and tsdoctor migrations
* Updated The software-project vocabulary grows a third time from the silk action migrations
* Updated The software-project vocabulary grows from what migrations could not express
* Updated Time is an explicit argument, never a Clock service
* Updated Tool packages pin the kit exactly; libraries keep carets and peers
* Updated Two narrow interrupt windows in the LSP session registry are documented, not closed
* Updated Uncommitted provenance is the caller's to interpret
* Updated User docs live under /docs; package hierarchies live at the site root beside their generated API
* Updated Website
* Updated Workspace
* Updated okfit sync is the one command that regenerates every derived-content family
* Updated okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
* Updated process reads confined to the CLI's boundary files
* Updated scratchpad
* Added okfit's own frontmatter keys carry the x-okfit- prefix

## 2026-11-23

* Updated A concept outside the repository is a typed failure
* Updated Core
* Updated Engine
* Updated LSP
* Updated Loading never fails a concept for a bad family
* Added Markdown that is not a concept is skipped, not an error
* Added The declared OKF version gates the v0.2 fallbacks
* Added The root index's metadata is read and kept
* Updated VS Code Extension
* Updated okfit config file schema
* Updated Interactive prompts are gated by audience and terminal, and the audience never refuses a command
* Updated The software-project vocabulary grows from what migrations could not express
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest

## 2026-11-21

* Updated Profiles
* Updated CLI
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest
* Updated Interactive prompts are gated by audience and terminal, and the audience never refuses a command
* Updated Workspace
* Added A concept outside the repository is a typed failure
* Added A cited file that other checkouts cannot see is a lint, split by whether it is ignored
* Updated Engine
* Updated okfit config file schema
* Added The plugin declares a minimum CLI version and the context envelope reports the CLI's
* Added The software-project vocabulary grows a fourth time from open migration findings
* Updated The software-project vocabulary grows from what migrations could not express

## 2026-11-13

* Updated Plugin
* Updated The carrier keeps its front ends' bin names, proven under allowSharedBins
* Updated Workspace

## 2026-11-12

* Added Tool packages pin the kit exactly; libraries keep carets and peers

## 2026-11-09

* Updated Website

## 2026-11-08

* Updated Contributor guide -- making a pull request
* Updated Ghost workspace
* Updated Never flip private in a source package.json
* Updated Plugin
* Updated Tests live in __test__/, never in src/
* Updated User docs live under /docs; package hierarchies live at the site root beside their generated API
* Updated Website
* Updated Workspace
* Updated scratchpad
* Updated Core

## 2026-11-05

* Updated okfit config file schema
* Updated okfit-mcp — MCP tool and resource contract
* Added Heading anchors match github-slugger, through the kit's slugger

## 2026-11-02

* Updated A shared @okfit/engine package replaces cli-as-copy-contract
* Updated CLI
* Updated Engine
* Updated Interactive prompts are gated by audience and terminal, and the audience never refuses a command
* Updated LSP
* Updated MCP
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The engine version, not the producer version, is what a report is compared on
* Updated The language and MCP servers survive a stray crash once serving, and exit on one before
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated okfit-mcp — MCP tool and resource contract
* Updated process reads confined to the CLI's boundary files

## 2026-10-31

* Updated Effect v4 pinned to catalog:effected
* Updated Engine
* Updated LSP
* Updated MCP
* Updated Profiles
* Updated Workspace
* Updated scratchpad
* Updated Every okfit digest lives in one integrity family, outside the spec's families
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first

## 2026-10-28

* Updated Engine
* Updated Profiles

## 2026-10-27

* Updated Engine
* Updated Profiles
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The engine version, not the producer version, is what a report is compared on
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit-mcp — MCP tool and resource contract

## 2026-10-25

* Updated AI Plugins
* Updated Agent plugin hooks contract
* Updated Engine
* Updated Profiles
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest
* Updated A non-empty actors list is an allow-list and okfit never stores emails
* Updated A verification is bound to the content it covered
* Updated Concept files are named for their topic; ids stay paths
* Updated Every okfit digest lives in one integrity family, outside the spec's families
* Updated Verification drift is a signal to weigh, never a gate
* Updated stale --verify rolls stale_after forward, and plain verify never does

## 2026-10-12

* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale

## 2026-10-11

* Updated A body digest inside generated detects real drift, not a rewritten date
* Added A verification is bound to the content it covered
* Updated AI Plugins
* Updated Agent plugin hooks contract
* Updated CLI
* Updated Core
* Updated Engine
* Added Every okfit digest lives in one integrity family, outside the spec's families
* Updated Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions
* Updated Human actor ids resolve through a four-step fallback order
* Updated LSP
* Updated MCP
* Updated Profiles
* Added Verification drift is a signal to weigh, never a gate
* Added integrity frontmatter family
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated okfit config file schema
* Updated okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest
* Updated okfit verify edits frontmatter by textual splice, never by re-serialisation
* Updated okfit-mcp — MCP tool and resource contract
* Updated stale --verify rolls stale_after forward, and plain verify never does
* Updated VS Code Extension
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
* Updated okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
* Added A non-empty actors list is an allow-list and okfit never stores emails
* Updated Human actor ids resolve through a five-step fallback order
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated The validate hook fires PostToolUse, not PreToolUse
* Added Concept files are named for their topic; ids stay paths
* Updated A documentation site at okfit.dev
* Updated Interactive prompts are gated by audience and terminal, and the audience never refuses a command
* Updated Plugin
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The software-project vocabulary grows a second time from the effected and tsdoctor migrations
* Updated Website
* Updated Workspace
* Updated process reads confined to the CLI's boundary files
* Updated A shared @okfit/engine package replaces cli-as-copy-contract
* Updated A walk past maxDepth fails typed, never silently truncates
* Updated Tests live in __test__/, never in src/
* Updated The engine version, not the producer version, is what a report is compared on
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents

## 2026-10-09

* Updated CLI
* Updated Engine
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Added stale --verify rolls stale_after forward, and plain verify never does

## 2026-10-06

* Added AI Plugins
* Updated Agent plugin hooks contract
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated LSP
* Updated Never flip private in a source package.json
* Updated Plugin
* Updated Repository README
* Updated Tests live in __test__/, never in src/
* Updated The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Updated The VS Code extension lives at vscode/, not under plugins/ or packages/
* Updated VS Code Extension
* Updated Website
* Updated Workspace
* Updated okfit
* Updated scratchpad

## 2026-10-05

* Updated CLI
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated MCP
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated okfit-mcp — MCP tool and resource contract
* Updated Plugin
* Added The carrier keeps its front ends' bin names, proven under allowSharedBins
* Updated Workspace
* Updated LSP
* Added The language and MCP servers survive a stray crash once serving, and exit on one before
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Engine
* Updated VS Code Extension
* Updated Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions

## 2026-10-03

* Updated MCP
* Updated Profiles
* Updated okfit-mcp — MCP tool and resource contract
* Updated Claude Code Plugin
* Added Contributor guide -- making a pull request
* Added Contributor guides
* Added Documentation site
* Added Repository README
* Added Sub-package READMEs
* Updated okfit config file schema
* Updated LSP
* Updated VS Code Extension
* Updated Engine

## 2026-10-02

* Updated okfit config file schema
* Updated Core
* Updated Engine
* Updated Profiles
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale

## 2026-10-01

* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale
* Updated CLI
* Updated Engine
* Added Interactive prompts are gated by audience and terminal, and the audience never refuses a command
* Updated process reads confined to the CLI's boundary files

## 2026-09-30

* Updated CLI
* Updated Engine
* Updated MCP
* Added One engine query layer serves the MCP tools, the CLI and the verify picker
* Updated okfit CLI — validate, init, context, verify, query, sync, lint, graph, stale

## 2026-09-29

* Added A documentation site at okfit.dev
* Added User docs live under /docs; package hierarchies live at the site root beside their generated API
* Added Website
* Updated Workspace

## 2026-09-28

* Updated CLI
* Updated Effect v4 pinned to catalog:effect
* Updated MCP
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated The language server runs the reference vscode-languageserver library behind an Effect transport seam
* Updated Workspace
* Updated okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents

## 2026-09-24

* Updated CLI
* Updated Engine
* Updated LSP
* Updated MCP
* Updated The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated Workspace
* Added okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents
* Updated okfit-mcp — MCP tool and resource contract
* Updated process reads confined to the CLI's boundary files
* Updated A shared @okfit/engine package replaces cli-as-copy-contract
* Updated Core
* Updated Plugin
* Updated The engine version, not the producer version, is what a report is compared on
* Updated okfit CLI — validate, init, context, verify, sync, lint, graph, stale
* Updated okfit config file schema

## 2026-09-23

* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Claude Code Plugin
* Added LSP
* Updated Plugin
* Added The language server runs the reference vscode-languageserver library behind an Effect transport seam
* Updated Workspace
* Added The phase 3 language server does not reload a changed config or clear a dropped session's diagnostics
* Updated Claude Code plugin hooks contract
* Updated Core
* Updated Engine
* Updated Profiles
* Added The PostToolUse hook keeps only conformance blocking and the generated.by check, once the language server delivers lint and profile findings
* Added Two narrow interrupt windows in the LSP session registry are documented, not closed
* Added Publish the VS Code extension
* Added The VS Code extension lives at vscode/, not under plugins/ or packages/
* Added VS Code Extension
* Added Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions

## 2026-09-22

* Updated okfit CLI — validate, init, context, verify, sync, lint, graph, stale
* Updated okfit-mcp — MCP tool and resource contract
* Updated An @okfit/lsp language server and a VS Code extension over the shared engine
* Updated Engine
* Added Ghost workspace
* Updated Workspace
* Added scratchpad

## 2026-09-20

* Updated MCP
* Added The MCP server is Effect-native and lists the stateless 2026-07-28 adapter first
* Updated okfit-mcp — MCP tool and resource contract

## 2026-09-16

* Updated CLI
* Updated Engine
* Updated MCP
* Updated Plugin
* Updated okfit CLI — validate, init, context, verify, sync, lint, graph, stale
* Updated okfit-mcp — MCP tool and resource contract
* Updated Core
* Added The engine version, not the producer version, is what a report is compared on
* Updated okfit config file schema
* Added okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
* Added okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest

## 2026-09-15

* Updated okfit config file schema

## 2026-09-14

* Added The software-project vocabulary grows a third time from the silk action migrations

## 2026-09-13

* Added The software-project vocabulary grows from what migrations could not express

## 2026-09-12

* Updated okfit config file schema

## 2026-09-09

* Added A shared @okfit/engine package replaces cli-as-copy-contract
* Updated CLI
* Added Engine
* Updated MCP
* Updated Plugin

## 2026-09-08

* Updated A walk past maxDepth fails typed, never silently truncates
* Updated Config discovery follows the config-dir convention
* Added Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain

## 2026-09-07

* Shipped okfit verify: a human-run command that appends a verified attestation by textual splice.
* Moved config discovery to the config-dir convention and published a SchemaStore-compatible JSON Schema for okfit.toml.

## 2026-09-06

* Initialized the bundle with the software-project profile
* Implemented the MCP server: six read-only tools, static concept resources, replacing the phase-1 stub.
