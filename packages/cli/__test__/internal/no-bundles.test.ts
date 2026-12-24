import { assert, describe, it } from "@effect/vitest";
import type { BundleEntry } from "@okfit/engine";
import { Effect } from "effect";
import { describeNoBundles, noBundlesLine } from "../../src/internal/bundle-set.js";

/** The slice of a project `noBundlesLine` reads; `bundles` entries are never looked into, only counted. */
const project = (options: {
	readonly bundles?: ReadonlyArray<BundleEntry>;
	readonly discover?: ReadonlyArray<string>;
	readonly checkouts?: number;
	readonly named?: boolean;
	readonly configPath?: string | undefined;
}) =>
	({
		set: {
			bundles: options.bundles ?? [],
			checkouts: Array.from({ length: options.checkouts ?? 0 }),
			config: {
				extensions: {},
				...(options.discover === undefined ? {} : { bundle_set: { discover: options.discover } }),
			},
		},
		resolved: { configPath: "configPath" in options ? options.configPath : "/work/repo/okfit.toml" },
		named: options.named ?? false,
	}) as unknown as Parameters<typeof noBundlesLine>[0];

describe("describeNoBundles", () => {
	it("names a config with no discovery patterns", () => {
		assert.strictEqual(
			describeNoBundles({ config: "okfit.toml", patterns: [], checkouts: 0 }),
			"no bundles: okfit.toml declares none and sets no discovery patterns",
		);
	});

	it("names patterns that match nothing, all of them", () => {
		assert.strictEqual(
			describeNoBundles({ config: "okfit.toml", patterns: ["*/okfit.toml", "docs/*/okfit.toml"], checkouts: 0 }),
			'no bundles: okfit.toml declares none and its discovery patterns "*/okfit.toml", "docs/*/okfit.toml" match nothing',
		);
	});

	it("names checkouts that hold no bundle when there are no patterns", () => {
		assert.strictEqual(
			describeNoBundles({ config: "okfit.toml", patterns: [], checkouts: 2 }),
			"no bundles: okfit.toml declares none and its checkouts hold none",
		);
	});

	it("names the default directory that is not there, when nothing declares a bundle or a set", () => {
		const input = { patterns: [], checkouts: 0, absent: "okf" };
		assert.strictEqual(
			describeNoBundles({ ...input, config: undefined }),
			"no bundles: this project declares none and has no okf directory",
		);
		assert.strictEqual(
			describeNoBundles({ ...input, config: "okfit.toml" }),
			"no bundles: okfit.toml declares none and the project has no okf directory",
		);
	});

	it("falls back to the project when no config file was found", () => {
		assert.strictEqual(
			describeNoBundles({ config: undefined, patterns: [], checkouts: 0 }),
			"no bundles: this project declares none and sets no discovery patterns",
		);
	});
});

describe("noBundlesLine", () => {
	const line = (input: Parameters<typeof project>[0]) => Effect.sync(() => noBundlesLine(project(input), "/work/repo"));

	it.effect("says so for a set with no pattern and no bundle", () =>
		Effect.gen(function* () {
			assert.strictEqual(yield* line({}), "no bundles: okfit.toml declares none and sets no discovery patterns");
		}),
	);

	it.effect("says so for patterns that match nothing, with the config path shown relative to the cwd", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* line({ discover: ["*/okfit.toml"], configPath: "/work/repo/sub/okfit.toml" }),
				'no bundles: sub/okfit.toml declares none and its discovery patterns "*/okfit.toml" match nothing',
			);
		}),
	);

	it.effect("says nothing for a set whose every bundle is not mounted: each has its own line", () =>
		Effect.gen(function* () {
			const notMounted = { name: "aa", state: "not-mounted" } as unknown as BundleEntry;
			assert.isUndefined(yield* line({ bundles: [notMounted], discover: ["*/okfit.toml"] }));
		}),
	);

	it.effect("says nothing when --bundle names one", () =>
		Effect.gen(function* () {
			assert.isUndefined(yield* line({ named: true }));
		}),
	);
});
