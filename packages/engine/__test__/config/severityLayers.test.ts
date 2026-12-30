import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { SourceBoundary } from "@effected/workspaces/testing";
import type { LintConfig } from "@okfit/core";
import { LintCode, OkfitConfig, StyleBook, unknownConfigKeys } from "@okfit/core";
import { Cause, DateTime, Effect, Exit, Layer, Option, Schema } from "effect";
import { selectBundles } from "../../src/config/set.js";
import type { SeverityLayer } from "../../src/config/severityLayers.js";
import { SeverityLayers, mergeConfig, mergeResolvedConfig } from "../../src/config/severityLayers.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { describeProfile } from "../../src/render/context.js";
import { runSet } from "../../src/validate/runSet.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, resolvedAt, resultOf, setAt, writeTree } from "../utils/set.js";
import { lengthRule, ownStyle, paragraphRule, wordRule } from "../utils/styles.js";

const config = (raw: Record<string, unknown>): OkfitConfig => Schema.decodeUnknownSync(OkfitConfig)(raw);
const NOTHING = config({});

/** A layer the tag `strict` selects: most tests bring their own, and the one that ships is tested below. */
const posture = (levels: LintConfig, codes: SeverityLayer["codes"] = ["broken-links", "markdown/line-length"]) =>
	({
		id: "posture",
		codes,
		levels: (merged) => (merged.tags?.strict === undefined ? {} : levels),
	}) satisfies SeverityLayer;
const style: SeverityLayer = {
	id: "style",
	codes: ["missing-index"],
	levels: (merged) => (merged.tags?.terse === undefined ? {} : { missing_index: "off" }),
};
const STRICT = { tags: { strict: {} } };

