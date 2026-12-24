import { assert, describe, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { Check } from "../src/Check.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { Facts } from "../src/Facts.js";
import { overrideUnmatchedFindings } from "../src/internal/checks/overrides.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Profile } from "../src/Profile.js";

// `[markdown] files` and `exclude`: the Markdown files of the repository that the markdown rules judge outside every bundle.

const decode = (raw: Record<string, unknown>) => Effect.runSync(Schema.decodeUnknownEffect(OkfitConfig)(raw));
const refusal = (markdown: Record<string, unknown>) =>
	Effect.runSync(Effect.flip(Schema.decodeUnknownEffect(OkfitConfig)({ markdown }))).message;

describe("[markdown] files and exclude", () => {
	it("decode at the root, and are no unknown keys there", () => {
		const config = decode({
			markdown: { files: ["README.md", "docs/**/*.md"], exclude: ["**/CHANGELOG.md"], rulse: {} },
		});
		assert.deepStrictEqual(config.markdown?.files, ["README.md", "docs/**/*.md"]);
		assert.deepStrictEqual(config.markdown?.exclude, ["**/CHANGELOG.md"]);
		assert.deepStrictEqual(config.unknownPaths, { "markdown.rulse": true });
	});

	it("are unknown keys in an override", () => {
		const config = decode({
			overrides: { a: { kinds: ["file"], markdown: { files: ["README.md"], exclude: ["x.md"] } } },
		});
		assert.deepStrictEqual(config.overrides?.a?.kinds, ["file"]);
		assert.deepStrictEqual(config.unknownPaths, {
			"overrides.a.markdown.files": true,
			"overrides.a.markdown.exclude": true,
		});
	});

	it("are refused in a profile, which cannot widen what a project lints", () => {
		const manifest = {
			profile: { name: "recipes", version: "1.0.0", contract: 1 },
			markdown: { files: ["README.md"] },
		};
		const decoded = Profile.decodeManifest(manifest);
		assert.isTrue(Result.isFailure(decoded));
		if (Result.isFailure(decoded)) assert.deepStrictEqual(decoded.failure[0]?.path, ["markdown", "files"]);
	});

	for (const glob of [
		"../x.md",
		"docs/../../x.md",
		"/etc/*.md",
		"{..,docs}/*.md",
		"\\.\\./x.md",
		"C:/x.md",
		"!../x.md",
	]) {
		it(`refuse ${glob}, which could leave the project root`, () => {
			assert.include(refusal({ files: ["README.md", glob] }), "project root");
		});
	}

	it("take a name that only starts with two dots", () => {
		assert.deepStrictEqual(decode({ markdown: { files: ["..notes/a.md", "a...md"] } }).markdown?.files, [
			"..notes/a.md",
			"a...md",
		]);
	});

	it("refuse an empty list, a list of exclusions, and a `!` in exclude", () => {
		assert.include(refusal({ files: [] }), "at least one glob");
		assert.include(refusal({ files: ["!README.md"] }), "at least one glob");
		assert.include(refusal({ files: ["README.md"], exclude: ["!README.md"] }), "exclude");
	});
});

describe("a check that reads any Markdown document", () => {
	const spec = {
		id: "recipes/x",
		codes: ["recipes/x"],
		source: "profile",
		status: "implemented",
		kind: "memoized",
		reads: { markdown: Facts.Markdown },
		run: () => Effect.succeed([]),
	} as const;

	it("is the markdown check or the one for hard-wrapped paragraphs, and no other of core's", () => {
		const any = Object.values(CoreChecks).filter((check) => check.documents === "all");
		assert.deepStrictEqual(
			any.map(({ id }) => id),
			["hard-wrapped-paragraph", "markdown"],
		);
	});

	it("is of document scope", () => {
		assert.throws(
			() => Check.make({ ...spec, source: "core.lint", reads: {}, scope: "bundle", documents: "all" }),
			/document/,
		);
	});

	it("is not a profile's", () => {
		assert.throws(() => Check.make({ ...spec, scope: "document", documents: "all" }), /profile/);
		assert.strictEqual(Check.make({ ...spec, scope: "document", documents: "bundle" }).documents, "bundle");
	});
});

describe("override-unmatched in a project that lints repository files", () => {
	const layout = { files: ["a.md"], indexDirs: new Set([""]), readChangedIndexes: new Set<string>() };
	const messages = (prefix: string, files: ReadonlyArray<string>, outside: boolean) =>
		overrideUnmatchedFindings({ prefix, entries: [{ id: "o", files }], ...(outside ? { outside } : {}) }, layout).map(
			({ message }) => message,
		);

	it("judges only the globs written inside the bundle", () => {
		const globs = ["README.md", "**/CHANGELOG.md", "okf/gone.md", "./okf/a.md"];
		assert.lengthOf(messages("okf/", globs, false), 4);
		assert.lengthOf(messages("okf/", globs, true), 1);
		assert.include(messages("okf/", globs, true)[0], "okf/gone.md");
	});

	it("judges every glob for a bundle at the project root, which leaves no other file", () => {
		assert.lengthOf(messages("", ["gone.md"], true), 1);
	});
});
