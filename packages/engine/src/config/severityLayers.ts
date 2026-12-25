import type { LintCode, LintConfig, LintLevel, MarkdownCode } from "@okfit/core";
import { OkfitConfig, Style, lintKeyFor, lintNamespaceTable } from "@okfit/core";
import { Context, Effect } from "effect";

/**
 * A set of default levels that a selection in the config turns on, such as a posture or a style. It stands above the profile's
 * `[lint]` and below the project's, so a project can still answer it code by code.
 *
 * @internal
 */
export interface SeverityLayer {
	/** What a defect names the layer by. */
	readonly id: string;
	/** The only codes it may set. No two layers list one code, so their order never matters. */
	readonly codes: ReadonlyArray<LintCode | MarkdownCode>;
	/**
	 * The levels it gives under `config`, the config merged without any layer: the selection may come from the profile or
	 * from the file, and no layer sees another's levels. Pure; `{}` when nothing selects it. It names each code of a family
	 * by its own key, since the family's `default` would reach codes it does not list.
	 */
	readonly levels: (config: OkfitConfig) => LintConfig;
}

/**
 * The levels of the writing style a config selects. The style is the config's own, from its profile or its file, so a bundle
 * mounted from elsewhere is never judged by the consumer's.
 */
const styleLayer: SeverityLayer = {
	id: "style",
	codes: ["style-avoid", "style-sentence-length"],
	levels: (config) => Style.levels(Style.resolve(config)),
};

const LAYERS: ReadonlyArray<SeverityLayer> = [styleLayer];

/**
 * The layers in force: okfit's own, which is the writing style's alone. A `Context.Reference` so that a test can put its own in
 * place. It is no setting: no front end names it, and nothing a user, a profile or a config writes reaches it.
 *
 * @internal
 */
export const SeverityLayers = Context.Reference<ReadonlyArray<SeverityLayer>>("okfit/SeverityLayers", {
	defaultValue: () => LAYERS,
});

/** Where `[lint]` sets `code`: `broken_links`, or `markdown.line_length` for a code of a family. */
const placeOf = (code: LintCode | MarkdownCode): string => code.split("/").map(lintKeyFor).join(".");

/** The places `lint` sets, spelt as {@link placeOf} spells them. */
const placesIn = (lint: LintConfig): ReadonlyArray<string> =>
	Object.entries(lint).flatMap(([name, value]) =>
		typeof value === "object" ? Object.keys(value).map((key) => `${name}.${key}`) : [name],
	);

/**
 * The `[lint]` table `layers` add between the profile and `file`, given `plain`, the config merged without them. A family's
 * table is left out where `file` sets that family's `default`: the project spoke of all its codes, and a merge alone would let
 * the layer's key for one of them win over it. Throws, as a defect, when a layer breaks the rules of {@link SeverityLayer}.
 */
const lintOf = (layers: ReadonlyArray<SeverityLayer>, plain: OkfitConfig, file: OkfitConfig): LintConfig => {
	const owners = new Map<string, SeverityLayer>();
	for (const layer of layers) {
		for (const code of layer.codes) {
			const place = placeOf(code);
			const owner = owners.get(place);
			if (owner !== undefined && owner !== layer) {
				throw new Error(`the severity layers "${owner.id}" and "${layer.id}" both list the code ${code}`);
			}
			owners.set(place, layer);
		}
	}
	const lint: Record<string, LintLevel | Readonly<Record<string, LintLevel>>> = {};
	for (const layer of layers) {
		const levels = layer.levels(plain);
		const foreign = placesIn(levels).find((place) => owners.get(place) !== layer);
		if (foreign !== undefined) {
			throw new Error(`the severity layer "${layer.id}" sets [lint] ${foreign}, which is no code it lists`);
		}
		for (const [name, value] of Object.entries(levels)) {
			if (value === undefined) continue;
			if (typeof value === "string") lint[name] = value;
			else if (lintNamespaceTable(file.lint, name)?.default === undefined) {
				lint[name] = { ...lintNamespaceTable(lint as LintConfig, name), ...value };
			}
		}
	}
	return lint as LintConfig;
};

/**
 * The one merge of a config: `DEFAULTS < profile < layers < file`, each part optional. `profile` is the config the profile's
 * manifest defines, and `file` the project's file with its local overlay over it. Pure. With no layer, or none that is
 * selected, it is `DEFAULTS < profile < file` and nothing else.
 *
 * @internal
 */
export const mergeConfig = (input: {
	readonly profile?: OkfitConfig | undefined;
	readonly file?: OkfitConfig | undefined;
	readonly layers?: ReadonlyArray<SeverityLayer>;
}): OkfitConfig => {
	const { profile, file = { extensions: {} }, layers = [] } = input;
	const base = profile === undefined ? OkfitConfig.DEFAULTS : OkfitConfig.merge(OkfitConfig.DEFAULTS, profile);
	const plain = OkfitConfig.merge(base, file);
	const lint = lintOf(layers, plain, file);
	return Object.keys(lint).length === 0
		? plain
		: OkfitConfig.merge(OkfitConfig.merge(base, { lint, extensions: {} }), file);
};

/**
 * The config a run judges by: `file` over the config `profile` defines (`undefined` for no profile), over okfit's defaults, with
 * the levels okfit itself puts between the profile and the file. Every front end that merges a profile and a file does it
 * here, so what it reports agrees with what `resolveProjectConfig` gives.
 *
 * @public
 */
export const mergeResolvedConfig = (profile: OkfitConfig | undefined, file: OkfitConfig): Effect.Effect<OkfitConfig> =>
	Effect.map(SeverityLayers, (layers) => mergeConfig({ profile, file, layers }));