describe("mergeConfig", () => {
	it("with no layer, or none that is selected, is DEFAULTS < profile < file for every config", () => {
		const configs = [
			NOTHING,
			config({ lint: { broken_links: "off", markdown: { default: "warn", line_length: "off" }, mine: { a: "info" } } }),
			config({ types: { Note: { shape: false } } }),
			config({ types: { Note: { shape: { sections: { why: { heading: "Why" } } } } } }),
			OkfitConfig.merge(
				config({ types: { Note: { shape: false } } }),
				config({ types: { Note: { shape: { sections: { how: { heading: "How" } } } } } }),
			),
			config({ bundle: { path: "x", profile: "none" }, tags: { a: { description: "A" } }, posture: { level: "x" } }),
			config({ overrides: { a: { files: ["x/**"], lint: { broken_links: "error" } } } }),
		];
		for (const profile of [undefined, ...configs]) {
			const base = profile === undefined ? OkfitConfig.DEFAULTS : OkfitConfig.merge(OkfitConfig.DEFAULTS, profile);
			assert.deepStrictEqual(mergeConfig({ profile }), base);
			for (const file of configs) {
				const today = OkfitConfig.merge(base, file);
				assert.deepStrictEqual(mergeConfig({ profile, file }), today);
				assert.deepStrictEqual(mergeConfig({ profile, file, layers: [posture({ broken_links: "error" })] }), today);
				// A selected layer changes `[lint]` and nothing else.
				const selecting = OkfitConfig.merge(file, config(STRICT));
				const { lint: _layered, ...rest } = mergeConfig({
					profile,
					file: selecting,
					layers: [posture({ broken_links: "error" })],
				});
				const { lint: _plain, ...expected } = OkfitConfig.merge(base, selecting);
				assert.deepStrictEqual(rest, expected);
			}
		}
	});

	const severityOf = (input: Parameters<typeof mergeConfig>[0], code: Parameters<typeof OkfitConfig.severityFor>[1]) =>
		OkfitConfig.severityFor(mergeConfig(input), code);

	it("a layer beats the profile's [lint], and the project's [lint] beats the layer", () => {
		const layers = [posture({ broken_links: "error", markdown: { line_length: "error" } })];
		const profile = config({ ...STRICT, lint: { broken_links: "off", markdown: { line_length: "off" } } });
		assert.strictEqual(severityOf({ profile, file: NOTHING }, "broken-links"), "off");
		assert.strictEqual(severityOf({ profile, file: NOTHING, layers }, "broken-links"), "error");
		assert.strictEqual(severityOf({ profile, file: NOTHING, layers }, "markdown/line-length"), "error");
		const file = config({ lint: { broken_links: "info", markdown: { line_length: "info" } } });
		assert.strictEqual(severityOf({ profile, file, layers }, "broken-links"), "info");
		assert.strictEqual(severityOf({ profile, file, layers }, "markdown/line-length"), "info");
	});

	it("the default of a family table in the project's [lint] beats the layer's codes of that family, and no other", () => {
		const layers = [posture({ broken_links: "error", markdown: { line_length: "error" } })];
		const file = config({ ...STRICT, lint: { markdown: { default: "info" } } });
		assert.strictEqual(severityOf({ file, layers }, "markdown/line-length"), "info");
		assert.strictEqual(severityOf({ file, layers }, "broken-links"), "error");
		// The profile's own default is below the layer.
		const profile = config({ lint: { markdown: { default: "info" } } });
		assert.strictEqual(severityOf({ profile, file: config(STRICT), layers }, "markdown/line-length"), "error");
		assert.strictEqual(severityOf({ profile, file: config(STRICT), layers }, "markdown/no-bare-urls"), "info");
	});

	it("under that default a code the profile names keeps the profile's level, as it does with no layer", () => {
		const layers = [posture({ markdown: { line_length: "error" } })];
		const profile = config({ lint: { markdown: { line_length: "off" } } });
		const file = config({ ...STRICT, lint: { markdown: { default: "info" } } });
		assert.strictEqual(severityOf({ profile, file }, "markdown/line-length"), "off");
		assert.strictEqual(severityOf({ profile, file, layers }, "markdown/line-length"), "off");
	});

	it("two layers may each set codes of one family", () => {
		const other: SeverityLayer = {
			id: "other",
			codes: ["markdown/no-bare-urls"],
			levels: () => ({ markdown: { no_bare_urls: "warn" } }),
		};
		const layers = [posture({ markdown: { line_length: "error" } }), other];
		assert.strictEqual(severityOf({ file: config(STRICT), layers }, "markdown/line-length"), "error");
		assert.strictEqual(severityOf({ file: config(STRICT), layers }, "markdown/no-bare-urls"), "warning");
	});

	it("an override beats the layer and the project's [lint], whichever file wrote it", () => {
		const overrides = { a: { files: ["x/**"], lint: { broken_links: "info" } } };
		const layers = [posture({ broken_links: "error" })];
		for (const input of [
			{ profile: config({ overrides }), file: config(STRICT) },
			{ file: config({ ...STRICT, overrides }) },
		]) {
			const merged = mergeConfig({ ...input, layers });
			const at = (path: string) =>
				OkfitConfig.severityFor(merged, "broken-links", undefined, { path, kind: "concept" });
			assert.strictEqual(at("x/a.md"), "info");
			assert.strictEqual(at("y/a.md"), "error");
		}
	});

	it("a layer the profile selects and one the file selects both apply, and neither sees the other's levels", () => {
		const seen: Array<unknown> = [];
		const watching = (layer: SeverityLayer): SeverityLayer => ({
			...layer,
			levels: (merged, styles) => {
				seen.push(merged);
				return layer.levels(merged, styles);
			},
		});
		const profile = config(STRICT);
		const file = config({ tags: { terse: {} } });
		const merged = mergeConfig({
			profile,
			file,
			layers: [watching(posture({ broken_links: "error" })), watching(style)],
		});
		assert.strictEqual(OkfitConfig.severityFor(merged, "broken-links"), "error");
		assert.strictEqual(OkfitConfig.severityFor(merged, "missing-index"), "off");
		const plain = mergeConfig({ profile, file });
		assert.deepStrictEqual(seen, [plain, plain]);
	});

	it("every core lint code can be set by a layer that lists it", () => {
		for (const code of LintCode.literals) {
			const levels = { [code.replaceAll("-", "_")]: "info" } as LintConfig;
			const merged = mergeConfig({
				file: config({ ...STRICT, types: { Note: { description: "A note." } } }),
				layers: [posture(levels, [code])],
			});
			assert.strictEqual(OkfitConfig.severityFor(merged, code), "info", code);
		}
	});

	it("a layer that sets a code outside its list is a defect that names it", () => {
		const input = (levels: LintConfig) => ({ file: config(STRICT), layers: [posture(levels)] });
		assert.throws(() => mergeConfig(input({ missing_index: "off" })), /severity layer "posture" .*missing_index/);
		assert.throws(() => mergeConfig(input({ markdown: { no_x: "off" } })), /"posture" .*markdown\.no_x/);
		// The default of a family reaches codes the layer does not list.
		assert.throws(() => mergeConfig(input({ markdown: { default: "off" } })), /"posture" .*markdown\.default/);
	});

	it("two layers that list one code are a defect that names both, selected or not", () => {
		const other: SeverityLayer = { id: "other", codes: ["broken-links"], levels: () => ({}) };
		assert.throws(
			() => mergeConfig({ file: NOTHING, layers: [posture({}), other] }),
			/"posture" and "other" .*broken-links/,
		);
	});
});

