import { assert, describe, it } from "@effect/vitest";
import { Effect, Equal, Schema } from "effect";
import type { FileSubject } from "../src/FileScope.js";
import { markdownSettingsAt } from "../src/MarkdownSettings.js";
import { OkfitConfig } from "../src/OkfitConfig.js";

// The settings of each markdown rule at one file: `[markdown.rules.<rule>]`, then the table of each `[overrides.<id>]` that
// selects the file.

type Tables = Pick<OkfitConfig, "markdown" | "overrides">;

const at = (path: string, kind: FileSubject["kind"] = "concept"): FileSubject => ({ path, kind });
const settingsOf = (tables: Tables, file?: FileSubject) =>
	markdownSettingsAt(OkfitConfig.scopedMarkdownSettings({ ...OkfitConfig.DEFAULTS, ...tables }), file);
const listed = (tables: Tables, file?: FileSubject) => Object.fromEntries(settingsOf(tables, file));

const BASE = {
	rules: { "line-length": { line_length: 80, tables: false }, "proper-names": { names: ["okfit", "OKF"] } },
};

describe("the settings of the markdown rules at a file", () => {
	it("are the base tables with no override, and nothing when the config has none", () => {
		assert.deepStrictEqual(listed({ markdown: BASE }, at("okf/a.md")), BASE.rules);
		assert.strictEqual(settingsOf({}, at("okf/a.md")).size, 0);
		assert.strictEqual(settingsOf({ markdown: {} }, at("okf/a.md")).size, 0);
	});

	it("take one override's keys over the base, for the files it selects only", () => {
		const tables: Tables = {
			markdown: BASE,
			overrides: {
				gen: {
					files: ["okf/gen/**"],
					markdown: { rules: { "line-length": { line_length: 200 }, "no-bare-urls": { x: 1 } } },
				},
			},
		};
		assert.deepStrictEqual(listed(tables, at("okf/gen/a.md")), {
			...BASE.rules,
			"line-length": { line_length: 200, tables: false },
			"no-bare-urls": { x: 1 },
		});
		assert.deepStrictEqual(listed(tables, at("okf/a.md")), BASE.rules);
		// With no file there is nothing for an override to select.
		assert.deepStrictEqual(listed(tables), BASE.rules);
	});

	it("take overlapping overrides in the code-unit order of their ids, whatever order they are written in", () => {
		const files = ["okf/**"];
		const line = (settings: Readonly<Record<string, unknown>>) => ({ rules: { "line-length": settings } });
		for (const [first, second] of [
			["a10", "a2"],
			["aa", "b"],
			["a-c", "a0"],
		] as const) {
			const tables: Tables = {
				markdown: BASE,
				overrides: {
					[second]: { files, markdown: line({ line_length: 2, code: 2 }) },
					[first]: { files, markdown: line({ line_length: 1, headings: 1 }) },
				},
			};
			assert.deepStrictEqual(
				listed(tables, at("okf/a.md"))["line-length"],
				{ line_length: 2, tables: false, headings: 1, code: 2 },
				first,
			);
		}
	});

	it("replace an array whole and merge a table in a setting", () => {
		const tables: Tables = {
			markdown: { rules: { r: { names: ["a", "b", "c"], style: { ordered: "one", bullet: "dash" } } } },
			overrides: { o: { files: ["**"], markdown: { rules: { r: { names: ["d"], style: { bullet: "plus" } } } } } },
		};
		assert.deepStrictEqual(listed(tables, at("okf/a.md")), {
			r: { names: ["d"], style: { ordered: "one", bullet: "plus" } },
		});
		// The config itself is left as it was.
		assert.deepStrictEqual(tables.markdown?.rules?.r?.names, ["a", "b", "c"]);
	});

	it("follow the kind of the file, alone or with its path", () => {
		const long = { rules: { "line-length": { line_length: 200 } } };
		const tables: Tables = {
			markdown: BASE,
			overrides: {
				logs: { kinds: ["log"], markdown: long },
				both: { files: ["okf/x/**"], kinds: ["index"], markdown: long },
			},
		};
		const lengthAt = (file: FileSubject) => listed(tables, file)["line-length"]?.line_length;
		assert.strictEqual(lengthAt(at("okf/log.md", "log")), 200);
		assert.strictEqual(lengthAt(at("okf/a.md")), 80);
		assert.strictEqual(lengthAt(at("okf/x/index.md", "index")), 200);
		assert.strictEqual(lengthAt(at("okf/x/a.md")), 80);
		assert.strictEqual(lengthAt(at("okf/index.md", "index")), 80);
	});

	it("leave out an override that selects no file or sets no setting, and a rule with none", () => {
		const scoped = OkfitConfig.scopedMarkdownSettings({
			...OkfitConfig.DEFAULTS,
			markdown: { rules: { empty: {} } },
			overrides: {
				nowhere: { markdown: { rules: { r: { x: 1 } } } },
				levels: { kinds: ["concept"], lint: { broken_links: "off" } },
				blank: { files: ["**"], markdown: { rules: { r: {} } } },
			},
		});
		assert.deepStrictEqual(scoped.overrides, []);
		assert.strictEqual(scoped.rules.size, 0);
	});

	it("are equal by what they hold, so a config read again changes nothing", () => {
		const build = (length: number): Tables => ({
			markdown: { rules: { "line-length": { line_length: 80 }, r: { names: ["a"] } } },
			overrides: { o: { files: ["okf/**"], markdown: { rules: { "line-length": { line_length: length } } } } },
		});
		assert.isTrue(Equal.equals(settingsOf(build(1), at("okf/a.md")), settingsOf(build(1), at("okf/a.md"))));
		assert.isFalse(Equal.equals(settingsOf(build(1), at("okf/a.md")), settingsOf(build(2), at("okf/a.md"))));
		// An override that no longer reaches the file, and one that never did, read alike.
		assert.isTrue(Equal.equals(settingsOf(build(1), at("x.md")), settingsOf(build(2), at("x.md"))));
	});

	it.effect("hold a key named like a member of Object.prototype as data", () =>
		Effect.gen(function* () {
			// From JSON text, which writes `__proto__` as an own key as the TOML parser does.
			const raw = JSON.parse(`{
				"markdown": { "rules": {
					"constructor": { "__proto__": { "polluted": "base", "kept": 1 }, "constructor": "base" }
				} },
				"overrides": { "constructor": { "files": ["okf/**"], "markdown": { "rules": {
					"constructor": { "__proto__": { "polluted": "over" }, "prototype": { "polluted": "over" } },
					"line-length": { "__proto__": { "polluted": "over" } }
				} } } }
			}`);
			const config = yield* Schema.decodeUnknownEffect(OkfitConfig)(raw);
			const settings = markdownSettingsAt(OkfitConfig.scopedMarkdownSettings(config), at("okf/a.md"));
			assert.deepStrictEqual([...settings.keys()].sort(), ["constructor", "line-length"]);
			const own = settings.get("constructor") ?? {};
			assert.sameMembers(Object.keys(own), ["__proto__", "constructor", "prototype"]);
			assert.deepStrictEqual(Object.getOwnPropertyDescriptor(own, "__proto__")?.value, { polluted: "over", kept: 1 });
			assert.strictEqual(Object.getOwnPropertyDescriptor(own, "constructor")?.value, "base");
			for (const held of [own, settings.get("line-length") ?? {}]) {
				assert.notProperty(Object.getPrototypeOf(held) ?? {}, "polluted");
			}
			assert.notProperty({}, "polluted");
			assert.notProperty(Object, "polluted");
			// A rule nobody set is not found, whatever its name.
			assert.isUndefined(settings.get("toString"));
			// And the difference counts: two values apart in such a key alone are not equal.
			const base = markdownSettingsAt(OkfitConfig.scopedMarkdownSettings(config), at("elsewhere.md"));
			assert.isFalse(Equal.equals(base, settings));
		}),
	);
});
