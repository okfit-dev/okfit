/**
 * @module-tag e2e
 */

// `okfit` exports its spans over OTLP when the standard `OTEL_*` variables ask for it, and is byte-identical to a run
// without them otherwise. Each test spawns the built bin against the kit's loopback `OtlpCollector`
// (`@effected/plugin/testing`) and reads the spans it kept, with the resource's `service.name` and `service.version`.
//
// Every delivery assertion sets `OTEL_BSP_SCHEDULE_DELAY` to ten minutes and reads the collector the moment the
// process has exited: the periodic export cannot have fired, so only the flush at the end of the run can have shipped
// the spans.
//
// The child's environment is the sandbox's and nothing else: `runOkfit` never sets `extendEnv`, so an `OTEL_*` or
// `OKFIT_TRACE_LEVEL` exported in the shell that runs the suite is not inherited. Only what a test passes reaches the bin.

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NodeHttpServer } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { OtlpCollector } from "@effected/plugin/testing";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { copyFixtureInto, makeSandbox } from "./utils/fixtures.js";
import { BIN, runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";

const PROFILES_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "profiles", "__test__", "fixtures");
const CLEAN_FIXTURE = join(PROFILES_FIXTURES, "software-project");
const PROFILE_BAD_FIXTURE = join(PROFILES_FIXTURES, "bad", "no-project");

/** The version the built bin reports as `service.version`: the package's own, which the build stamps into `version.ts`. */
const PACKAGE_VERSION = (
	JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "..", "package.json"), "utf8")) as {
		readonly version: string;
	}
).version;

/** The exporter's periodic flush, ten minutes: far beyond any test, so the exit-time flush is the one under test. */
const TEN_MINUTES_MS = "600000";

/** The span `CliRuntime.main` opens around the whole run: the root of every trace the CLI exports. */
const RUN_SPAN = "effected.cli_kit.CliRuntime.main";

/** The kit's span for one config file read, opened at `Debug`. */
const CONFIG_READ_SPAN = "effected.files.AtomicFile.readFileStringOption";

/** A fixed clock, so two runs of the same bundle print the same bytes. */
const FIXED_NOW = "2026-09-05T00:00:00Z";

/** The preload that records every module the child loads, and the built files the run and the exporter live in. */
const LOAD_OBSERVER = pathToFileURL(resolve(import.meta.dirname, "utils", "loadObserver.mjs")).href;
const BUILT_MAIN = pathToFileURL(resolve(dirname(BIN), "..", "main.js")).href;
/** The exporter's file, which the bundler names with a hash: the one `main.js` imports when an endpoint is set. */
const BUILT_TELEMETRY = new URL(
	/import\("(\.\/telemetry-[^"]+\.js)"\)/.exec(readFileSync(new URL(BUILT_MAIN), "utf8"))?.[1] ??
		"./no-exporter-import.js",
	BUILT_MAIN,
).href;

/** The variables that turn export on for a collector at `url`. */
const exportEnv = (url: string): Record<string, string> => ({
	OTEL_EXPORTER_OTLP_ENDPOINT: url,
	OTEL_TRACES_EXPORTER: "otlp",
	OTEL_BSP_SCHEDULE_DELAY: TEN_MINUTES_MS,
});

/** The loopback server a collector serves on, which `OtlpCollector.refusingEndpoint()` builds another of. */
const CollectorServer = OtlpCollector.layerServer(NodeHttpServer.layerTest);

/** Runs `body` with a collector on its own loopback server, which stops serving when `body` ends. */
const withCollector = <A, E, R>(body: (collector: OtlpCollector) => Effect.Effect<A, E, R>) =>
	OtlpCollector.with(body).pipe(Effect.provide(CollectorServer), Effect.provide(TestPlatform));

/** A sandbox holding the clean software-project fixture as its project. */
const cleanSandbox = Effect.promise(async (): Promise<Sandbox> => {
	const sandbox = await makeSandbox();
	await copyFixtureInto(CLEAN_FIXTURE, sandbox.cwd);
	return sandbox;
});

