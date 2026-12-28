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
import { Style } from "../src/Style.js";

const RECIPES: KnownPlugin = { name: "recipes", codes: ["missing-photo"], styles: ["plain"] };
const REFUSED: KnownPlugin = { name: "broken", codes: undefined, styles: undefined };
const PROFILE = { namespace: "software-project", codes: ["publication-orphan"] };

const conceptOf = (type: string): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize("a")),
		path: "a.md",
		frontmatter: Concept.make({ type, extensions: {}, raw: { type } }),
		document: Result.getOrThrow(MarkdownDocument.parseResult("")),
		computationBody: Option.none(),
	});

const lintMessages = (
	lint: NonNullable<OkfitConfig["lint"]>,
	plugins: ReadonlyArray<KnownPlugin>,
	profile?: typeof PROFILE,
) => unknownFamilyKeys({ lint }, profile, plugins).map(({ message }) => message);

describe("the lint namespaces of plugins", () => {
	it("a loaded plugin's table is known beside the profile's, and its keys are its codes", () => {
		const lint = { recipes: { missing_photo: "off" }, "software-project": { publication_orphan: "off" } } as const;
		assert.deepStrictEqual(lintMessages(lint, [RECIPES], PROFILE), []);
		assert.deepStrictEqual(lintMessages({ recipes: { missing_foto: "off" } }, [RECIPES], PROFILE), [
			'Unknown config key "lint.recipes.missing_foto": the plugin "recipes" has no such code (its codes are "missing_photo")',
		]);
	});

	it("a declared plugin that did not load has its table and every key of it left alone, in an override too", () => {
		assert.deepStrictEqual(lintMessages({ broken: { anything: "off" } }, [REFUSED]), []);
		const overrides = { a: { files: ["x.md"], lint: { broken: { anything: "off" }, other: { b: "off" } } } } as const;
		assert.deepStrictEqual(
			unknownFamilyKeys({ overrides }, undefined, [REFUSED]).map(({ path }) => path.join(".")),
			["overrides.a.lint.other"],
		);
	});

	it("a namespace nobody has loaded is reported with the names there are", () => {
		assert.deepStrictEqual(lintMessages({ cooking: { a: "off" } }, [RECIPES], PROFILE), [
			'Unknown config key "lint.cooking": no profile or plugin of the bundle is named "cooking" (they are "software-project", "recipes")',
		]);
	});

	it("a plugin whose profile is chosen is named once, and constructor is no plugin", () => {
		assert.deepStrictEqual(
			lintMessages(JSON.parse(`{"constructor":{"a":"off"}}`), [RECIPES], { ...PROFILE, namespace: "recipes" }),
			[
				'Unknown config key "lint.constructor": no profile or plugin of the bundle is named "constructor" (they are "recipes")',
			],
		);
	});
});

describe("the style of a plugin", () => {
	const configOf = (style: string, profile?: string): OkfitConfig => ({
		...OkfitConfig.DEFAULTS,
		bundle: { style, ...(profile === undefined ? {} : { profile }) },
		styles: { "recipes/plain": { rules: {} } },
	});
	const unknown = (config: OkfitConfig, plugins: ReadonlyArray<KnownPlugin>) =>
		Style.unknown(config, plugins).map(({ message }) => message);

	it("decodes as a bare name or as <plugin>/<style>, and as nothing longer", () => {
		const decodes = (style: string) => Option.isSome(Schema.decodeUnknownOption(OkfitConfig)({ bundle: { style } }));
		for (const style of ["plain", "recipes/plain", "none"]) assert.isTrue(decodes(style), style);
		for (const style of ["/plain", "recipes/", "a/b/c", "Recipes/plain", "recipes/Plain"]) {
			assert.isFalse(decodes(style), style);
		}
	});

	it("resolves under its qualified name", () => {
		assert.strictEqual(Style.resolve(configOf("recipes/plain"))?.name, "recipes/plain");
		assert.deepStrictEqual(unknown(configOf("recipes/plain"), [RECIPES]), []);
	});

	it("is unknown with the reason: the plugin has none of that name, or no plugin has that name", () => {
		assert.deepStrictEqual(unknown(configOf("recipes/fancy"), [RECIPES]), [
			'Unknown style "recipes/fancy" in bundle.style: the plugin "recipes" has no such style (its styles are "plain")',
		]);
		assert.deepStrictEqual(unknown(configOf("cooking/plain"), [RECIPES]), [
			'Unknown style "cooking/plain" in bundle.style: no plugin named "cooking" is declared in [plugins]',
		]);
	});

	it("is not reported when its plugin did not load, by its qualified name or by the bare name of the profile's", () => {
		assert.deepStrictEqual(unknown(configOf("broken/plain"), [REFUSED]), []);
		assert.deepStrictEqual(unknown(configOf("plain", "broken/home"), [REFUSED]), []);
		assert.lengthOf(unknown(configOf("plain", "software-project"), [REFUSED]), 1);
	});

	it("reaches unknownConfigKeys", () => {
		assert.lengthOf(unknownConfigKeys(configOf("broken/plain"), undefined, []), 1);
		assert.lengthOf(unknownConfigKeys(configOf("broken/plain"), undefined, [REFUSED]), 0);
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
