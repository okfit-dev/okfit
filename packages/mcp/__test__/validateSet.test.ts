import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { GitHistory } from "@okfit/profiles";
import { Effect, FileSystem, Layer } from "effect";
import type { ValidateBundleParams } from "../src/schema/tools.js";
import { handleValidateBundle } from "../src/tools/validateBundle.js";
import { cliValidateReport } from "./utils/engineReport.js";
import { copyFixtureProject, copyMountedSetProject, listTree, markPrivate } from "./utils/fixtureProject.js";
import { PlatformLayer, makeHarness } from "./utils/harness.js";
import { git, scratchGitEnv } from "./utils/hostileCheckout.js";

const NodeFs = NodeFileSystem.layer;
const NOW = "2026-10-01T00:00:00Z";

type Structured = Record<string, unknown> & {
	readonly diagnostics?: ReadonlyArray<{
		readonly code: string;
		readonly bundle?: string;
		readonly file?: string;
		readonly severity?: string;
		readonly message?: string;
	}>;
	readonly bundles?: ReadonlyArray<{ readonly name: string }>;
	readonly error?: { readonly _tag: string; readonly inputs?: ReadonlyArray<string> };
};

const withoutProducer = (value: Structured) => {
	const { okfit_version: _version, producer: _producer, distribution: _distribution, ...rest } = value;
	return rest;
};

const call = (root: string, args: Record<string, unknown>) =>
	Effect.gen(function* () {
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		return yield* harness.callTool("validate_bundle", args);
	});

