---
type: Interface
title: Telemetry export at the three entry points
description: How okfit, okfit-mcp and okfit-lsp export traces, metrics and logs over OTLP when the standard OTEL variables ask, what stays unchanged when they do not, the span naming and attribute rules, when spans are delivered, and the known limits.
x-okfit-kind: runtime
resource: ../../packages/engine/src/telemetry.ts
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
tags:
  - observability
sources:
  - id: engine-telemetry
    resource: ../../packages/engine/src/telemetry.ts
    title: telemetryRequested
  - id: engine-telemetry-off
    resource: ../../packages/engine/src/telemetryOff.ts
    title: telemetryOffLine
  - id: engine-telemetry-test
    resource: ../../packages/engine/__test__/telemetry.test.ts
    title: The telemetryRequested tests
  - id: engine-telemetry-off-test
    resource: ../../packages/engine/__test__/telemetryOff.test.ts
    title: The telemetryOffLine tests
  - id: engine-mounts-telemetry
    resource: ../../packages/engine/__test__/mounts/telemetry.test.ts
    title: The mount and project-root git failure span test, and a Validate.run that a check failed
  - id: lsp-logger
    resource: ../../packages/lsp/__test__/telemetryLogger.test.ts
    title: The language server logger-set and redaction test
  - id: mcp-redaction
    resource: ../../packages/mcp/__test__/telemetryRedaction.test.ts
    title: The MCP server redaction test
  - id: span-names
    resource: ../../packages/plugin/__test__/spanNames.test.ts
    title: The span-name scan
  - id: cli-e2e
    resource: ../../packages/cli/__test__/e2e/telemetry.e2e.test.ts
    title: The CLI telemetry e2e suite
  - id: mcp-e2e
    resource: ../../packages/mcp/__test__/e2e/telemetry.e2e.test.ts
    title: The MCP telemetry e2e suite
  - id: lsp-e2e
    resource: ../../packages/lsp/__test__/e2e/telemetry.e2e.test.ts
    title: The language server telemetry e2e suite
  - id: lsp-message-spans
    resource: ../../packages/lsp/__test__/protocol/messageSpans.test.ts
    title: The message-span wrap tests
  - id: lsp-served-spans
    resource: ../../packages/lsp/__test__/serverSpans.test.ts
    title: The served-server message-span tests
  - id: lsp-server
    resource: ../../packages/lsp/src/server.ts
    title: serve, enqueueNotification and UNSPANNED_NOTIFICATION
  - id: engine-dispatch
    resource: ../../packages/engine/src/engine/Engine.ts
    title: dispatch and dispatchTraced
  - id: engine-spans-test
    resource: ../../packages/engine/__test__/engine/bundleLayer.test.ts
    title: The engine's dispatch and bundleStep span tests
  - id: validate-spans-test
    resource: ../../packages/engine/__test__/validate/spans.test.ts
    title: The Validate.run span's attributes and its parentage under Engine.bundleStep
  - id: validate-span-outcome-test
    resource: ../../packages/engine/__test__/engine/validateSpan.test.ts
    title: The Validate.run span's outcome, count and the one-span-per-bundle signals
  - id: engine-decode-test
    resource: ../../packages/engine/__test__/engine/configFiles.test.ts
    title: The decodeConfig span test
  - id: engine-refresh-test
    resource: ../../packages/engine/__test__/checks/refresh.test.ts
    title: The refresh policy and Check.run span tests
