import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Effect, PlatformError } from "effect";
import { cliValidateReport } from "../utils/engineReport.js";
import { copyFixtureProject, copyMountedSetProject } from "../utils/fixtureProject.js";
import { makeHarness } from "../utils/harness.js";

// `validate_bundle` reads through the engine (`resolveFolderSet`, `openDocuments`, `runEntries`, one engine per call); the
// resources and the other tools still do not. The CLI report here is the envelope `collectSet` and `setEnvelope` build from the reference `runSet`
// path over the same tree (`cliValidateReport`), which every other command still calls: `@okfit/mcp` does not depend on
// `@okfit/cli`, and the engine's own parity test cannot import this package.

const NOW = "2026-10-01T00:00:00Z";

type Structured = Record<string, unknown> & {
	readonly diagnostics?: ReadonlyArray<{ readonly code: string; readonly bundle?: string }>;
};

const withoutProducer = (value: Structured) => {
	const { okfit_version: _version, producer: _producer, distribution: _distribution, ...rest } = value;
	return rest;
};

describe("validate_bundle through the engine", () => {
	it.effect("validate_bundle equals the CLI report for the same tree", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const harness = yield* makeHarness(root);
			yield* harness.initialize;

			const whole = yield* harness.callTool("validate_bundle", { all: true, now: NOW });
			assert.notOk(whole.isError);
			const all = whole.structuredContent as Structured;
			// Controls: the set holds several bundles and a cross-bundle finding, so equality is not over an empty report.
			assert.isAbove(Object.keys(all).length, 0);
			assert.include(
				(all.diagnostics ?? []).map((one) => one.code),
				"reference-missing",
			);
			assert.isAbove(new Set((all.diagnostics ?? []).map((one) => one.bundle)).size, 1);
			assert.deepStrictEqual(withoutProducer(all), yield* cliValidateReport(root, { now: NOW }));

			const one = yield* harness.callTool("validate_bundle", { bundle: "api", now: NOW });
			assert.notOk(one.isError);
			assert.deepStrictEqual(
				withoutProducer(one.structuredContent as Structured),
				yield* cliValidateReport(root, { bundle: "api", now: NOW }),
			);
		}).pipe(Effect.scoped),
	);

	it.effect("a malformed config refuses with today's text", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("broken-config");
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const result = yield* harness.callTool("validate_bundle", { now: NOW });
			assert.isTrue(result.isError);
			assert.strictEqual(result.content.length, 1);
			// Captured from the handler before it read through the engine, over this fixture, with its directory as `<root>`.
			assert.strictEqual(
				(result.content[0]?.text ?? "").replaceAll(root, "<root>"),
				"malformed config <root>/.config/okfit.toml: toml parse failed: UnterminatedString at 2:8. Check the project's .okfit.toml, okfit.toml, or .config/okfit.toml for a syntax or schema error; remove it to fall back to defaults. Try describe_vocabulary.",
			);
		}).pipe(Effect.scoped),
	);

	// The resources read the own bundle from disk on every read; nothing is held between reads (the resources are not on
	// the engine: one engine per call holds nothing, so reading through it would only add a validation per read). A held
	// bundle would serve the old text, still read a concept that was deleted, and refuse one that was added.
	it.effect("a resource read after the bundle changed on disk serves the new text", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("project");
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const revenue = "okf://concept/metrics/revenue";
			const churn = "okf://concept/metrics/churn";
			const newcomer = "okf://concept/metrics/newcomer";
			const uris = harness.listResources.pipe(
				Effect.map((all) => all.map((resource) => resource.uri)),
				Effect.orDie,
			);
			const marker = "A LINE ADDED AFTER THE FIRST READ";
			const churnText = (yield* harness.readResource(churn)).contents[0]?.text ?? "";
			// Controls: the marker is not in the first read, churn is read and listed, the new concept is neither.
			assert.notInclude((yield* harness.readResource(revenue)).contents[0]?.text ?? "", marker);
			assert.include(churnText, "title: Churn");
			assert.include(yield* uris, churn);
			assert.notInclude(yield* uris, newcomer);

			yield* Effect.sync(() => {
				appendFileSync(`${root}/bundle/metrics/revenue.md`, `\n${marker}\n`);
				rmSync(`${root}/bundle/metrics/churn.md`);
				writeFileSync(`${root}/bundle/metrics/newcomer.md`, churnText.replace("title: Churn", "title: Newcomer"));
			});

			// Before any call reloads the list: the changed concept reads new, the deleted one is refused.
			assert.include((yield* harness.readResource(revenue)).contents[0]?.text ?? "", marker);
			const gone = yield* harness.sendRequest("resources/read", { uri: churn });
			assert.ok(gone.error !== undefined);
			assert.include(JSON.stringify(gone), "no readable concept file at metrics/churn.md");

			// An own-bundle call reloads the list: the new concept is listed and read, the deleted one is gone.
			yield* harness.callTool("list_concepts", {});
			assert.include(yield* uris, newcomer);
			assert.notInclude(yield* uris, churn);
			assert.include((yield* harness.readResource(newcomer)).contents[0]?.text ?? "", "title: Newcomer");
		}).pipe(Effect.scoped),
	);

	// A read that fails while the project's config resolves is the project's own failure: the text names the phase and the
	// file, with the config hint and the tool. A failure while the set is built can be a checkout's, so it is one plain line
	// with no tool. `describe_vocabulary` resolves the config itself, in one step, so its text has no phase.
	const refusing = (
		root: string,
		method: "exists" | "readFileString" | "realPath",
		refused: (path: string) => boolean,
	) =>
		makeHarness(root, {
			wrapFileSystem: (fs) => ({
				...fs,
				[method]: (path: string) =>
					refused(path)
						? Effect.fail(
								PlatformError.systemError({
									_tag: "PermissionDenied",
									module: "FileSystem",
									method,
									pathOrDescriptor: path,
								}),
							)
						: fs[method](path),
			}),
		});
	const unreadableLocalConfig = (root: string) => refusing(root, "exists", (path) => path.endsWith("okfit.local.toml"));
	const HINT =
		"Check the project's .okfit.toml, okfit.toml, or .config/okfit.toml for a syntax or schema error; remove it to fall back to defaults.";

	for (const [name, method, refused, text] of [
		[
			"local config file",
			"exists",
			"/okfit.local.toml",
			`reading the local config file failed: PermissionDenied: FileSystem.exists (<root>/.config/okfit.local.toml). ${HINT} Try describe_vocabulary.`,
		],
		[
			"project config",
			"readFileString",
			"/.config/okfit.toml",
			`reading the project config failed: Failed to read config file at "<root>/.config/okfit.toml". ${HINT} Try describe_vocabulary.`,
		],
	] as const) {
		it.effect(`validate_bundle refuses an unreadable ${name} with the phase, the file, the hint and the tool`, () =>
			Effect.gen(function* () {
				const root = yield* copyFixtureProject("project");
				const harness = yield* refusing(root, method, (path) => path.endsWith(refused));
				yield* harness.initialize;
				const result = yield* harness.callTool("validate_bundle", { now: NOW });
				assert.isTrue(result.isError);
				assert.isUndefined(result.structuredContent);
				assert.strictEqual(result.content.length, 1);
				assert.strictEqual((result.content[0]?.text ?? "").replaceAll(root, "<root>"), text);
			}).pipe(Effect.scoped),
		);
	}

	it.effect("validate_bundle refuses a set it cannot build as one plain line with no suggested tool", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("project");
			const harness = yield* refusing(root, "realPath", (path) => path === root);
			yield* harness.initialize;
			const result = yield* harness.callTool("validate_bundle", { now: NOW });
			assert.isTrue(result.isError);
			assert.strictEqual(
				(result.content[0]?.text ?? "").replaceAll(root, "<root>"),
				`building the bundle set failed: PermissionDenied: FileSystem.realPath (<root>). ${HINT}`,
			);
		}).pipe(Effect.scoped),
	);

	it.effect("describe_vocabulary still refuses the same unreadable config with the tool named", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("project");
			const harness = yield* unreadableLocalConfig(root);
			yield* harness.initialize;
			const result = yield* harness.callTool("describe_vocabulary", {});
			assert.isTrue(result.isError);
			assert.strictEqual(
				(result.content[0]?.text ?? "").replaceAll(root, "<root>"),
				`PermissionDenied: FileSystem.exists (<root>/.config/okfit.local.toml). ${HINT} Try describe_vocabulary.`,
			);
		}).pipe(Effect.scoped),
	);
});
