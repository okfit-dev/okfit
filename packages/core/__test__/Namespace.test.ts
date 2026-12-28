import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { CoreChecks } from "../src/CoreChecks.js";
import { CORE_CODE_NAMESPACES } from "../src/CoreCode.js";
import { ConformanceCode, Diagnostic, DiagnosticCode, LintCode, codeSourceOf } from "../src/Diagnostic.js";
import { BUILTIN_NAMESPACE, NamespacedCode, reservedNamespaceReason } from "../src/Namespace.js";
import { Plugin } from "../src/Plugin.js";

/** The namespaces core holds, besides `none` and the bare core `[lint]` keys. */
const HELD = ["core", "okf", "okfit", "markdown", "markdownlint", "shape", "style", "security", "profile", "migrate"];

describe("the namespaces", () => {
	it("holds each reserved one, whatever its case, and none that only contains one", () => {
		for (const name of ["none", "stale", ...HELD, "Markdown", "STYLE"]) {
			assert.isString(reservedNamespaceReason(name), name);
		}
		for (const name of ["markdowns", "mystyle", "shape-up", "okfit-extra", "not-core", "profiles", "security2"]) {
			assert.isUndefined(reservedNamespaceReason(name), name);
			assert.isTrue(Plugin.isCode(`${name}/x`), name);
		}
	});

	it("gives okfit's to a built-in plugin alone, and core puts nothing of its own in it", () => {
		assert.strictEqual(BUILTIN_NAMESPACE, "okfit");
		assert.isTrue(Plugin.isCode("okfit/publication-drift"));
		assert.isString(reservedNamespaceReason(BUILTIN_NAMESPACE));
		const core = [
			...ConformanceCode.literals,
			...LintCode.literals,
			...CORE_CODE_NAMESPACES.map(({ name }) => `${name}/`),
			...Object.values(CoreChecks).map(({ id }) => id),
		];
		assert.isAbove(core.length, 60);
		assert.deepStrictEqual(
			core.filter((name) => name === BUILTIN_NAMESPACE || name.startsWith(`${BUILTIN_NAMESPACE}/`)),
			[],
		);
	});
});

describe("a plugin's code", () => {
	it("is told from anything else", () => {
		for (const code of ["recipes/missing-photo", "okfit/project-missing", "recipes/default-photo"]) {
			assert.isTrue(Plugin.isCode(code), code);
			assert.isTrue(Schema.is(NamespacedCode)(code), code);
		}
		for (const code of [
			"broken-links",
			"recipes",
			"Recipes/x",
			"recipes/",
			"/x",
			"recipes/a/b",
			"recipes/default",
			"style/avoid",
			"security/leak",
			"profile/x",
			"migrate/x",
			"none/x",
			"stale/x",
			"markdown/x",
			3,
		]) {
			assert.isFalse(Plugin.isCode(code), String(code));
			assert.isFalse(Schema.is(NamespacedCode)(code), String(code));
		}
	});

	it("is the plugin's name and the code's", () => {
		assert.strictEqual(Plugin.qualify("recipes", "missing-photo"), "recipes/missing-photo");
	});

	it("is a code of a diagnostic, and no bare name is", () => {
		const isCode = Schema.is(DiagnosticCode);
		for (const code of ["recipes/missing-photo", "okfit/project-multiple"]) assert.isTrue(isCode(code), code);
		for (const code of ["not-a-code", "Recipes/x", "recipes/", "/x", "a/b/c", "publication-drift", "project-missing"]) {
			assert.isFalse(isCode(code), code);
		}
		const made = Diagnostic.make({
			file: "recipes/soup.md",
			code: "recipes/missing-photo",
			severity: "warning",
			message: "no photo",
		});
		assert.isFalse(Diagnostic.isConformance(made));
	});

	it("has the report source of a plugin, and core's codes their own", () => {
		for (const [code, source] of [
			["broken-links", "core.lint"],
			["frontmatter-unclosed", "core.conformance"],
			["okfit/publication-drift", "profile"],
			["recipes/missing-photo", "profile"],
			["markdown/line-length", "markdown"],
		] as const) {
			assert.strictEqual(codeSourceOf(code), source);
		}
	});
});

describe("Plugin.bundlePathProblem", () => {
	it("takes a place inside a bundle, and refuses every other path", () => {
		for (const ok of ["a.md", "notes/deep/a.md", "caf\u00e9.md", "with space.md"]) {
			assert.isUndefined(Plugin.bundlePathProblem(ok), ok);
		}
		const hidden = [0x1b, 0x202e, 0x200b, 0].map((code) => `a${String.fromCodePoint(code)}.md`);
		for (const bad of ["", "/etc/x", "../x", "a/../x", "a//b", "a/", "./a", "a\\b", "C:\\x", "a\nb.md", ...hidden]) {
			assert.isString(Plugin.bundlePathProblem(bad), JSON.stringify(bad));
		}
	});
});
