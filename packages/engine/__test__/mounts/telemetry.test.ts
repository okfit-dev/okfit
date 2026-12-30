/**
 * @module-tag unit
 */

// A git failure of the mount plumbing (`MountGitError`) and of the project-root read (`ProjectGitError`) reaches the
// span of the operation that failed. Each entry point wraps its exporter in the kit's `TelemetryRedaction.layer`, so a
// failed span exports the error's tag where it would export the message. These errors' messages hold git's output by
// contract (their text is for the person who ran the command), so the redaction is what keeps that output off the
// wire: this builds the exporter the same way over the kit's loopback `OtlpCollector`, fails each error under its real
// span and holds what the collector received. (The entry points' own wrap is pinned by the CLI's e2e suite and the MCP
// and language servers' unit tests.)

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { TelemetryRedaction } from "@effected/kit";
import { OtlpCollector } from "@effected/plugin/testing";
import type { MountSpec } from "@okfit/engine";
import { MountPlumbing, inspectCheckouts } from "@okfit/engine";
import { Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp } from "effect/observability";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { RepositoryConfigRefusedError } from "../../src/provenance/RepositoryGit.js";
import { ROOT, SEED, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { withDir } from "../utils/git.js";
import { LEAK, assertLeaky, assertScrubbed, leakyGitFailure } from "../utils/gitLeak.js";
import { setAt, writeTree } from "../utils/set.js";

/** What git printed that the failing error's message holds, and no span may export. */
const GIT_TEXT = "fatal: bad object in";

/** The exporter an entry point builds, pointed at `endpoint`: JSON over OTLP/HTTP under the kit's redaction. */
const exporter = (endpoint: string) =>
	TelemetryRedaction.layer(Otlp.layerJson({ baseUrl: endpoint, resource: { serviceName: "okfit-test" } })).pipe(
		Layer.provide(FetchHttpClient.layer),
	);

/** Runs `program` under the exporter and answers what the collector received once the exporter's scope has flushed. */
const exportedBy = <A, E, R>(program: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const collector = yield* OtlpCollector.make;
		yield* program.pipe(Effect.provide(exporter(collector.endpoint)), Effect.scoped);
		return { spans: yield* collector.spans, requests: JSON.stringify(yield* collector.requests) };
	}).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));

describe("what a git failure of the mount plumbing and the project root exports", () => {
	it.live("a MountGitError exports its tag and none of git's output", () =>
		withDir("okfit-telemetry-", (dir) =>
			Effect.gen(function* () {
				const path = join(dir, "vendor", "docs");
				yield* Effect.promise(() => mkdir(path, { recursive: true }));
				yield* writeTree(path, { "readme.md": "a file, so the directory is read as a checkout" });
				const spec: MountSpec = {
					name: "docs",
					url: "https://github.com/o/docs.git",
					path,
					kind: "clone",
					superproject: dir,
					sparse: Option.none(),
					branch: Option.none(),
				};
				const leak = { ...LEAK, checkout: path, gitDir: join(dir, ".git", "modules", "docs") };
				const failing = leakyGitFailure(leak, path);
				assertLeaky(failing, leak);
				const git = Git.layerTest({ treeIdentity: () => Effect.fail(failing) });
				const plumbing = MountPlumbing.layer.pipe(Layer.provide(Layer.merge(git, NodeServices.layer)));

				const held = yield* exportedBy(
					Effect.gen(function* () {
						const mounts = yield* MountPlumbing;
						// The control: the caller holds the error, and its message does name git's output.
						const error = yield* Effect.flip(mounts.inspect(spec, { fetch: false }));
						assert.strictEqual(error._tag, "MountGitError");
						assert.include(error.message, GIT_TEXT);
					}).pipe(Effect.provide(plumbing)),
				);

				const failed = held.spans.find((span) => span.name === "MountPlumbing.inspect");
				assert.isDefined(failed, "no MountPlumbing.inspect span was exported");
				assert.strictEqual(failed?.status.message, "MountGitError");
				assert.notInclude(held.requests, GIT_TEXT);
				assertScrubbed(held.requests, "the exported spans", leak);
			}),
		),
	);

	it.live("a ProjectGitError exports its tag and none of git's output", () =>
		withDir("okfit-telemetry-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[checkouts.fine]\nrepo = "o/fine"\npath = "fine"\nkind = "clone"\n',
				});
				const set = yield* setAt(dir);
				const failing = leakyGitFailure(LEAK, dir);
				assertLeaky(failing, LEAK);
				const git = Git.layerTest({
					treeIdentity: () => Effect.fail(failing),
					remoteUrl: () => Effect.succeed(Option.none()),
				});

				const held = yield* exportedBy(
					Effect.gen(function* () {
						const error = yield* Effect.flip(inspectCheckouts(set, { fetch: false, names: [] }));
						assert.strictEqual((error as { _tag: string })._tag, "ProjectGitError");
						assert.include(error.message, GIT_TEXT);
					}).pipe(
						Effect.provide(
							Layer.mergeAll(
								MountPlumbing.layer.pipe(Layer.provide(Layer.merge(git, NodeServices.layer))),
								git,
								NodeServices.layer,
							),
						),
					),
				);

				const failed = held.spans.find((span) => span.name === "Checkouts.inspect");
				assert.isDefined(failed, "no Checkouts.inspect span was exported");
				assert.strictEqual(failed?.status.message, "ProjectGitError");
				assert.notInclude(held.requests, GIT_TEXT);
				assertScrubbed(held.requests, "the exported spans");
			}),
		),
	);
});

describe("what a failed bundle exports", () => {
	// Catches: the engine ending `Validate.run` with the error that failed the bundle, whose message holds a path, and
	// the exporter letting the message through: only the error's tag may leave.
	it.live("a Validate.run that a check failed exports the error's tag and not the path its message holds", () =>
		Effect.gen(function* () {
			const directory = "/secret/dir/checkout";
			const failing = new RepositoryConfigRefusedError({ directory, keys: ["core.fsmonitor"] });
			// The control: the error's own message does name the path.
			assert.include(failing.message, directory);
			const refusing = probe({
				id: "refusing",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				effect: Effect.fail(failing),
			}).check;

			const held = yield* exportedBy(
				Effect.gen(function* () {
					const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [refusing] });
					yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
					yield* Effect.ignore(engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" })));
				}).pipe(Effect.provide(enginePlatform(SEED))),
			);

			const failed = held.spans.find((span) => span.name === "Validate.run");
			assert.isDefined(failed, "no Validate.run span was exported");
			assert.strictEqual(failed?.status.message, "RepositoryConfigRefusedError");
			assert.notInclude(held.requests, directory);
		}),
	);
});
