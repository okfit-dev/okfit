import type { BuiltinProfile } from "@okfit/engine";
import { RLO } from "./unsafeText.js";

/** An escape sequence, a right-to-left override and a line break: what a reader must not be handed raw. */
export const HOSTILE_PROSE = `${String.fromCodePoint(0x1b)}[31m${RLO} x\ny`;

/**
 * A built-in `hx` that writes a type `Note` (description, guidance, a described field with a described value), a type `Menu`
 * with a scaffold of its own, a type `Recipe` whose scaffold derives an option from a described field, a tag
 * `hx-tag`, a code `c` and a docs preset, each description (and the profile's own `description`, `version` and the
 * preset's name) holding {@link HOSTILE_PROSE}.
 */
export const hostileBuiltin: BuiltinProfile = {
	manifest: {
		profile: { name: "hx", contract: 1, description: HOSTILE_PROSE, version: HOSTILE_PROSE },
		types: {
			Note: {
				description: HOSTILE_PROSE,
				guidance: HOSTILE_PROSE,
				fields: { owner: { description: HOSTILE_PROSE, values: { gold: HOSTILE_PROSE } } },
			},
			// A scaffold the profile declares in full, and one derived from a required key's field.
			Menu: {
				scaffold: {
					options: {
						title: { description: HOSTILE_PROSE, required: true },
						kind: { description: HOSTILE_PROSE, values: { a: HOSTILE_PROSE } },
					},
					frontmatter: { title: "{title}", kind: "{kind}" },
				},
			},
			Recipe: {
				required: ["owner"],
				fields: { owner: { description: HOSTILE_PROSE, values: { gold: HOSTILE_PROSE } } },
			},
		},
		tags: { "hx-tag": { description: HOSTILE_PROSE } },
		codes: { c: { description: HOSTILE_PROSE, default: "error" as const } },
		docs_presets: [
			{
				name: HOSTILE_PROSE,
				description: HOSTILE_PROSE,
				additive: false,
				surfaces: [
					{ file: "surfaces/readme.md", frontmatter: { type: "Surface", title: "Readme" }, body: "# Readme\n" },
				],
			},
		],
	},
};
