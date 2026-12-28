import { assert, describe, it } from "@effect/vitest";
import { Equal } from "effect";
import type { FileSubject } from "../src/FileScope.js";
import { selectsFile, severitiesOf, severityAt } from "../src/FileScope.js";
import type { NamespacedCode } from "../src/Namespace.js";
import { OkfitConfig } from "../src/OkfitConfig.js";

const at = (path: string, kind: FileSubject["kind"] = "concept"): FileSubject => ({ path, kind });
const withTables = (tables: Pick<OkfitConfig, "lint" | "overrides">): OkfitConfig => ({
	...OkfitConfig.DEFAULTS,
	...tables,
});
const { severityFor, scopedSeverityFor } = OkfitConfig;

describe("the family default", () => {
	it("sets every code of the family that no key names", () => {
		const config = withTables({ lint: { markdown: { default: "warn", line_length: "off" } } });
		assert.strictEqual(severityFor(config, "markdown/no-trailing-spaces"), "warning");
		assert.strictEqual(severityFor(config, "markdown/line-length"), "off");
	});

	it("is off when nothing sets it, whatever a profile declares", () => {
		assert.strictEqual(severityFor(OkfitConfig.DEFAULTS, "markdown/line-length"), "off");
		assert.strictEqual(
			severityFor(OkfitConfig.DEFAULTS, "markdown/line-length", { "line-length": { default: "error" } }),
			"off",
		);
	});

	it("does nothing in a profile's own table", () => {
		const config = withTables({ lint: { recipes: { default: "off" } } });
		assert.strictEqual(severityFor(config, "recipes/missing-photo"), "error");
		assert.strictEqual(
			severityFor(config, "recipes/missing-photo", { "missing-photo": { default: "warn" } }),
			"warning",
		);
	});
});