describe("mergeResolvedConfig", () => {
	it.effect(
		"runs the built-in layers, of which the writing style is the only one, and turns a broken layer into a defect",
		() =>
			Effect.gen(function* () {
				assert.deepStrictEqual(
					(yield* SeverityLayers).map(({ id, codes }) => [id, codes]),
					[["style", ["style-avoid", "style-sentence-length", "style-paragraph-length"]]],
				);
				const exit = yield* mergeResolvedConfig(undefined, config(STRICT), StyleBook.empty).pipe(
					Effect.provideService(SeverityLayers, [posture({ missing_index: "off" })]),
					Effect.exit,
				);
				assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause) && !Cause.hasFails(exit.cause));
			}),
	);
});

describe("the style layer", () => {
	const PLAIN = ownStyle({ length: lengthRule(5), simply: wordRule("simply", ""), calm: wordRule("calm", "", "info") });
	const SELECTED = { bundle: { style: "own" } };
	const levels = (profile: Record<string, unknown> | undefined, file: Record<string, unknown>, styles = PLAIN) =>
		Effect.map(
			mergeResolvedConfig(profile === undefined ? undefined : config(profile), config(file), styles),
			(merged) =>
				(["style-avoid", "style-sentence-length"] as const).map((code) => OkfitConfig.severityFor(merged, code)),
		);

	it.effect("default < profile < style < project [lint]: each beats the one before it", () =>
		Effect.gen(function* () {
			const profile = { lint: { style_avoid: "info", style_sentence_length: "error" } };
			assert.deepStrictEqual(yield* levels(undefined, {}), ["off", "off"]);
			assert.deepStrictEqual(yield* levels(profile, {}), ["info", "error"]);
			assert.deepStrictEqual(yield* levels(profile, SELECTED), ["warning", "info"]);
			assert.deepStrictEqual(yield* levels(profile, { ...SELECTED, lint: { style_avoid: "off" } }), ["off", "info"]);
			// The level is the highest of the rules that report the code.
			const louder = ownStyle({ length: lengthRule(5), longer: lengthRule(9, "warn") });
			assert.deepStrictEqual(yield* levels(profile, SELECTED, louder), ["info", "warning"]);
			const paragraph = ownStyle({ short: paragraphRule(8) });
			const merged = yield* mergeResolvedConfig(undefined, config(SELECTED), paragraph);
			assert.strictEqual(OkfitConfig.severityFor(merged, "style-paragraph-length"), "info");
		}),
	);

	it.effect("an override beats the style and the project's [lint]", () =>
		Effect.gen(function* () {
			const merged = yield* mergeResolvedConfig(
				undefined,
				config({
					...SELECTED,
					lint: { style_avoid: "warn" },
					overrides: { a: { files: ["x/**"], lint: { style_avoid: "error" } } },
				}),
				PLAIN,
			);
			const at = (path: string) => OkfitConfig.severityFor(merged, "style-avoid", undefined, { path, kind: "concept" });
			assert.deepStrictEqual([at("x/a.md"), at("y/a.md")], ["error", "warning"]);
		}),
	);

	it.effect("no selection, `none` and an unknown name merge as with no layer", () =>
		Effect.gen(function* () {
			for (const bundle of [{}, { style: "none" }, { style: "other" }]) {
				const file = config({ bundle });
				assert.deepStrictEqual(yield* mergeResolvedConfig(undefined, file, PLAIN), mergeConfig({ file }));
			}
		}),
	);
});

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const PLUGIN = `export default {
	contract: 1,
	name: "prof",
	types: { Note: { description: "A note." } },
	tags: { strict: { description: "Selects the posture." } },
	profiles: { home: { description: "The profile.", lint: { broken_links: "info" } } },
};
`;
const PROJECT = '[bundle]\npath = "okf"\nprofile = "prof/home"\n\n[plugins.prof]\npath = "tools/prof.js"\n';
const tree = (project = "", local?: string) => ({
	"package.json": '{ "type": "module" }\n',
	"tools/prof.js": PLUGIN,
	"okfit.toml": `${PROJECT}${project}`,
	...(local === undefined ? {} : { "okfit.local.toml": local }),
	"okf/index.md": "# Index\n",
	"okf/a.md": "---\ntype: Note\ntitle: A\ndescription: A note.\nstatus: stable\n---\n\n# A\n\n[gone](gone.md)\n",
	"okf/sub/index.md": "# Sub\n",
	"okf/sub/b.md": "---\ntype: Note\ntitle: B\ndescription: B note.\nstatus: stable\n---\n\n# B\n\n[gone](gone.md)\n",
});