describe("okfit telemetry export", () => {
	it.effect("exports the run's spans to the collector", () =>
		withCollector((collector) =>
			Effect.gen(function* () {
				const sandbox = yield* cleanSandbox;
				const result = yield* runOkfit(["validate"], {
					cwd: sandbox.cwd,
					env: { ...sandbox.env, ...exportEnv(collector.endpoint) },
				});
				assert.strictEqual(result.exitCode, 0);
				// Delivered by the time the process has exited, with the periodic export ten minutes away.
				const requests = yield* collector.requests;
				const traces = requests.filter((request) => request.path === "/v1/traces");
				assert.isAbove(traces.length, 0, `no POST to /v1/traces; saw [${requests.map((r) => r.path)}]`);
				const spans = yield* collector.spans;
				const names = spans.map((span) => span.name);
				assert.include(names, RUN_SPAN);
				assert.include(names, "Okfit.run");
				assert.include(names, "Validate.run");
				// `validate` runs on the engine: its events and bundle steps are spans, and the set run's span is gone.
				assert.include(names, "Engine.dispatch");
				assert.include(names, "Engine.bundleStep");
				assert.notInclude(names, "Validate.runSet");
				assert.deepStrictEqual([...new Set(spans.map((span) => span.resource["service.name"]))], ["okfit"]);
				assert.deepStrictEqual([...new Set(spans.map((span) => span.resource["service.version"]))], [PACKAGE_VERSION]);
				// The kit's run span is the one root, and the application's own root, `Okfit.run`, is its child.
				const roots = spans.filter((span) => span.parentSpanId === undefined);
				assert.deepStrictEqual(
					roots.map((span) => span.name),
					[RUN_SPAN],
				);
				const run = spans.find((span) => span.name === "Okfit.run");
				assert.isDefined(run?.parentSpanId);
				assert.strictEqual(run?.parentSpanId, roots[0]?.spanId);
				// A bundle step runs under the dispatch that asked for it, and `Validate.run` under the step.
				const parentName = (span: (typeof spans)[number]) =>
					spans.find((one) => one.spanId === span.parentSpanId)?.name;
				const steps = spans.filter((span) => span.name === "Engine.bundleStep");
				const runs = spans.filter((span) => span.name === "Validate.run");
				assert.isAbove(steps.length, 0);
				assert.isAbove(runs.length, 0);
				// The dispatch sits under the command's own span, as `tooling:interfaces/telemetry` says, and is no root.
				const dispatches = spans.filter((span) => span.name === "Engine.dispatch");
				assert.isAbove(dispatches.length, 0);
				for (const dispatch of dispatches) assert.strictEqual(parentName(dispatch), "Okfit.run");
				for (const step of steps) assert.strictEqual(parentName(step), "Engine.dispatch");
				for (const one of runs) assert.strictEqual(parentName(one), "Engine.bundleStep");
			}),
		),
	);

	it.effect("keeps stdout and the exit code when exporting", () =>
		withCollector((collector) =>
			Effect.gen(function* () {
				const sandbox = yield* cleanSandbox;
				const base = { ...sandbox.env, OKFIT_NOW: FIXED_NOW };
				const plain = yield* runOkfit(["validate", "--format", "json"], { cwd: sandbox.cwd, env: base });
				const exporting = yield* runOkfit(["validate", "--format", "json"], {
					cwd: sandbox.cwd,
					env: { ...base, ...exportEnv(collector.endpoint) },
				});
				assert.isAbove(plain.stdout.length, 0);
				assert.strictEqual(exporting.stdout, plain.stdout);
				assert.strictEqual(exporting.stderr, plain.stderr);
				assert.strictEqual(exporting.exitCode, plain.exitCode);
				// The control: the second run really exported.
				assert.include(
					(yield* collector.spans).map((span) => span.name),
					"Validate.run",
				);
			}),
		),
	);

	it.effect("exports nothing without OTEL_TRACES_EXPORTER", () =>
		withCollector((collector) =>
			Effect.gen(function* () {
				const sandbox = yield* cleanSandbox;
				const plain = yield* runOkfit(["validate"], { cwd: sandbox.cwd, env: sandbox.env });
				const result = yield* runOkfit(["validate"], {
					cwd: sandbox.cwd,
					env: { ...sandbox.env, OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint },
				});
				assert.deepStrictEqual(yield* collector.requests, []);
				assert.strictEqual(result.stdout, plain.stdout);
				assert.strictEqual(result.stderr, plain.stderr);
				assert.strictEqual(result.exitCode, plain.exitCode);
			}),
		),
	);

	it.effect("exports nothing when OTEL_SDK_DISABLED is true", () =>
		withCollector((collector) =>
			Effect.gen(function* () {
				const sandbox = yield* cleanSandbox;
				const plain = yield* runOkfit(["validate"], { cwd: sandbox.cwd, env: sandbox.env });
				const result = yield* runOkfit(["validate"], {
					cwd: sandbox.cwd,
					env: { ...sandbox.env, ...exportEnv(collector.endpoint), OTEL_SDK_DISABLED: "true" },
				});
				assert.deepStrictEqual(yield* collector.requests, []);
				assert.strictEqual(result.stdout, plain.stdout);
				assert.strictEqual(result.stderr, plain.stderr);
				assert.strictEqual(result.exitCode, plain.exitCode);
			}),
		),
	);

	it.effect("an unreachable collector changes neither stdout nor the exit code", () =>
		Effect.gen(function* () {
			const sandbox = yield* cleanSandbox;
			const plain = yield* runOkfit(["validate", "--format", "json"], {
				cwd: sandbox.cwd,
				env: { ...sandbox.env, OKFIT_NOW: FIXED_NOW },
			});
			// A loopback port nothing listens on, so every post is refused. The exporter may write a line to stderr.
			const down = yield* OtlpCollector.refusingEndpoint();
			const result = yield* runOkfit(["validate", "--format", "json"], {
				cwd: sandbox.cwd,
				env: { ...sandbox.env, OKFIT_NOW: FIXED_NOW, ...exportEnv(down) },
			});
			assert.strictEqual(result.stdout, plain.stdout);
			assert.strictEqual(result.exitCode, plain.exitCode);
		}).pipe(Effect.provide(CollectorServer), Effect.provide(TestPlatform)),
	);

	it.effect("a run that fails still exports", () =>
		withCollector((collector) =>
			Effect.gen(function* () {
				// Exit 1: a bundle with one error finding.
				const findings = yield* Effect.promise(async (): Promise<Sandbox> => {
					const sandbox = await makeSandbox();
					await copyFixtureInto(PROFILE_BAD_FIXTURE, join(sandbox.cwd, "okf"));
					return sandbox;
				});
				const failed = yield* runOkfit(["validate"], {
					cwd: findings.cwd,
					env: { ...findings.env, ...exportEnv(collector.endpoint) },
				});
				assert.strictEqual(failed.exitCode, 1);
				const findingsSpans = yield* collector.spans;
				assert.include(
					findingsSpans.map((span) => span.name),
					"Validate.run",
				);
				// Findings are a result, not a failure: the run span and `Okfit.run` end without an error status or an
				// `error.type`, though the exit code is 1.
				for (const name of [RUN_SPAN, "Okfit.run"]) {
					const findingsRun = findingsSpans.find((span) => span.name === name);
					assert.deepStrictEqual(findingsRun && [findingsRun.status.code, "error.type" in findingsRun.attributes], [
						0,
						false,
					]);
				}

				// Exit 3: a config that does not parse.
				const malformed = yield* Effect.promise(async (): Promise<Sandbox> => {
					const sandbox = await makeSandbox();
					await writeFile(join(sandbox.cwd, "bad.toml"), `[bundle\npath = "okf"\n`, "utf8");
					return sandbox;
				});
				const before = (yield* collector.spans).length;
				const broken = yield* runOkfit(["validate", "--config", join(malformed.cwd, "bad.toml")], {
					cwd: malformed.cwd,
					env: { ...malformed.env, ...exportEnv(collector.endpoint) },
				});
				assert.strictEqual(broken.exitCode, 3);
				const delivered = (yield* collector.spans).slice(before);
				assert.isAbove(delivered.length, 0, "the failing run delivered no span");
				// A typed failure ends the kit's run span as an error and names the error; `Okfit.run`, its child, ends as an
				// error too and sets no `error.type` of its own.
				const brokenMain = delivered.find((span) => span.name === RUN_SPAN);
				assert.deepStrictEqual(brokenMain && [brokenMain.status.code, brokenMain.attributes["error.type"]], [
					2,
					"ConfigMalformedError",
				]);
				const brokenRun = delivered.find((span) => span.name === "Okfit.run");
				assert.deepStrictEqual(brokenRun && [brokenRun.status.code, "error.type" in brokenRun.attributes], [2, false]);
				assert.strictEqual(brokenRun?.parentSpanId, brokenMain?.spanId);
			}),
		),
	);

	// Catches: a failed span exporting the error's message or stack trace. Effect's exporter records a failure as the
	// span's status message and as an `exception` event with the message and a stack trace, and the kit's
	// `TelemetryRedaction.layer` (wrapped around the exporter in `telemetry.ts`) rewrites each to the error's tag, so a run
	// that fails on a malformed config exports no config file path and no install path. The CLI's own stderr is not
	// redacted: it still names the file. The sentinel sits on line 1, where the parser reports
	// `ExpectedTableHeaderClose at 1:9`; it is in neither the exported text nor the stderr, because that parser's message
	// names a position and not the text. That is a fact about this parser's message, not a promise about every error.
	it.effect("a failed run's spans carry the error's tag and no message, path or stack", () =>
		withCollector((collector) =>
			Effect.gen(function* () {
				const malformed = yield* Effect.promise(async (): Promise<Sandbox> => {
					const sandbox = await makeSandbox();
					await writeFile(join(sandbox.cwd, "bad.toml"), `[bundle CONFIG_SENTINEL_77\npath = "okf"\n`, "utf8");
					return sandbox;
				});
				const configPath = join(malformed.cwd, "bad.toml");
				const broken = yield* runOkfit(["validate", "--config", configPath], {
					cwd: malformed.cwd,
					env: { ...malformed.env, ...exportEnv(collector.endpoint) },
				});
				assert.strictEqual(broken.exitCode, 3);
				// Control: the program's own stderr keeps the full message, so the path is there to be redacted.
				assert.include(broken.stderr, configPath);

				const spans = yield* collector.spans;
				// The kit's run span carries `error.type`, the name of the error, and is the parent of `Okfit.run`.
				const main = spans.find((span) => span.name === RUN_SPAN);
				assert.strictEqual(main?.attributes["error.type"], "ConfigMalformedError");
				assert.strictEqual(main?.status.message, "ConfigMalformedError");
				const mainException = main?.events.find((event) => event.name === "exception");
				assert.strictEqual(mainException?.attributes["exception.message"], "ConfigMalformedError");
				const run = spans.find((span) => span.name === "Okfit.run");
				assert.isDefined(run);
				assert.strictEqual(run?.parentSpanId, main?.spanId);
				// The status message is the tag too, and no path.
				assert.strictEqual(run?.status.message, "ConfigMalformedError");
				const exception = run?.events.find((event) => event.name === "exception");
				assert.isDefined(exception);
				assert.strictEqual(exception?.attributes["exception.type"], "ConfigMalformedError");
				assert.strictEqual(exception?.attributes["exception.message"], "ConfigMalformedError");
				assert.strictEqual(exception?.attributes["exception.stacktrace"], "ConfigMalformedError: ConfigMalformedError");
				// The control for the checks below: the parse span failed and was exported, with its tag in place of the
				// parser's text.
				const parse = spans.find((span) => span.name === "effected.toml.Toml.parse");
				assert.isDefined(parse);
				assert.notInclude(parse?.status.message ?? "", "ExpectedTableHeaderClose");
				// Nothing that left the machine holds the config path, the sandbox or the sentinel.
				const exported = JSON.stringify(yield* collector.requests);
				assert.notInclude(exported, configPath);
				assert.notInclude(exported, malformed.cwd);
				assert.notInclude(exported, "CONFIG_SENTINEL_77");
			}),
		),
	);

	it.effect("does not load the exporter module unless an OTLP endpoint is set", () =>
		Effect.gen(function* () {
			const sandbox = yield* cleanSandbox;
			const loaded = (env: Record<string, string>, name: string) =>
				Effect.gen(function* () {
					const log = join(dirname(sandbox.cwd), `loads-${name}.log`);
					const result = yield* runOkfit(["validate", "--format", "json"], {
						cwd: sandbox.cwd,
						env: { ...sandbox.env, ...env, OKFIT_TEST_LOAD_LOG: log },
						nodeArgs: ["--import", LOAD_OBSERVER],
					});
					assert.strictEqual(result.exitCode, 0);
					return readFileSync(log, "utf8").split("\n");
				});

			// The cases that must not load it: nothing set, a blank endpoint, an endpoint with the SDK disabled.
			const absent: ReadonlyArray<Record<string, string>> = [
				{},
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "   ", OTEL_TRACES_EXPORTER: "otlp" },
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1", OTEL_TRACES_EXPORTER: "otlp", OTEL_SDK_DISABLED: "true" },
			];
			for (const [index, env] of absent.entries()) {
				const urls = yield* loaded(env, `absent-${index}`);
				// The observer saw the run: the program loaded, so a missing telemetry.js is a real absence.
				assert.include(urls, BUILT_MAIN, JSON.stringify(env));
				assert.notInclude(urls, BUILT_TELEMETRY, JSON.stringify(env));
			}

			// The positive control: an endpoint loads it, whether or not a signal exporter is named.
			const present: ReadonlyArray<Record<string, string>> = [
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" },
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1", OTEL_TRACES_EXPORTER: "otlp" },
			];
			for (const [index, env] of present.entries()) {
				const urls = yield* loaded(env, `present-${index}`);
				assert.include(urls, BUILT_MAIN, JSON.stringify(env));
				assert.include(urls, BUILT_TELEMETRY, JSON.stringify(env));
			}
		}).pipe(Effect.provide(TestPlatform)),
	);

	// An observability typo must not stop the command: the exporter fails to build (core reads the variables with
	// `Config` and dies), the run proceeds without telemetry, and stderr gets one line that names the variable and
	// never its value. `--format json` keeps the run's own stderr empty, so that line is all of it.
	for (const [variable, value] of [
		["OTEL_EXPORTER_OTLP_ENDPOINT", "not a url SECRET"],
		["OTEL_BSP_SCHEDULE_DELAY", "not-a-number-SECRET"],
		["OTEL_SDK_DISABLED", "maybe-SECRET"],
	] as const) {
		it.effect(`a malformed ${variable} turns telemetry off and changes neither stdout nor the exit code`, () =>
			withCollector((collector) =>
				Effect.gen(function* () {
					const sandbox = yield* cleanSandbox;
					const base = { ...sandbox.env, OKFIT_NOW: FIXED_NOW };
					const plain = yield* runOkfit(["validate", "--format", "json"], { cwd: sandbox.cwd, env: base });
					const result = yield* runOkfit(["validate", "--format", "json"], {
						cwd: sandbox.cwd,
						// The endpoint is a real collector unless it is the variable under test.
						env: { ...base, ...exportEnv(collector.endpoint), [variable]: value },
					});
					assert.isAbove(plain.stdout.length, 0);
					assert.strictEqual(result.exitCode, plain.exitCode);
					assert.strictEqual(result.stdout, plain.stdout);
					assert.strictEqual(plain.stderr, "");
					assert.strictEqual(result.stderr, `okfit: telemetry is off: ${variable} is not valid\n`);
					assert.notInclude(result.stderr, "SECRET");
					assert.deepStrictEqual(yield* collector.requests, []);
				}),
			),
		);
	}

	// Catches: `OKFIT_TRACE_LEVEL` not reaching the program's spans: the kit opens one `Debug` span for each config file
	// the engine reads (`effected.files.AtomicFile.readFileStringOption`), so a project with a config file exports it at
	// the default level and not at `info`, while the run's own spans ship at both. The clean fixture carries no config
	// file of its own, so the sandbox gets a minimal one.
	it.effect("OKFIT_TRACE_LEVEL=info drops the Debug span of a config read", () =>
		Effect.gen(function* () {
			const exportedNames = (extra: Record<string, string>) =>
				withCollector((collector) =>
					Effect.gen(function* () {
						const sandbox = yield* Effect.promise(async (): Promise<Sandbox> => {
							const one = await makeSandbox();
							await copyFixtureInto(CLEAN_FIXTURE, one.cwd);
							await writeFile(join(one.cwd, ".okfit.toml"), '[bundle]\npath = "okf"\n', "utf8");
							return one;
						});
						const result = yield* runOkfit(["validate"], {
							cwd: sandbox.cwd,
							env: { ...sandbox.env, ...exportEnv(collector.endpoint), ...extra },
						});
						assert.strictEqual(result.exitCode, 0);
						return (yield* collector.spans).map((span) => span.name);
					}),
				);
			const byDefault = yield* exportedNames({});
			assert.include(byDefault, "Validate.run");
			assert.include(byDefault, CONFIG_READ_SPAN);
			const atInfo = yield* exportedNames({ OKFIT_TRACE_LEVEL: "info" });
			assert.include(atInfo, "Validate.run");
			assert.notInclude(atInfo, CONFIG_READ_SPAN);
		}),
	);
});
