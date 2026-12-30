import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument } from "@effected/markdown";
import { Option, Result, Schema } from "effect";
import { LoadedConcept } from "../src/Bundle.js";
import { Concept } from "../src/Concept.js";
import { ConceptId } from "../src/ConceptId.js";
import type { KnownPlugin } from "../src/FamilyConfig.js";
import { unknownFamilyKeys } from "../src/FamilyConfig.js";
import { unknownConfigKeys } from "../src/internal/checks/config.js";
import { requiredKeyMissingFindings, unknownTypeFindings } from "../src/internal/checks/typeRules.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { StyleBook } from "../src/StyleBook.js";
import { lengthRule, styledPlugin } from "./utils/styles.js";

const RECIPES: KnownPlugin = { name: "recipes", codes: ["missing-photo"], profiles: ["home"] };
const REFUSED: KnownPlugin = { name: "broken", codes: undefined, profiles: undefined };
const OKFIT: KnownPlugin = {
	name: "okfit",
	codes: ["publication-orphan"],
	profiles: ["software-project"],
};

const conceptOf = (type: string): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize("a")),
		path: "a.md",
		frontmatter: Concept.make({ type, extensions: {}, raw: { type } }),
		document: Result.getOrThrow(MarkdownDocument.parseResult("")),
		computationBody: Option.none(),
	});

const lintMessages = (lint: NonNullable<OkfitConfig["lint"]>, plugins: ReadonlyArray<KnownPlugin>) =>
	unknownFamilyKeys({ lint }, plugins).map(({ message }) => message);

describe("the lint namespaces of plugins", () => {
	it("a loaded plugin's table is known beside another's, and its keys are its codes", () => {
		const lint = { recipes: { missing_photo: "off" }, okfit: { publication_orphan: "off" } } as const;
		assert.deepStrictEqual(lintMessages(lint, [OKFIT, RECIPES]), []);
		assert.deepStrictEqual(lintMessages({ recipes: { missing_foto: "off" } }, [OKFIT, RECIPES]), [
			'Unknown config key "lint.recipes.missing_foto": the plugin "recipes" has no such code (its codes are "missing_photo")',
		]);
	});

	it("a declared plugin that did not load has its table and every key of it left alone, in an override too", () => {
		assert.deepStrictEqual(lintMessages({ broken: { anything: "off" } }, [REFUSED]), []);
		const overrides = { a: { files: ["x.md"], lint: { broken: { anything: "off" }, other: { b: "off" } } } } as const;
		assert.deepStrictEqual(
			unknownFamilyKeys({ overrides }, [REFUSED]).map(({ path }) => path.join(".")),
			["overrides.a.lint.other"],
		);
	});

	it("a namespace nobody has loaded is reported with the names there are", () => {
		assert.deepStrictEqual(lintMessages({ cooking: { a: "off" } }, [OKFIT, RECIPES]), [
			'Unknown config key "lint.cooking": no plugin of the bundle is named "cooking" (it has "okfit", "recipes")',
		]);
	});

	it("constructor is no plugin", () => {
		assert.deepStrictEqual(lintMessages(JSON.parse(`{"constructor":{"a":"off"}}`), [RECIPES]), [
			'Unknown config key "lint.constructor": no plugin of the bundle is named "constructor" (it has "recipes")',
		]);
	});
});

describe("the style of a plugin", () => {
	it("is written as a bare name or as <plugin>/<style>, and as nothing longer", () => {
		const decodes = (style: string) => Option.isSome(Schema.decodeUnknownOption(OkfitConfig)({ bundle: { style } }));
		for (const style of ["plain", "recipes/plain", "none"]) assert.isTrue(decodes(style), style);
		for (const style of ["/plain", "recipes/", "a/b/c", "Recipes/plain", "recipes/Plain"]) {
			assert.isFalse(decodes(style), style);
		}
	});

	it("reaches unknownConfigKeys", () => {
		const config: OkfitConfig = { ...OkfitConfig.DEFAULTS, bundle: { style: "recipes/own" } };
		assert.lengthOf(unknownConfigKeys(config, []), 1);
		assert.lengthOf(unknownConfigKeys(config, [{ ...REFUSED, name: "recipes" }]), 0);
		const book = StyleBook.of([styledPlugin("recipes", { length: lengthRule(20) })]);
		assert.lengthOf(unknownConfigKeys(config, [RECIPES], book), 0);
	});
});

describe("the type rules while a plugin did not load", () => {
	const types = { Recipe: { description: "A recipe.", required: ["servings"] } };

	it("say nothing of a type no source defines, and still hold a defined one and every concept to its keys", () => {
		const rules = { types, concepts: { required: ["title"] }, incomplete: true } as const;
		const stray = conceptOf("Sauce");
		assert.lengthOf(unknownTypeFindings(stray, rules), 0);
		assert.lengthOf(unknownTypeFindings(stray, { types, concepts: undefined }), 1);
		assert.lengthOf(requiredKeyMissingFindings(stray, rules), 1);
		assert.lengthOf(requiredKeyMissingFindings(conceptOf("Recipe"), rules), 2);
	});

	it("a type named constructor asks for nothing that an object prototype holds", () => {
		assert.lengthOf(requiredKeyMissingFindings(conceptOf("constructor"), { types, concepts: undefined }), 0);
	});
});