/** The project at `dir` with `layers` in force: its own bundle, the levels its context shows and the findings of a run. */
const observe = (dir: string, layers: ReadonlyArray<SeverityLayer>) =>
	Effect.gen(function* () {
		const set = yield* setAt(dir);
		const own = Option.getOrThrow(set.own);
		const bundles = yield* selectBundles(set, Option.none());
		const run = yield* runSet({ set, bundles, now: DateTime.makeUnsafe("2026-12-01T00:00:00Z"), tier: "edit" });
		const context = describeProfile({ config: own.config, profile: own.profile, profileProse: own.profileProse });
		return {
			set,
			own,
			context,
			run: resultOf(run.runs, "okf").report.lint.map(({ file, code, severity }) => ({ file, code, severity })),
			shown: context.codes.find((each) => each.code === "broken-links"),
		};
	}).pipe(Effect.provideService(SeverityLayers, layers), Effect.provide(platform));

const brokenIn = (run: ReadonlyArray<{ readonly file: string; readonly code: string; readonly severity: string }>) =>
	run
		.filter((each) => each.code === "broken-links")
		.map((each) => [each.file, each.severity])
		.sort();

describe("a layer in a resolved project", { timeout: 60_000 }, () => {
	const layers = [posture({ broken_links: "error" })];
	for (const [name, files, levels] of [
		["over the profile", tree(), ["error", "error"]],
		["under the project's [lint]", tree('\n[lint]\nbroken_links = "warn"\n'), ["warning", "warning"]],
		["under the local overlay", tree("", '[lint]\nbroken_links = "warn"\n'), ["warning", "warning"]],
		[
			"under an override",
			tree('\n[overrides.sub]\nfiles = ["okf/sub/**"]\nlint = { broken_links = "info" }\n'),
			["error", "info"],
		],
	] as const) {
		it.effect(`${name}: the context shows the level a run reports`, () =>
			withDir("okfit-layer-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, files);
					const { run, shown } = yield* observe(dir, layers);
					assert.deepStrictEqual(brokenIn(run), [
						["a.md", levels[0]],
						["sub/b.md", levels[1]],
					]);
					assert.strictEqual(shown?.severity, levels[0]);
					// The level is the layer's: the core default and the owner of the code are shown as they are.
					assert.strictEqual(shown?.default, "warn");
					assert.strictEqual(shown?.owner, "core");
				}),
			),
		);
	}

	it.effect("changes nothing else a front end reads: whose words, whose types and tags, and the unknown keys", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, tree('\nstray = "x"\n[lint.markdown]\nBad-Key = "off"\n'));
				const plain = yield* observe(dir, []);
				const layered = yield* observe(dir, [posture({ broken_links: "error", markdown: { line_length: "warn" } })]);
				assert.deepStrictEqual(layered.own.profileProse, plain.own.profileProse);
				assert.deepStrictEqual(layered.context.types, plain.context.types);
				assert.deepStrictEqual(layered.context.tags, plain.context.tags);
				assert.strictEqual(layered.context.tags.get("strict")?.origin, "plugin");
				const unknown = (from: typeof plain) => from.run.filter((each) => each.code === "config-unknown-key");
				assert.isAbove(unknown(plain).length, 0);
				assert.deepStrictEqual(unknown(layered), unknown(plain));
				const known = [{ name: "prof", codes: [], styles: [], profiles: ["prof"] }];
				assert.deepStrictEqual(
					unknownConfigKeys(layered.own.config, known),
					unknownConfigKeys(plain.own.config, known),
				);
				// The file and the overlay are kept as they were written.
				const resolved = yield* resolvedAt(dir).pipe(Effect.provideService(SeverityLayers, layers));
				assert.notProperty(resolved.fileConfig.lint ?? {}, "broken_links");
			}),
		),
	);

	it.effect("a mounted bundle is judged by the layer its own config selects, not the consumer's", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[bundle]\npath = "okf"\nprofile = "none"\n\n[tags.strict]\ndescription = "x"\n\n[bundles.plain]\npath = "plain"\n\n[bundles.strict]\npath = "strict"\n',
					"okf/index.md": "# Index\n",
					"plain/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
					"plain/index.md": "# Plain\n",
					"strict/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n\n[tags.strict]\ndescription = "x"\n',
					"strict/index.md": "# Strict\n",
				});
				const { set } = yield* observe(dir, layers);
				const levelOf = (name: string) => OkfitConfig.severityFor(entryNamed(set, name).config, "broken-links");
				assert.deepStrictEqual(["okf", "plain", "strict"].map(levelOf), ["error", "warning", "error"]);
			}),
		),
	);

	it.effect("a mounted bundle's writing style is its own: it takes none from the consumer and gives it none", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				const styled = 'style = "house/own"\n\n[plugins.house]\npath = "house.mjs"\n';
				const house = (limit: number) =>
					`export default { contract: 1, name: "house", style_rules: { length: ${JSON.stringify(lengthRule(limit))} }, styles: { own: { rules: { length: true } } } };\n`;
				const page = "---\ntype: Note\ntitle: A\n---\n\n# A\n\nOne two three four five six.\n";
				yield* writeTree(dir, {
					"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${styled}\n[bundles.plain]\npath = "plain"\n\n[bundles.short]\npath = "short"\n`,
					"house.mjs": house(5),
					"okf/index.md": "# Index\n",
					"okf/a.md": page,
					"plain/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
					"plain/index.md": "# Plain\n",
					"plain/a.md": page,
					"short/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n${styled}`,
					"short/house.mjs": house(3),
					"short/index.md": "# Short\n",
					"short/a.md": page,
				});
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const { runs } = yield* runSet({
					set,
					bundles,
					now: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
					tier: "edit",
				});
				const found = ["okf", "plain", "short"].map((name) => [
					name,
					resultOf(runs, name)
						.report.lint.filter(({ code }) => code.startsWith("style-"))
						.map(({ message }) => message),
				]);
				assert.deepStrictEqual(Object.fromEntries(found), {
					okf: ["Sentence has 6 words; the limit is 5 (house/length)"],
					plain: [],
					short: ["Sentence has 6 words; the limit is 3 (house/length)"],
				});
			}).pipe(Effect.provide(platform)),
		),
	);
});