describe("overrides", () => {
	const config = withTables({
		lint: { broken_links: "warn", markdown: { line_length: "error" } },
		overrides: {
			b: { files: ["okf/gen/deep/**"], lint: { broken_links: "error" } },
			a: { files: ["okf/gen/**", "!okf/gen/keep.md"], lint: { broken_links: "off", markdown: { default: "off" } } },
			logs: { kinds: ["log"], lint: { broken_links: "info" } },
			both: { files: ["okf/x/**"], kinds: ["index"], lint: { missing_index: "off" } },
		},
	});

	it("apply to the files they select, in id order whatever order they are written in", () => {
		assert.strictEqual(severityFor(config, "broken-links", undefined, at("okf/a.md")), "warning");
		assert.strictEqual(severityFor(config, "broken-links", undefined, at("okf/gen/a.md")), "off");
		assert.strictEqual(severityFor(config, "broken-links", undefined, at("okf/gen/keep.md")), "warning");
		assert.strictEqual(severityFor(config, "broken-links", undefined, at("okf/gen/deep/a.md")), "error");
		assert.strictEqual(severityFor(config, "broken-links", undefined, at("okf/gen/log.md", "log")), "info");
	});

	it("leave out what a `!` entry names, whatever its place in the list", () => {
		for (const files of [
			["!okf/gen/keep.md", "okf/gen/**"],
			["okf/gen/**", "!okf/gen/keep.md"],
		]) {
			assert.isTrue(selectsFile({ files }, at("okf/gen/a.md")), files.join(" "));
			assert.isFalse(selectsFile({ files }, at("okf/gen/keep.md")), files.join(" "));
		}
	});

	it("apply in the code-unit order of their ids, where a natural or a Danish sort would not", () => {
		const files = ["okf/**"];
		const both = (first: string, second: string) =>
			withTables({
				overrides: {
					[second]: { files, lint: { broken_links: "error" } },
					[first]: { files, lint: { broken_links: "info" } },
				},
			});
		// Natural order puts "a10" after "a2", and Danish puts "aa" after "b". In code units both come first.
		assert.isAbove("a10".localeCompare("a2", "en", { numeric: true }), 0);
		assert.isAbove("aa".localeCompare("b", "da"), 0);
		for (const [first, second] of [
			["a10", "a2"],
			["aa", "b"],
			["a-c", "a0"],
		] as const) {
			const config = both(first, second);
			assert.strictEqual(severityFor(config, "broken-links", undefined, at("okf/a.md")), "error", first);
		}
	});

	it("need both when they name files and kinds", () => {
		assert.strictEqual(severityFor(config, "missing-index", undefined, at("okf/x/index.md", "index")), "off");
		assert.strictEqual(severityFor(config, "missing-index", undefined, at("okf/x/a.md")), "warning");
		assert.strictEqual(severityFor(config, "missing-index", undefined, at("okf/index.md", "index")), "warning");
	});

	it("beat a named base key with a family default", () => {
		assert.strictEqual(severityFor(config, "markdown/line-length", undefined, at("okf/gen/a.md")), "off");
		assert.strictEqual(severityFor(config, "markdown/line-length", undefined, at("okf/a.md")), "error");
	});

	it("leave the answer with no file alone, and list only the overrides that set the code", () => {
		assert.strictEqual(severityFor(config, "broken-links"), "warning");
		const scoped = scopedSeverityFor(config, "broken-links");
		assert.deepStrictEqual(
			scoped.overrides.map((entry) => entry.severity),
			["off", "error", "info"],
		);
		assert.deepStrictEqual(severitiesOf(scoped), ["warning", "off", "error", "info"]);
		assert.deepStrictEqual(scopedSeverityFor(config, "stale"), { severity: "info", overrides: [] });
	});

	it("set a profile's code by its table", () => {
		const own = withTables({ overrides: { a: { files: ["okf/**"], lint: { recipes: { missing_photo: "info" } } } } });
		assert.strictEqual(severityFor(own, "recipes/missing-photo", undefined, at("okf/a.md")), "info");
	});

	it("never turn unknown-type on while no type is declared", () => {
		const tables = { overrides: { a: { files: ["**"], lint: { unknown_type: "error" } } } } as const;
		assert.strictEqual(severityFor(withTables(tables), "unknown-type", undefined, at("okf/a.md")), "off");
		assert.strictEqual(
			severityFor({ ...withTables(tables), types: { Note: {} } }, "unknown-type", undefined, at("okf/a.md")),
			"error",
		);
	});

	it("with neither files nor kinds select nothing, so they are not listed", () => {
		assert.isFalse(selectsFile({}, at("okf/a.md")));
		const nowhere = withTables({ overrides: { a: { lint: { broken_links: "error" } } } });
		assert.deepStrictEqual(scopedSeverityFor(nowhere, "broken-links"), { severity: "warning", overrides: [] });
	});

	it("read a dot segment only where the glob writes its dot, and a path with no ./ before it or / after it", () => {
		const selects = (glob: string, path: string) => selectsFile({ files: [glob] }, at(path));
		for (const glob of ["**", "*/a.md"]) assert.isFalse(selects(glob, ".okf/a.md"), glob);
		assert.isTrue(selects(".okf/**", ".okf/a.md"));
		assert.isFalse(selects("okf/**", "okf/.x/a.md"));
		assert.isTrue(selects("okf/gen/**", "okf/gen/a.md"));
		for (const glob of ["./okf/gen/**", "okf/gen/", "okf/gen/**/"]) assert.isFalse(selects(glob, "okf/gen/a.md"), glob);
	});

	it("select nothing with a glob that does not compile", () => {
		assert.isFalse(selectsFile({ files: ["{a,b}".repeat(12)] }, at("okf/a.md")));
	});

	it("leave out the selector the config leaves out, so equal configs give equal values", () => {
		const scoped = scopedSeverityFor(config, "broken-links");
		assert.deepStrictEqual(scoped.overrides[2], { kinds: ["log"], severity: "info" });
		assert.isTrue(Equal.equals(scoped, scopedSeverityFor(structuredClone(config), "broken-links")));
		assert.strictEqual(severityAt(scoped, at("okf/gen/log.md", "log")), "info");
	});

	it("never reach a code that belongs to nobody: it stays an error", () => {
		const nobody = "brokn" as unknown as NamespacedCode;
		const lint = { brok: { brokn: "off", default: "off" }, markdown: { default: "off" } } as const;
		const tables = withTables({ lint, overrides: { a: { files: ["**"], lint } } });
		assert.deepStrictEqual(scopedSeverityFor(tables, nobody), { severity: "error", overrides: [] });
		assert.strictEqual(severityFor(tables, nobody, { brokn: { default: "off" } }, at("okf/a.md")), "error");
	});
});
