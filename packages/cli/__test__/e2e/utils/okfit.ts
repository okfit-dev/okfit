import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RunCollectError } from "@effected/commands";
import { Run } from "@effected/commands"; // CMD/Run.d.ts:452
import { ENGINE_VERSION } from "@okfit/engine";
import type { Duration } from "effect";
import { Clock, Effect, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { ChildProcess } from "effect/process";
import { SIBLINGS_IMPORT, SIBLINGS_MODE } from "../../../../../lib/test/e2e-siblings.mjs";

export { SIBLINGS_IMPORT };

/** The built bin, resolved from this file's own location (contract section 6.3). */
export const BIN: string = resolve(
	import.meta.dirname,
	"..",
	"..",
	"..",
	"dist",
	"prod",
	"npm",
	"pkg",
	"bin",
	"okfit.js",
);

/**
 * The `engine_version` a spawned bin reports. The built engine is stamped with the version in the engine's source
 * manifest, so that manifest is the independent expectation: read from `packages/engine/package.json`, never from the
 * built manifest the child itself loads, which would make the check compare a build with itself. Never from this
 * process's source import either, which reports the `0.0.0` placeholder. Under `OKFIT_E2E_SIBLINGS=source` the child
 * runs the same source, so the placeholder is the right answer.
 */
export const CHILD_ENGINE_VERSION: string =
	SIBLINGS_MODE === "source"
		? ENGINE_VERSION
		: (
				JSON.parse(
					readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "engine", "package.json"), "utf8"),
				) as { readonly version: string }
			).version;

/** Everything one `okfit` run produced. */
export interface OkfitRun {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number;
}

/**
 * What a run says where the scanner has no build (macOS), and does not say where it has one: left out of `stderr`, so a test
 * expects the same text on every platform. Every other reason a bundle was not checked is kept.
 */
const NO_BUILD = /^secrets: not checked[^\n]*\(Betterleaks has no build for this platform\)\n/gm;

/**
 * One spawn of the built bin (K-43): `ChildProcess.make(process.execPath,
 * [...SIBLINGS_IMPORT, BIN, ...args], { env })` through `Run.collect` (G-3, okfit #5), `env` explicit and
 * `extendEnv` never set — `PATH` passed through, `HOME` and all four
 * `XDG_*` variables pointed at per-test temp directories (a `Sandbox` from
 * `fixtures.ts`), `NO_COLOR=1`, and `OKFIT_NOW` when a test needs a fixed
 * clock.
 *
 * `SIBLINGS_IMPORT` (`lib/test/e2e-siblings.mjs`) makes the child load the built `@okfit/*` siblings, as a user's
 * install does; `OKFIT_E2E_SIBLINGS=source` loads their TypeScript through tsx instead.
 *
 * A non-zero exit is DATA, never a failure: `1`, `2`, `3` and `64` are
 * frequently the thing under test — `Run.collect` never turns a non-zero
 * exit into a typed failure (its `CommandOutput.exitCode` carries it). The
 * error channel is `Run.collect`'s own `RunCollectError`
 * (`CommandFailedError` for a spawn that never started, a timeout or a child a
 * signal ended, `CommandOutputError` for output over `Run.collect`'s 16 MiB
 * per-stream ceiling — never exercised here, the CLI runs over small fixtures) rather
 * than the narrower `PlatformError` this helper carried before delegating
 * (K-9..K-11): acceptable for a TEST helper, per G-3.
 *
 * @public
 */
export const runOkfit = (
	args: ReadonlyArray<string>,
	options: {
		readonly cwd: string;
		readonly env: Readonly<Record<string, string>>;
		readonly stdin?: string;
		/** Extra `node` arguments after the sibling import and before the bin, such as a test-owned `--import` preload. */
		readonly nodeArgs?: ReadonlyArray<string>;
		/**
		 * End the child after this long, with `SIGKILL` a second after `SIGTERM`, and fail the run. For a run that may never
		 * end: a child blocked in an `open` ignores `SIGTERM`, and the test's own timeout would leave it running. It counts
		 * real time, under `it.effect` too: a child does not wait for the test clock, which stands still.
		 */
		readonly timeout?: Duration.Input;
	},
): Effect.Effect<OkfitRun, RunCollectError, ChildProcessSpawner.ChildProcessSpawner> =>
	Run.collect(
		ChildProcess.setCwd(
			ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, ...(options.nodeArgs ?? []), BIN, ...args], {
				// FORCE_COLOR=0 first so a caller's env still wins: it beats NO_COLOR and the TTY check
				// since @effected/cli-kit 0.11, and the sandbox env alone only sets NO_COLOR (okfit #232).
				env: { FORCE_COLOR: "0", ...options.env },
				// exactOptionalPropertyTypes: omit the key when no stdin is given.
				...(options.stdin === undefined ? {} : { stdin: Stream.make(new TextEncoder().encode(options.stdin)) }),
			}),
			options.cwd,
		),
		options.timeout === undefined ? {} : { timeout: options.timeout, killGrace: "1 second" },
	).pipe(
		Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
		Effect.map((run) => ({ ...run, stderr: run.stderr.replace(NO_BUILD, "") })),
	);