describe("validate_bundle over a bundle set", () => {
	it.effect("one bundle reports what `okfit validate --bundle api --format json` prints, references included", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const result = yield* call(root, { bundle: "api", now: NOW });
			assert.notOk(result.isError);
			const got = result.structuredContent as Structured;
			assert.strictEqual(got.producer, "@okfit/mcp");
			// control: without the reference context this lint would be absent
			assert.include(
				(got.diagnostics ?? []).map((d) => d.code),
				"reference-missing",
			);
			assert.deepStrictEqual(withoutProducer(got), yield* cliValidateReport(root, { bundle: "api", now: NOW }));
			assert.deepStrictEqual(
				got.bundles?.map((b) => b.name),
				["api"],
			);
		}).pipe(Effect.scoped),
	);

	it.effect("all: true reports the whole set as the CLI prints it, every finding naming its bundle", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const result = yield* call(root, { all: true, now: NOW });
			assert.notOk(result.isError);
			const got = result.structuredContent as Structured;
			assert.deepStrictEqual(withoutProducer(got), yield* cliValidateReport(root, { now: NOW }));
			const named = (got.diagnostics ?? []).filter((d) => d.bundle !== undefined);
			assert.isAbove(named.length, 0);
			assert.isAbove((got.bundles ?? []).length, 1);
			// the broken bundle's own config finding is reported against it
			assert.isTrue((got.diagnostics ?? []).some((d) => d.bundle === "broken"));
		}).pipe(Effect.scoped),
	);

	it.effect("all with bundle, or all with documents, is ConflictingInputs on the success channel", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const withBundle = yield* call(root, { all: true, bundle: "api" });
			assert.notOk(withBundle.isError);
			const a = withBundle.structuredContent as Structured;
			assert.strictEqual(a.ok, false);
			assert.strictEqual(a.error?._tag, "ConflictingInputs");
			assert.deepStrictEqual(a.error?.inputs, ["all", "bundle"]);
			const withDocs = yield* call(root, { all: true, documents: [{ path: "decisions/new.md", text: "x" }] });
			assert.notOk(withDocs.isError);
			const b = withDocs.structuredContent as Structured;
			assert.strictEqual(b.error?._tag, "ConflictingInputs");
			assert.deepStrictEqual(b.error?.inputs, ["all", "documents"]);
		}).pipe(Effect.scoped),
	);

	it.effect("documents stand in for disk in a read-only bundle and nothing is written to it", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const infra = `${root}/mounts/knowledge/infra`;
			const before = yield* listTree(infra);
			const text = "---\ntype: Decision\ntitle: New\ndescription: A new one.\nstatus: stable\n---\n\n# New\n\nBody.\n";
			const result = yield* call(root, { bundle: "infra", now: NOW, documents: [{ path: "decisions/new.md", text }] });
			assert.notOk(result.isError);
			const got = result.structuredContent as Structured;
			assert.strictEqual(got.bundles?.[0]?.name, "infra");
			assert.strictEqual(got.summary !== undefined && (got.summary as { concepts: number }).concepts, 3);
			assert.deepStrictEqual(yield* listTree(infra), before);
			const fs = yield* FileSystem.FileSystem;
			assert.isFalse(yield* fs.exists(`${infra}/decisions/new.md`));
		}).pipe(Effect.provide(NodeFs), Effect.scoped),
	);

	it.effect("a project with one bundle answers as before, plus a one-entry bundles array", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("project");
			const result = yield* call(root, { now: NOW });
			assert.notOk(result.isError);
			const got = result.structuredContent as Structured;
			assert.strictEqual(got.bundles?.length, 1);
			assert.deepStrictEqual(
				withoutProducer(got),
				yield* cliValidateReport(root, { bundle: got.bundles?.[0]?.name ?? "", now: NOW }),
			);
		}).pipe(Effect.scoped),
	);

	it.effect("a bundle that fails to load under all is a refused call naming it", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			// Past Bundle.load's depth limit (256 levels): a content-based load failure that works whoever runs the test.
			mkdirSync(`${root}/mounts/notes/api/${"d/".repeat(260)}`, { recursive: true });
			const result = yield* call(root, { all: true, now: NOW });
			assert.isTrue(result.isError);
			assert.include(result.content[0]?.text ?? "", 'bundle "api"');
			// The hint fits what failed: the root is there, the tree under it is too deep.
			assert.include(result.content[0]?.text ?? "", "nests directories deeper");
			assert.notInclude(result.content[0]?.text ?? "", "does not exist");
		}).pipe(Effect.scoped),
	);

	// The engine's set step loads the bundles to validate and those their declared references point into, so a call that
	// names one bundle fails only when it, or a bundle it references, cannot be loaded.
	it.effect("a named bundle that declares no references validates though another present bundle cannot be loaded", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			// Control: before `infra` breaks, the bundle that references it (`api`) validates.
			assert.notOk((yield* call(root, { bundle: "api", now: NOW })).isError);
			// Past Bundle.load's depth limit (256 levels): a content-based load failure that works whoever runs the test.
			mkdirSync(`${root}/mounts/knowledge/infra/${"d/".repeat(260)}`, { recursive: true });
			const result = yield* call(root, { bundle: "okf", now: NOW });
			assert.notOk(result.isError);
			const got = result.structuredContent as Structured;
			assert.deepStrictEqual(
				got.bundles?.map((b) => b.name),
				["okf"],
			);
			// Control: `api` declares a reference to `infra`, so it needs `infra` loaded and fails with it.
			const referencing = yield* call(root, { bundle: "api", now: NOW });
			assert.isTrue(referencing.isError);
			assert.include(referencing.content[0]?.text ?? "", 'bundle "infra"');
		}).pipe(Effect.scoped),
	);

	it.effect(
		"with no bundle named, the own bundle declared but absent is an isError refusal carrying the okfit init hint",
		() =>
			Effect.gen(function* () {
				const root = yield* copyMountedSetProject();
				rmSync(`${root}/okf`, { recursive: true });
				const result = yield* call(root, { now: NOW });
				assert.isTrue(result.isError);
				assert.include(result.content[0]?.text ?? "", "okfit init");
				assert.isUndefined(result.structuredContent);
				// control: a mounted bundle of the same project still validates, so the refusal is about the own bundle
				const named = yield* call(root, { bundle: "infra", now: NOW });
				assert.notOk(named.isError);
			}).pipe(Effect.scoped),
	);

	it.effect("a set whose only bundle is not mounted reports the CLI's set envelope, not a refusal", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject({ own: false });
			const fs = yield* FileSystem.FileSystem;
			yield* fs.remove(`${root}/mounts`, { recursive: true });
			const result = yield* call(root, { all: true, now: NOW });
			assert.notOk(result.isError);
			const got = result.structuredContent as Structured;
			assert.notStrictEqual(got.ok, false);
			assert.deepStrictEqual(withoutProducer(got), yield* cliValidateReport(root, { now: NOW }));
			assert.isTrue((got.bundles ?? []).every((b) => (b as { state?: string }).state !== "present"));
		}).pipe(Effect.provide(NodeFs), Effect.scoped),
	);

	it.effect("an unknown bundle, or none named where several are present, is data on the success channel", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject({ own: false });
			const unknown = yield* call(root, { bundle: "nope" });
			assert.notOk(unknown.isError);
			assert.strictEqual((unknown.structuredContent as Structured).error?._tag, "UnknownBundle");
			const none = yield* call(root, {});
			assert.notOk(none.isError);
			assert.strictEqual((none.structuredContent as Structured).error?._tag, "BundleRequired");
		}).pipe(Effect.scoped),
	);
});

