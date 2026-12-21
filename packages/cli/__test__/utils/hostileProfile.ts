import type { BuiltinProfile } from "@okfit/engine";

/** An escape sequence, a right-to-left override and a line break: what a reader must not be handed raw. */
export const HOSTILE_PROSE = `${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)} x\ny`;

/**
 * A built-in `hx` whose every piece of prose holds {@link HOSTILE_PROSE}: its version and description, a code's
 * description, a type with a field a required key derives an option from (`Recipe`), and a type that declares its own
 * scaffold options (`Menu`).
 */
export const hostileBuiltin: BuiltinProfile = {
	manifest: {
		profile: { name: "hx", contract: 1, version: `v ${HOSTILE_PROSE}`, description: `d ${HOSTILE_PROSE}` },
		types: {
			Recipe: {
				required: ["owner"],
				fields: { owner: { description: `field ${HOSTILE_PROSE}`, values: { gold: `gold ${HOSTILE_PROSE}` } } },
			},
			Menu: {
				scaffold: {
					options: {
						title: { description: `title ${HOSTILE_PROSE}`, required: true },
						kind: { description: `kind ${HOSTILE_PROSE}`, values: { a: `a ${HOSTILE_PROSE}` } },
					},
					frontmatter: { title: "{title}", kind: "{kind}" },
				},
			},
		},
		codes: { c: { description: `code ${HOSTILE_PROSE}`, default: "error" as const } },
	},
};
