import type { BuiltinProfile } from "@okfit/engine";
import { RLO } from "./unsafeText.js";

/** An escape sequence, a right-to-left override and a line break: what a reader must not be handed raw. */
export const HOSTILE_PROSE = `${String.fromCodePoint(0x1b)}[31m${RLO} x\ny`;

/**
 * A built-in `hx` that writes a type `Note` (description, guidance, a described field with a described value), a tag
 * `hx-tag` and a code `c`, each description holding {@link HOSTILE_PROSE}.
 */
export const hostileBuiltin: BuiltinProfile = {
	manifest: {
		profile: { name: "hx", contract: 1 },
		types: {
			Note: {
				description: HOSTILE_PROSE,
				guidance: HOSTILE_PROSE,
				fields: { owner: { description: HOSTILE_PROSE, values: { gold: HOSTILE_PROSE } } },
			},
		},
		tags: { "hx-tag": { description: HOSTILE_PROSE } },
		codes: { c: { description: HOSTILE_PROSE, default: "error" as const } },
	},
};