describe("validate_bundle and the findings of the set itself", () => {
	/** The mounted set in a git repository whose git-ignored local config (a declared scratch checkout) is staged or not. */
	const project = Effect.gen(function* () {
		yield* scratchGitEnv;
		const root = yield* copyMountedSetProject();
		writeFileSync(
			`${root}/.config/okfit.local.toml`,
			'[checkouts.scratch]\nrepo = "acme/scratch"\npath = "mounts/scratch"\nkind = "path"\n',
		);
		git(root, ["-c", "init.defaultBranch=main", "init", "-q"]);
		return root;
	});

	const codes = (result: { readonly structuredContent?: unknown }) =>
		(result.structuredContent as { diagnostics: ReadonlyArray<{ code: string; bundle?: string }> }).diagnostics.map(
			(d) => d.code,
		);

	it.effect(
		"reports a tracked local config when no bundle is named or with all: true, not for a named bundle",
		() =>
			Effect.gen(function* () {
				const root = yield* project;
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				// control: the local file is not tracked yet, so nothing is flagged
				assert.notInclude(codes(yield* harness.callTool("validate_bundle", { now: NOW })), "config-local-tracked");
				git(root, ["add", ".config/okfit.local.toml"]);
				const unnamed = yield* harness.callTool("validate_bundle", { now: NOW });
				assert.include(codes(unnamed), "config-local-tracked");
				const finding = (
					unnamed.structuredContent as { diagnostics: ReadonlyArray<{ code: string; bundle?: string }> }
				).diagnostics.find((d) => d.code === "config-local-tracked");
				assert.isUndefined(finding?.bundle, "a finding of the set itself belongs to no bundle");
				assert.include(
					codes(yield* harness.callTool("validate_bundle", { all: true, now: NOW })),
					"config-local-tracked",
				);
				// naming one bundle asks about that bundle only, as `okfit validate --bundle` does
				assert.notInclude(
					codes(yield* harness.callTool("validate_bundle", { bundle: "okf", now: NOW })),
					"config-local-tracked",
				);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.effect(
		"naming a bundle asks git nothing about the set itself, and its own untracked resources are still found",
		() =>
			Effect.gen(function* () {
				const root = yield* project;
				yield* markPrivate(root);
				writeFileSync(`${root}/.gitignore`, "ignored.txt\n");
				writeFileSync(`${root}/ignored.txt`, "x\n");
				writeFileSync(
					`${root}/okf/cites.md`,
					'---\ntype: Reference\ntitle: Cites\ndescription: Cites an ignored file.\nresource: "../ignored.txt"\n---\n\n# Cites\n',
				);
				const recorder = GitFixture.recorder({ members: ["lsFiles", "untrackedFiles"] });
				const layer = Layer.mergeAll(recorder.layer.pipe(Layer.provide(Git.layer)), GitHistory.layer).pipe(
					Layer.provideMerge(PlatformLayer),
				);
				const report = (params: ValidateBundleParams) =>
					Effect.map(
						handleValidateBundle(root, { now: NOW, ...params }),
						(result) => result as unknown as Structured,
					).pipe(Effect.provide(layer));
				const real = realpathSync(root);
				const at = (cwd: unknown) => realpathSync(String(cwd));
				/**
				 * What only the checks of the set ask: the project's untracked files (the private names) and the index entry of
				 * the local config (whether it is tracked). The index of the project is left out: the bundle's own
				 * untracked-resource check reads it too.
				 */
				const privateNames = () => recorder.callsTo("untrackedFiles").filter(([cwd]) => at(cwd) === real);
				const localConfig = () => recorder.callsTo("lsFiles").filter(([cwd]) => at(cwd) === `${real}/.config`);
				yield* report({});
				assert.isAbove(privateNames().length, 0, "control: with no bundle named the private names are asked about");
				assert.isAbove(localConfig().length, 0, "control: with no bundle named the local config is asked about");
				recorder.clear();
				const named = yield* report({ bundle: "okf" });
				assert.deepStrictEqual(privateNames(), []);
				assert.deepStrictEqual(localConfig(), []);
				assert.include(
					(named.diagnostics ?? []).map((d) => d.code),
					"resource-untracked",
				);
				assert.deepStrictEqual(withoutProducer(named), yield* cliValidateReport(root, { bundle: "okf", now: NOW }));
			}).pipe(Effect.scoped),
		30_000,
	);

	it.effect(
		"reports a public file that names a private concept, and repeats nothing of it",
		() =>
			Effect.gen(function* () {
				const root = yield* project;
				yield* markPrivate(root);
				writeFileSync(`${root}/README.md`, "[the uptime number](mounts/knowledge/infra/metrics/uptime.md)\n");
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				const result = yield* harness.callTool("validate_bundle", { now: NOW });
				const found = ((result.structuredContent as Structured).diagnostics ?? []).filter(
					(d) => d.code === "private-concept-named",
				);
				assert.strictEqual(found.length, 1);
				assert.deepInclude(found[0], { file: "README.md", severity: "warning" });
				assert.isUndefined(found[0]?.bundle);
				// The structured content and its text rendering, both.
				assert.notInclude(JSON.stringify(result), "uptime");
				assert.notInclude(
					codes(yield* harness.callTool("validate_bundle", { bundle: "okf", now: NOW })),
					"private-concept-named",
				);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.effect(
		"reports a checkout with an unfinished move, once and as a finding of no bundle, and not for a named bundle",
		() =>
			Effect.gen(function* () {
				const root = yield* project;
				const config = `${root}/.config/okfit.toml`;
				const kb =
					'\n[checkouts.kb]\nrepo = "acme/kb"\nkind = "clone"\npath = "kb"\naccess = "read-write"\nbundles = []\n';
				writeFileSync(config, `${readFileSync(config, "utf8")}${kb}`);
				mkdirSync(`${root}/kb/.git`, { recursive: true });
				writeFileSync(`${root}/kb/okfit.toml`, "[contribute]\n");
				writeFileSync(
					`${root}/kb/.git/okfit-submit.json`,
					JSON.stringify({
						version: 2,
						entries: [],
						retired: [],
						built: [],
						carried: { commit: "a".repeat(40), switched: true },
					}),
				);
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				const found = (
					(yield* harness.callTool("validate_bundle", { now: NOW })).structuredContent as Structured
				).diagnostics?.filter((d) => d.code === "checkout-unsettled");
				assert.lengthOf(found ?? [], 1);
				assert.deepInclude(found?.[0], {
					file: ".config/okfit.toml",
					severity: "warning",
					message: "an earlier checkout move in kb is unfinished; run okfit bundles settle kb",
				});
				assert.isUndefined(found?.[0]?.bundle);
				assert.notInclude(
					codes(yield* harness.callTool("validate_bundle", { bundle: "okf", now: NOW })),
					"checkout-unsettled",
				);
			}).pipe(Effect.scoped),
		30_000,
	);
});
