import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Diagnostic } from "@okfit/core";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { forDiagnostics } from "../../src/render/exit.js";
import { JsonEnvelope, json } from "../../src/render/json.js";
import { collectSet } from "../../src/render/set.js";
import { runSet } from "../../src/validate/runSet.js";
import { ENGINE_VERSION } from "../../src/version.js";
import { withDir } from "../utils/git.js";
import { singleBundleEnvelope } from "../utils/jsonSnapshot.js";
import { posixPath } from "../utils/nodePath.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const SKIP = { tier: "edit" } as const;
const OWN = (extra: string): string => `[bundle]\npath = "."\n${extra}`;
const GOOD = "---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n\nAn idea.\n";
const UNCLOSED = "---\ntype: Note\ntitle: Open\n\n# Open\n";

const stored: Record<string, unknown> = JSON.parse(
	readFileSync(resolve(import.meta.dirname, "../fixtures/json/single-bundle-envelope.json"), "utf8"),
);

/**
 * `aa`: the software-project profile, no index, so `missing_index = "error"` is a lint error (exit 1). `bb`: declared only in the local
 * config, declares an OKF version and holds a file whose frontmatter never closes (a conformance error, exit 2). `gone` is declared and
 * absent.
 */
const FILES: Record<string, string> = {
	"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.gone]\npath = "gone"\n',
	"okfit.local.toml": '[bundles.bb]\npath = "bb"\n',
	"aa/okfit.toml": OWN('profile = "software-project"\n[lint]\nmissing_index = "error"\n'),
	"aa/idea.md": GOOD,
	"bb/okfit.toml": OWN('profile = "none"\n'),
	"bb/index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n',
	"bb/idea.md": GOOD,
	"bb/open.md": UNCLOSED,
};

const runAll = (dir: string, files: Record<string, string> = FILES) =>
	Effect.gen(function* () {
		yield* writeTree(dir, files);
		const set = yield* setAt(dir);
		const bundles = yield* selectBundles(set, Option.none());
		return { set, result: yield* runSet({ set, bundles, now, ...SKIP }) };
	}).pipe(Effect.provide(platform));

describe("a single-bundle envelope", () => {
	it("keeps every existing key, its value and its position (byte-compatible)", () => {
		const today = singleBundleEnvelope();
		assert.strictEqual(JSON.stringify(today), JSON.stringify({ ...stored, engine_version: ENGINE_VERSION }));
		// control: the stored envelope is not trivially empty
		assert.isAbove((stored.diagnostics as ReadonlyArray<unknown>).length, 3);
	});

	it("differs from the stored one only by the new keys", () => {
		const bundles = [
			{
				name: "okf",
				path: "okf",
				access: "read-write",
				state: "present",
				declared_in: "project",
				concepts: 4,
				okf_version: "0.3",
				profile: "software-project",
			},
		] as const;
		const configSources = [{ path: "/repo/okfit.toml", tier: "project" }];
		const next = singleBundleEnvelope({ bundle: "okf", bundles, configSources });
		// the new keys are there
		assert.deepStrictEqual(next.bundles, bundles);
		assert.deepStrictEqual(next.config_sources, configSources);
		const diagnostics = next.diagnostics as ReadonlyArray<Record<string, unknown>>;
		assert.isAbove(diagnostics.length, 0);
		assert.isTrue(diagnostics.every((d) => d.bundle === "okf"));
		// and removing only them gives today's bytes
		const { bundles: _b, config_sources: _c, ...rest } = next;
		const stripped = {
			...rest,
			diagnostics: diagnostics.map(({ bundle: _bundle, ...d }) => d),
		};
		assert.strictEqual(JSON.stringify(stripped), JSON.stringify({ ...stored, engine_version: ENGINE_VERSION }));
	});
});