const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
// The scan leaves `.tsx` out unless asked, and the CLI has such files.
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"];

describe("the seam that gives a test its own layers", () => {
	it.effect("is named by no front end, no profile code and not by the engine's public entry", () =>
		Effect.gen(function* () {
			for (const src of [
				["packages", "core", "src"],
				["packages", "profiles", "src"],
				["packages", "cli", "src"],
				["packages", "mcp", "src"],
				["packages", "lsp", "src"],
				["packages", "plugin", "src"],
				["plugin", "src"],
				["vscode", "src"],
				["vscode", "server"],
			]) {
				const root = join(ROOT, ...src);
				const { files } = yield* SourceBoundary.scan({ root, rules: [], extensions: EXTENSIONS });
				assert.isAbove(files.length, 0, src.join("/"));
				// Read as text, so the reference's key inside a string counts too.
				const naming = files.filter((file) => /SeverityLayer/.test(readFileSync(join(root, file), "utf8")));
				assert.deepStrictEqual(naming, [], src.join("/"));
			}
			const engine = join(ROOT, "packages", "engine", "src");
			assert.notMatch(readFileSync(join(engine, "index.ts"), "utf8"), /SeverityLayer/);
			const { files } = yield* SourceBoundary.scan({ root: engine, rules: [], extensions: EXTENSIONS });
			assert.deepStrictEqual(
				files.filter((file) => /SeverityLayer/.test(readFileSync(join(engine, file), "utf8"))),
				["config/severityLayers.ts"],
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