x-okfit-integrity:
  generated:
    body: 3b436bf6b71b868d
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 346c3047e40f35ef
    resources:
      '../../packages/engine/src/telemetry.ts': b8214a79c8895ca5
      '../../packages/engine/src/telemetryOff.ts': 340bd6103e02173a
      '../../packages/engine/__test__/telemetry.test.ts': aa90757ef4a9f9ba
      '../../packages/engine/__test__/telemetryOff.test.ts': 4ab27d1982cf1d3d
      '../../packages/engine/__test__/mounts/telemetry.test.ts': a6b007c3e33be511
      '../../packages/lsp/__test__/telemetryLogger.test.ts': d04a923e6d836206
      '../../packages/mcp/__test__/telemetryRedaction.test.ts': d98d6fb745be126d
      '../../packages/plugin/__test__/spanNames.test.ts': d70ce564b90dec9f
      '../../packages/cli/__test__/e2e/telemetry.e2e.test.ts': 3111ea88682c65b0
      '../../packages/mcp/__test__/e2e/telemetry.e2e.test.ts': abde176a89024319
      '../../packages/lsp/__test__/e2e/telemetry.e2e.test.ts': 338d7a37407397e9
      '../../packages/lsp/__test__/protocol/messageSpans.test.ts': a6ab16cf90911d54
      '../../packages/lsp/__test__/serverSpans.test.ts': 8f69467fe75018d0
      '../../packages/lsp/src/server.ts': fbdc821207450ddb
      '../../packages/engine/src/engine/Engine.ts': 099a2d1358ad6cc9
      '../../packages/engine/__test__/engine/bundleLayer.test.ts': b0e590ee04dea9c1
      '../../packages/engine/__test__/validate/spans.test.ts': 2f244ca3b398af0b
      '../../packages/engine/__test__/engine/validateSpan.test.ts': 9136f7515ac348df
      '../../packages/engine/__test__/engine/configFiles.test.ts': b5601abf6f63aca1
      '../../packages/engine/__test__/checks/refresh.test.ts': 949a56820e6ba839
verified:
  - by: human:spencer
    at: 2026-12-07T19:19:28Z
  - by: human:spencer
    at: 2026-12-08T19:45:48Z
  - by: human:spencer
    at: 2026-12-09T21:25:34Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Telemetry export at the three entry points

## What it is

The three entry points, `okfit`, `okfit-mcp` and `okfit-lsp`, export traces, metrics and logs over OTLP when the standard `OTEL_*` environment variables ask for it. The exporter is Effect's own, and okfit has no config key and no flag for it.

okfit defines no metric of its own: the metrics signal carries what Effect core and the kit's libraries emit, and no okfit test runs the metrics exporter. The e2e suites exercise the traces exporter, and the language-server suite also exports logs, so a statement below about delivery is about traces unless it says otherwise.