describe("collectSet", () => {
	it.effect("stamps each diagnostic with its bundle, lists every bundle and sums the concepts", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { set, result } = yield* runAll(dir);
				const out = collectSet(result, posixPath);
				assert.isAbove(out.diagnostics.length, 0);
				const bundlesWithDiagnostics = new Set(out.diagnostics.map((d) => d.bundle));
				assert.deepStrictEqual([...bundlesWithDiagnostics].toSorted(), ["aa", "bb"]);
				// listed in the order of the run, each by its own entry
				assert.deepStrictEqual(
					out.bundles.map((b) => [b.name, b.path, b.access, b.state, b.declared_in, b.concepts, b.okf_version]),
					[
						["bb", "bb", "read-write", "present", "local", 1, "0.3"],
						["aa", "aa", "read-write", "present", "project", 1, null],
						["gone", "gone", "read-write", "not-mounted", "project", 0, null],
					],
				);
				// the file with unclosed frontmatter is a finding, not a concept
				assert.strictEqual(out.concepts, 2);
				// a not-mounted bundle has no okf_version and no profile, only a state
				const gone = out.bundles.find((b) => b.name === "gone");
				assert.strictEqual(gone?.profile, null);
				assert.strictEqual(gone?.okf_version, null);
				// the profile is the name today's single-bundle envelope reports, and null for `profile = "none"`
				assert.strictEqual(out.bundles.find((b) => b.name === "aa")?.profile, "software-project");
				assert.strictEqual(out.bundles.find((b) => b.name === "bb")?.profile, null);
				// control: the set really has the three bundles
				assert.deepStrictEqual(
					set.bundles.map((b) => b.name),
					["bb", "aa", "gone"],
				);
			}),
		),
	);

	it.effect("takes a bundle with more findings than one call takes arguments", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { result } = yield* runAll(dir);
				const count = 200_000;
				const finding = Diagnostic.make({ file: "a.md", code: "broken-links", severity: "warning", message: "m" });
				const runs = result.runs.map((run) => ({
					...run,
					result: Option.map(run.result, (ran) => ({
						...ran,
						report: { ...ran.report, lint: Array.from({ length: count }, () => finding) },
					})),
				}));
				assert.isAbove(collectSet({ ...result, runs }, posixPath).diagnostics.length, count);
			}),
		),
	);

	it.effect("the exit code of the merged list is the worst across bundles", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { result } = yield* runAll(dir);
				const out = collectSet(result, posixPath);
				const of = (name: string) => out.diagnostics.filter((d) => d.bundle === name);
				assert.strictEqual(forDiagnostics(of("aa")), 1);
				assert.strictEqual(forDiagnostics(of("bb")), 2);
				assert.strictEqual(forDiagnostics(out.diagnostics), 2);
			}),
		),
	);

	it.effect("a finding that belongs to no bundle is rendered with no bundle key, first", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { result } = yield* runAll(dir);
				const issue = Diagnostic.make({
					file: "checkouts/pat",
					code: "bundle-config-invalid",
					severity: "warning",
					message: "does not parse",
				});
				const out = collectSet({ ...result, issues: [issue] }, posixPath);
				const first = out.diagnostics[0];
				assert.strictEqual(first?.code, "bundle-config-invalid");
				assert.isFalse(Object.hasOwn(first ?? {}, "bundle"));
				// every other diagnostic still names its bundle
				assert.isTrue(out.diagnostics.slice(1).every((d) => d.bundle !== undefined));
			}),
		),
	);

	it.effect("a bundle that is alone in the run still names itself", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { set } = yield* runAll(dir);
				const only = yield* selectBundles(set, Option.some("bb")).pipe(Effect.provide(platform));
				const result = yield* runSet({ set, bundles: only, now, ...SKIP }).pipe(Effect.provide(platform));
				const out = collectSet(result, posixPath);
				assert.strictEqual(out.bundles.length, 1);
				assert.isAbove(out.diagnostics.length, 0);
				assert.isTrue(out.diagnostics.every((d) => d.bundle === "bb"));
			}),
		),
	);

	it.effect("an invalid bundle is listed with its own finding, which names it", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { result } = yield* runAll(dir, {
					"okfit.toml": '[bundles.bad]\npath = "bad"\n',
					"bad/okfit.toml": "this is [not toml",
					"bad/index.md": "# Index\n",
				});
				const out = collectSet(result, posixPath);
				const bad = out.bundles.find((b) => b.name === "bad");
				assert.deepStrictEqual([bad?.state, bad?.concepts, bad?.okf_version, bad?.profile], ["invalid", 0, null, null]);
				assert.isAbove(out.diagnostics.length, 0);
				assert.isTrue(out.diagnostics.every((d) => d.bundle === "bad"));
			}),
		),
	);
});

describe("the envelope of a run over a set", () => {
	it.effect("decodes through JsonEnvelope with bundles, config sources and a bundle on every diagnostic", () =>
		withDir("okfit-jsonset-", (dir) =>
			Effect.gen(function* () {
				const { set, result } = yield* runAll(dir);
				const out = collectSet(result, posixPath);
				const envelope = json({
					okfitVersion: "0.1.0",
					producer: "okfit",
					okfVersion: null,
					root: set.projectRoot,
					profile: null,
					exitCode: forDiagnostics(out.diagnostics),
					concepts: out.concepts,
					diagnostics: out.diagnostics,
					bundles: out.bundles,
					configSources: set.sources,
				});
				const wire = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(envelope)));
				const decoded = Schema.decodeUnknownSync(JsonEnvelope)(wire);
				assert.strictEqual(decoded.exit_code, 2);
				assert.strictEqual(decoded.summary.concepts, 2);
				assert.strictEqual(decoded.profile, null);
				assert.strictEqual(decoded.okf_version, null);
				assert.deepStrictEqual(
					decoded.bundles?.map((b) => b.name),
					["bb", "aa", "gone"],
				);
				assert.isAbove(decoded.diagnostics.length, 0);
				assert.isTrue(decoded.diagnostics.every((d) => d.bundle === "aa" || d.bundle === "bb"));
				// the config files that were loaded: the project file and its local overlay
				assert.deepStrictEqual(
					decoded.config_sources?.map((s) => s.tier),
					["project", "local"],
				);
				assert.deepStrictEqual(
					decoded.config_sources?.map((s) => s.path.split("/").at(-1)),
					["okfit.toml", "okfit.local.toml"],
				);
			}),
		),
	);

	it("leaves both keys out when the caller gives neither", () => {
		const plain = singleBundleEnvelope();
		assert.isFalse(Object.hasOwn(plain, "bundles"));
		assert.isFalse(Object.hasOwn(plain, "config_sources"));
		assert.isTrue((plain.diagnostics as ReadonlyArray<object>).every((d) => !Object.hasOwn(d, "bundle")));
	});
});