Read [What an export carries](#what-an-export-carries) before pointing okfit at a collector you do not own: a failed span exports the error's tag and nothing else of it, but the log lines okfit writes still carry messages and paths.

## Turning it on

Each signal needs two things.

- An endpoint that is not blank, either its own (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`) or the shared `OTEL_EXPORTER_OTLP_ENDPOINT`. A blank or whitespace-only value counts as unset.[^engine-telemetry-test]
- Its own `OTEL_<SIGNAL>_EXPORTER=otlp`. A traces-only endpoint does not turn on metrics.

An endpoint with no exporter named for traces exports no traces and reports nothing.[^cli-e2e][^mcp-e2e][^lsp-e2e] The same pairing holds for metrics and logs because Effect's exporter reads the variables that way, which no okfit test exercises.

`OTEL_EXPORTER_OTLP_HEADERS` carries a collector's key. `OTEL_SDK_DISABLED=true` turns export off, in any case and ignoring surrounding whitespace.[^engine-telemetry-test][^cli-e2e]

All three entry points read `OKFIT_TRACE_LEVEL` to set the trace level; unset, the level is core's default, `All`, and every span is sampled. For the MCP server and the language server, their e2e suites pin that `error` exports no spans and that an unrecognized value warns once on stderr and does not stop the server.[^mcp-e2e][^lsp-e2e] All three suites pin that `info` omits the kit's one `Debug` span, a config file read (see the Spans section), while the run's own spans still ship.[^cli-e2e][^mcp-e2e][^lsp-e2e]

Current state, not part of the contract: no span okfit itself emits is below Info, so `info` and `debug` export the same okfit spans. The language server's message spans, which are the kit's, are at Info too, and its e2e suite pins that `info` keeps them.[^lsp-e2e] The one span below Info is the kit's `effected.files.AtomicFile.readFileStringOption`, at `Debug`. The CLI sets the level for its program through `CliRuntime.main`'s `trace.envVar`, and the MCP server and the language server through the kit's `TraceLevel.layerFromEnv`; none of the three sets a level of its own, so the span is recorded by default in each and is omitted only once `OKFIT_TRACE_LEVEL` is `info` or higher.

The service names are `okfit`, `okfit-mcp` and `okfit-lsp`, and the service version is the version of the package that ships the bin. Each e2e suite asserts both.[^cli-e2e][^mcp-e2e][^lsp-e2e] Each bin passes its name in code, so `OTEL_SERVICE_NAME` does not rename it, by Effect's resource rules.

## What does not change

With no endpoint set, the telemetry module is not loaded. Each of the three e2e suites loads the built bin under a preload that records every module it imports, and asserts `telemetry.js` is absent.[^cli-e2e][^mcp-e2e][^lsp-e2e] The MCP and language-server suites also assert that stdout, stderr and the exit code are as before.[^mcp-e2e][^lsp-e2e]

With a collector that is down, stdout and the exit code are unchanged.[^cli-e2e][^mcp-e2e][^lsp-e2e] The exporter may log a line of its own on stderr when a batch fails while the process is running, for example `Disabling exporter for 60 seconds`. A short CLI run delivers once, at exit, and the run measured for this contract printed nothing on stderr. The CLI's stderr with a collector down is not part of this contract.

Stdout stays the JSON-RPC wire in the MCP server and the framed wire in the language server. Their e2e suites assert every byte of stdout is a message or a frame while the exporter fails.[^mcp-e2e][^lsp-e2e] The CLI test compares stdout and the exit code with those of a run without export.[^cli-e2e]

## What an export carries

okfit redacts the error detail a failed span or a logged cause carries, and nothing else the exporter records. What follows is what leaves the machine.

**A span that fails.** Effect's exporter records the error's message in the span's status and adds an `exception` event with the message and a stack trace, for okfit's own spans and the kit's. Each entry point wraps its finished telemetry layer in the kit's `TelemetryRedaction.layer` with the default redactor, so the exporter reads the error's tag in their place. The status message is the tag (`ConfigMalformedError`), the `exception` event's type and message are the tag, its stack trace is the one line `ConfigMalformedError: ConfigMalformedError`, and the cause chain is dropped. A span that succeeds, one only interrupted, the span names, parents, attributes and sampling are untouched. `error.type` beside the status is the same tag or class name. The CLI suite pins this for a run that fails on a malformed config: the status message and the `exception` event of the CLI's run span and of `Okfit.run` hold the tag and no path, nothing the collector received holds the config file's path, and the CLI's own stderr still names the file.[^cli-e2e] The MCP server and the language server wrap the same way in their own `telemetry.ts`. A unit test of each builds that exported layer against a loopback collector, fails a span whose message holds a path, and asserts the collector received the tag and not the path; neither server's e2e suite forces a failing span.[^mcp-redaction][^lsp-logger] The engine's two git errors, a `MountGitError` from the mount plumbing and a `ProjectGitError` from the project-root read, hold git's output in their messages by contract; a unit test builds the same exporter over the loopback collector, fails each under its real span and asserts the collector received the tag and none of the output; the same suite fails a real `Validate.run` span with an error whose message holds a path (a check that fails the bundle) and asserts the status is the tag and the path is not on the wire.[^engine-mounts-telemetry]

The redaction rewrites causes, not the text of a log line: an error message that okfit or a library puts into a log message still exports with `OTEL_LOGS_EXPORTER=otlp`. A custom redactor sees the name, the message, the full stack and the original value, and if it throws only the name is exported; okfit uses none.

**Logs.** With `OTEL_LOGS_EXPORTER=otlp`, okfit's own log lines are exported, and some of them name paths. The OTLP logger gets the redacted cause of a logged failure. In the CLI that is the kit's `CliRuntime.main`: it hands the exporter's loggers the plain failure report of the redacted cause, with no span trail, in place of the report its own stderr prints. No okfit test exports the CLI's logs, so neither that report's text nor the claim that the CLI's stderr is unchanged by export is pinned here; the CLI suite pins only that its stderr still names the config file the redaction keeps out of spans.[^cli-e2e] A log line's own message is not rewritten, so a line that puts an error's message in its text still exports it. The language server's warnings name bundle roots and workspace folders. The MCP server's error line the probe produced named a config path. A probe saw each of these arrive at a loopback collector as a log record. The language-server suite pins that the startup line arrives as a log record while stdout stays frames; on stderr that line prints the same with the server's logger beneath the exporter or without it, so the suite does not tell the two apart.[^lsp-e2e]

Effect's default logger set includes a tracer logger, which turns a log line written inside a live span into a span event carrying the message. The CLI and the MCP server run on that default set. The language server hands its own logger to `ProcessTelemetry.make` as `loggers`, which installs it beneath its exporter, so its set is that logger and the OTLP one, with no tracer logger, and a test holds that set. The redaction wraps only the loggers its layer adds, so the server's logger is in the set as it was handed over and its stderr line keeps the full cause; the test holds that too.[^lsp-logger] In the probes no log line was written inside a live span, so none became a span event. The kit's `TelemetryRedaction.layer` covers that event: when a cause is logged inside a span, the tracer logger prints it into the event's `effect.cause` attribute, and the layer's tracer exports that attribute redacted, taking the printed cause's first word as the error's name. A logger of your own that writes a cause under another attribute is not covered. This is the kit's behavior, and no okfit test pins it.

**Attributes.** The values of okfit's own attributes are counts, ids and the bundle name. `okfit.bundle.name` is the bundle's declared name, or the bundle directory's basename when the project's own bundle declares none, so a directory name can identify a project. On runs that succeed, the MCP suite asserts no document text and no project path appears on okfit's own spans or core's request spans, status and events included, and the language-server suite asserts no document text, document URI, workspace folder name or path appears on okfit's own spans, status and events included.[^mcp-e2e][^lsp-e2e] The tool-argument check is on core's request-span keys, which the MCP suite holds to an allowlist. The CLI has no such test, and apart from the bundle name, config text and environment values are kept off attributes by construction only.

## A malformed variable

A value the exporter cannot read, such as an endpoint that is not a URL or a delay that is not a number, does not stop the run or the server. The run proceeds without telemetry. The entry point prints one line on stderr that names the variable and never its value.[^cli-e2e][^mcp-e2e][^lsp-e2e] The language server sends its client no message for it.[^lsp-e2e] The line:

```text
okfit: telemetry is off: OTEL_BSP_SCHEDULE_DELAY is not valid
```

The three entry points print the same form, with a trailing newline, through `telemetryOffLine` in `@okfit/engine`.[^engine-telemetry-off] The name comes from the structure of the configuration error, never from text, and only when it is one of the `OTEL_*` variables Effect's exporter reads. When the cause is not a configuration error on one of those variables, the line blames no variable:[^engine-telemetry-off-test]

```text
okfit: telemetry is off: the exporter could not start
```

The fallback drops all three signals, not only the one whose variable was malformed. That holds by construction, not by a test: the fallback replaces the whole exporter layer in each bin's `telemetry.ts`.

## Spans

okfit's spans are named `Module.operation`, for example `Validate.run`. The plugin's scan reads the string-literal names passed to `.fn(`, `withSpan(`, `withSpanScoped(`, `makeSpan(`, `makeSpanScoped(` and `useSpan(` under `packages/*/src`.[^span-names] The MCP and language-server e2e suites check the same shape on the okfit spans they receive.[^mcp-e2e][^lsp-e2e]

The attribute keys on okfit's own spans match `^okfit(\.[a-z][a-z0-9_]*)+$`, for example `okfit.bundle.name` and `okfit.documents.count`. The MCP and language-server e2e suites assert this for every okfit span they receive, and allow no semantic-convention key on them.[^mcp-e2e][^lsp-e2e] The CLI has no such test. The language server's message spans are the kit's (`effected.*`), not okfit's, so the rule does not reach them; their one attribute is the kit's `effected.lsp.method`, described under Spans.

The CLI's trace has one root, `effected.cli_kit.CliRuntime.main`, which the kit's `CliRuntime.main` opens around the whole run, and `Okfit.run` is its child. The kit's span name is not an okfit name and the span-name rule does not apply to it.[^cli-e2e]

`error.type` is set on that root span only, by the kit. A run that fails records it, and a run that exits `1` on findings records none and sets no error status, as does a bare `--help`; the CLI suite pins `ConfigMalformedError` for a malformed config, and that `Okfit.run` sets none of its own.[^cli-e2e] Its value is the error's tag, else its constructor's name for a class instance, and `_OTHER` for a plain object and for anything with no usable name, never a message. That order is the kit's own code; the CLI suite pins the tag case alone.

**The engine's spans.** The engine's step queue and config decoding emit these. Each key matches the attribute rule above, and each value is a count, a tier or a role: the engine records no path, text or name.[^engine-spans-test][^engine-decode-test]

| Span | Opens | Attributes |
| --- | --- | --- |
| `Engine.dispatch` | Once per event on the engine's step queue, which is any event that is not a buffer edit: a folder or config change, a validation. It sits under the span current when the event is dispatched (a command's `Okfit.run`, a tool call), not the span current when the engine was built, and is a root where none is.[^engine-dispatch][^engine-spans-test] | `okfit.tier` (`edit` or `full`) and `okfit.changes.count`, set when it opens; `okfit.bundles.count` (bundles validated), `okfit.recomputed.count` (facts recomputed) and `okfit.rejected.count` (config files rejected), set when the event completes, so a defect leaves them off.[^engine-dispatch][^engine-spans-test] |
| `Engine.bundleStep` | Once per validated bundle, under `Engine.dispatch`. `Validate.run` nests under it.[^engine-spans-test][^cli-e2e][^mcp-e2e][^lsp-e2e] A `full` step also reads the bundle under it, with a `Bundle.read` span where `Bundle.load` used to sit; an `edit` step reads only the touched files with `Bundle.readFile`, which opens no span (no test pins either span). | `okfit.tier`.[^engine-spans-test] |
| `Validate.run` | Opened by `Engine.bundleStep`, once per validated bundle, as its child, and ended by the engine after the bundle's checks have run, so it spans the check run and may end after `Engine.bundleStep` has ended. The spans of the checks themselves are `Check.run`, below. | `okfit.bundle.name` and `okfit.documents.count`, set when it opens; `okfit.diagnostics.count`, set when it ends: the diagnostics the bundle reports, check findings and the bundle entry's own findings (`config-misplaced-key`) included, so it equals the report. It counts before the front ends fold a failure shared by several documents (`foldCheckFailures`), so for such a failure the count is N where `okfit validate` and `validate_bundle` show one entry. It ends exactly once: as a success, as a failure when the bundle's step or a check fails the bundle or a declared checkout is refused (with no count), and as a defect or an interrupt when the event leaves that way, wherever the interruption lands: the engine reads the clock first and then claims the span, sets the count and ends it in one synchronous step, so an interruption cannot claim the span without ending it.[^validate-spans-test][^validate-span-outcome-test] |
| `Check.run` | Once per check run, under the `Engine.dispatch` whose event owed it (a check runs after its bundle's step, so it is a sibling of `Engine.bundleStep`, not a child). A run is a memoized check whose reads moved (the clock included), a check that requires git or disk, or an opaque one, on a `full` event, or a refresh request. An event that owes nothing opens none. | `okfit.check.id` (the check's id), `okfit.check.scope` (`document` or `bundle`) and `okfit.check.refresh` (`true` when a refresh request or the check's refresh policy asked for the run). No root or file: those are paths. The span ends with the run's own exit: a check that fails ends it as a failure, one that dies as a defect, and the cause is logged as a warning.[^engine-refresh-test] |
| `Engine.decodeConfig` | When a config file is decoded, not when its text is already on record. It runs while a folder or config change is resolved, so under `Engine.dispatch`.[^engine-decode-test] | `okfit.config.role` (`project`, `local` or `bundle`).[^engine-decode-test] |

A buffer edit (a document-only event that validates nothing) opens no span, and adds no attribute to the span its caller has open, so a keystroke adds no root.[^engine-spans-test] Each config file the engine reads opens one kit span, `effected.files.AtomicFile.readFileStringOption`, at `Debug` and with no attributes, under the `Engine.dispatch` that resolved the folder. All three entry points record it at the default trace level, and `OKFIT_TRACE_LEVEL=info` or higher leaves it out. The language-server suite pins its parentage, and each of the three suites pins that `info` drops it; the CLI suite runs `okfit validate` over a project that has a config file.[^cli-e2e][^mcp-e2e][^lsp-e2e]

A bundle step opens one `Trust.signals` span to compute the trust signal of every concept (the engine's report facts, which hash only a concept whose parse moved) and nests no span per concept inside it; `Trust.signal` (`@okfit/engine`) called alone, for one concept, still opens its own span.[^validate-span-outcome-test]

`okfit validate` and the MCP server's `validate_bundle` run on the engine. In the CLI the chain is `Okfit.run` > `Engine.dispatch` > `Engine.bundleStep` > `Validate.run`, with no `Validate.runSet` span on that path.[^cli-e2e] In `validate_bundle`, `Validate.run`'s ancestors are exactly `Engine.bundleStep`, `Engine.dispatch` and `tools/call validate_bundle`.[^mcp-e2e] The tool is written to build one engine per call; no test asserts that. The other CLI commands, the other MCP tools and the two MCP resources do not run on the engine yet (an engine built per call holds nothing between calls), so they emit none of these. At boot the MCP server's roots are `Bundle.load`, `BundleSet.resolve`, `ProjectConfig.resolve` and core's two `list_changed` notices, and none is an engine span.[^mcp-e2e]

In the language server each LSP message is one kit span, opened by `LspTrace` from `@effected/lsp`: a request is `effected.lsp.LspTrace.request` and a notification is `effected.lsp.LspTrace.notification`. The requests are `initialize`, `shutdown` and every method the server registers a handler for (hover, definition, references, document links, code actions, inlay hints, workspace symbols, `workspace/executeCommand` and `okfit/concepts`); one wrap in `serve` runs each handler under its span, whatever the transport.[^lsp-message-spans][^lsp-served-spans] A message span is `server` kind, at Info, and carries one attribute, `effected.lsp.method`, the method name. It carries nothing from the params and no request id, and a handler that fails ends it failed with `error.type`. The method is one of the server's own literals, so the attribute's values are a bounded set.[^lsp-e2e][^lsp-message-spans][^lsp-served-spans][^lsp-server]

A notification's span covers the work the notification causes, not its receipt. For `textDocument/didOpen`, `didSave`, `didClose`, `workspace/didChangeWorkspaceFolders` and `workspace/didChangeWatchedFiles` the span wraps the unit the server queues, so it opens when the queue's worker runs the unit and the unit's own spans are its children; `initialized` is spanned around its handler.[^lsp-served-spans][^lsp-server] `textDocument/didChange` opens no span, by one named exclusion (`UNSPANNED_NOTIFICATION` in `serve`): a keystroke adds no root, here as at the engine. `exit`, the transport's own input-ended sentinel and the `$/` messages are not spanned either. A `didOpen`, `didSave` or `didClose` whose URI is not `file:`, and a `didChange` with no content changes, queue nothing and so open no span.[^lsp-e2e][^lsp-served-spans][^lsp-server]

A debounced revalidate is never a child of a message span. A debounce coalesces several messages and has no single cause, so the scheduler starts its chain without the scheduling fiber's parent span, and the chain's `Engine.dispatch` spans are roots whichever message scheduled it. A revalidate a request waits on (the warm-up in `okfit/concepts`, the `okfit.lsp.revalidate` command) is a root too. The folder resolution a `didOpen` or an `okfit/concepts` request makes itself is a different case: it runs inside the message's unit, so its `Engine.dispatch` is a child of the message span. A `didChange` for a document no session owns resolves its folder in a root `Engine.dispatch`, since it has no span to sit under; the `okfit.lsp.revalidate` command's revalidate is a root by the same scheduler rule. No test pins either of those two.[^lsp-served-spans][^lsp-server]

One `initialize`, `initialized`, `didOpen`, `didChange`, `shutdown` and `exit` export six roots, in the order they start:[^lsp-e2e]

1. The `initialize` request, with no children.
2. The `initialized` notification, with no children.
3. The `textDocument/didOpen` notification, with exactly one child: the `Engine.dispatch` that resolves the folder on `didOpen`, which holds the config-read spans and `BundleSet.resolve`. The suite sends 2 and 3 back to back and they run on separate fibers, so it accepts either order.
4. An `Engine.dispatch`, a root: the step of the `didOpen` full revalidate, which answers from the folder resolution of 3.
5. An `Engine.dispatch`, a root: the `didChange` edit revalidate's step.
6. The `shutdown` request, with no children. It ends last.

`didChange`, `exit` and the sentinel have no span. No span lives as long as the server, and no root brackets the session; the suite asserts both.[^lsp-e2e] `Validate.run` sits under `Engine.bundleStep` under `Engine.dispatch`, and `BundleSet.resolve` appears only under an `Engine.dispatch`.[^lsp-e2e] An engine's steps run under the dispatch that asked for them, never under the span the engine was built in.[^engine-spans-test]

Individual span names and attributes are not a contract and may change between releases. That includes the language server's message spans: their names and `effected.lsp.method` are the kit's, and the six-root picture above is what the e2e suite pins today, not a promise. The naming rule and the attribute rule are.

## When spans are delivered

- The CLI flushes at exit, for failing runs too. A run that exits `1` on findings and a run that exits `3` on a malformed config both deliver their spans.[^cli-e2e]
- The MCP server flushes when the client closes stdin and on `SIGTERM`.[^mcp-e2e] It exits `0` on `SIGTERM`.[^mcp-e2e] On a guard exit it flushes only what ended before the server connected. A crash once the server is serving is logged, not flushed.[^mcp-e2e]
- The language server flushes on `shutdown` then `exit`, on `exit` without `shutdown` (which exits `1`) and on stdin closing.[^lsp-e2e] The `shutdown` request's span runs the handler that drains the notification queue and waits for every scheduler to settle, so it is the last root to end, after the revalidates it waited for; the e2e suite pins that it ends last, not what it covers.[^lsp-e2e][^lsp-server] No flush on a crash is promised for it. A crash the guard only logs does not stop the server.[^lsp-e2e]

Delivery can delay exit. The exporter's finalizer drains for up to its shutdown timeout for each enabled signal, 3 seconds by default; for traces `OTEL_EXPORTER_OTLP_TRACES_TIMEOUT`, `OTEL_EXPORTER_OTLP_TIMEOUT` or `OTEL_BSP_EXPORT_TIMEOUT` sets it (in that order), and logs and metrics have their own (`OTEL_EXPORTER_OTLP_LOGS_TIMEOUT`, `OTEL_BLRP_EXPORT_TIMEOUT`, `OTEL_EXPORTER_OTLP_METRICS_TIMEOUT`, `OTEL_METRIC_EXPORT_TIMEOUT`). The timeout variables are in milliseconds, and `OTEL_EXPORTER_OTLP_TIMEOUT` also applies to logs and metrics. A flush on a guard exit is bounded by the kit at 2 seconds. This is read from the installed `effect` and `@effected/kit` source and no test pins it; no total is stated, because the source read does not show whether the per-signal finalizers run in series.

## Known limits

- A failed span exports the error's tag and no message, but exported logs carry okfit's own lines, paths included: see [What an export carries](#what-an-export-carries).
- Spans the kit's libraries emit are named `effected.*`. They are not okfit's. The kit's rule is that a span attribute records no filesystem location, so the git spans carry no repository path and can carry a ref (`effected.git.ref`) and a repository-relative file path (`effected.git.path`).
- Effect core's MCP request spans carry the protocol, transport, method, tool name and request id. They carry no arguments and no results.[^mcp-e2e]
- The language server's trace is not one tree per edit. `didChange` has no span, and a debounced revalidate is a root rather than a child of the message that scheduled it, so the diagnostics a keystroke causes cannot be followed from the message to its revalidate through span parentage. Its roots are the message spans and the revalidates' `Engine.dispatch` spans.[^lsp-e2e][^lsp-served-spans]
- A defect report's `in:` trail names okfit's spans, for example `in: Okfit.run > Validate.run`. The kit's run span is not in it.
- The VS Code extension bundles the language server. A VS Code window whose environment sets `OTEL_*` exports.
- `OTEL_SDK_DISABLED` spelled `1`, `yes` or `on` loads the telemetry module: `telemetryRequested` is true for them.[^engine-telemetry-test] Effect's exporter reads those spellings as disabled and exports nothing, which is the exporter's reading of the variable and no okfit test pins it. Only `true`, in any case and ignoring surrounding whitespace, keeps the module from loading.

## Where it lives

- `packages/cli/src/telemetry.ts`, `packages/mcp/src/telemetry.ts` and `packages/lsp/src/telemetry.ts`: the only files that import `effect/observability`. Each `bin` loads its file with a dynamic import, never a static one. The boundary tests in each package pin both rules.
- The MCP and language-server `telemetry.ts` files are deliberately alike: each is its package's only importer of `effect/observability`. The language server's also hands its own logger to `ProcessTelemetry.make` as `loggers`. The CLI's `main.ts` passes `CliRuntime.main` an effect that yields its `telemetry.ts` layer or nothing, so the dynamic import runs only where the layer is built.
- `telemetryRequested` in `@okfit/engine`, and `telemetryOffLine`.[^engine-telemetry][^engine-telemetry-off]
- `RunOptions.bundleName` in `@okfit/engine`, recorded on the `Validate.run` span.
- The language server's message spans: `withMessageSpans` in `packages/lsp/src/protocol/messageSpans.ts` wraps the request handlers once, and `serve` in `packages/lsp/src/server.ts` opens each queued notification's span where the unit runs. `packages/lsp/src/session/scheduler.ts` starts its revalidate chain without the scheduling fiber's parent span.
- The engine's spans: `dispatch` in `packages/engine/src/engine/Engine.ts`, `bundleStep.ts` and the decode in `configFiles.ts`.
- What the tests pin, exactly. Delivery, the not-loaded rule, the service name and version, and the malformed-variable line are pinned by all three e2e suites. The clean wire is pinned for the two servers, and the CLI test compares stdout and the exit code. The attribute rule and the privacy of okfit's spans on success paths are pinned for the MCP server and the language server only. What a failed span carries is pinned in the CLI e2e suite, and for the other two bins by one unit test each that builds the exported layer. The language server's logger set is pinned by its own test. Its message spans are pinned by the e2e suite for one session and by two in-process suites, one for the request wrap and one for `serve` over a fake transport.[^lsp-message-spans][^lsp-served-spans] The span-name rule is pinned by the plugin's scan.

[^engine-telemetry]: `packages/engine/src/telemetry.ts`
[^engine-telemetry-off]: `packages/engine/src/telemetryOff.ts`
[^engine-telemetry-test]: `packages/engine/__test__/telemetry.test.ts`
[^engine-telemetry-off-test]: `packages/engine/__test__/telemetryOff.test.ts`
[^engine-mounts-telemetry]: `packages/engine/__test__/mounts/telemetry.test.ts`
[^lsp-logger]: `packages/lsp/__test__/telemetryLogger.test.ts`
[^mcp-redaction]: `packages/mcp/__test__/telemetryRedaction.test.ts`
[^span-names]: `packages/plugin/__test__/spanNames.test.ts`
[^cli-e2e]: `packages/cli/__test__/e2e/telemetry.e2e.test.ts`
[^mcp-e2e]: `packages/mcp/__test__/e2e/telemetry.e2e.test.ts`
[^lsp-e2e]: `packages/lsp/__test__/e2e/telemetry.e2e.test.ts`
[^lsp-message-spans]: `packages/lsp/__test__/protocol/messageSpans.test.ts`
[^lsp-served-spans]: `packages/lsp/__test__/serverSpans.test.ts`
[^lsp-server]: `packages/lsp/src/server.ts`
[^engine-dispatch]: `packages/engine/src/engine/Engine.ts`
[^engine-spans-test]: `packages/engine/__test__/engine/bundleLayer.test.ts`
[^validate-spans-test]: `packages/engine/__test__/validate/spans.test.ts`
[^validate-span-outcome-test]: `packages/engine/__test__/engine/validateSpan.test.ts`
[^engine-decode-test]: `packages/engine/__test__/engine/configFiles.test.ts`
[^engine-refresh-test]: `packages/engine/__test__/checks/refresh.test.ts`
