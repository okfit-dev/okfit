import { Diagnostic } from "@okfit/core";
import { plainLine } from "../render/plainLine.js";

/**
 * The one finding a bundle in a declared checkout gets when its checkout's git config is refused, and a mounted code
 * repository's own bundle when it could not be read at all.
 *
 * @remarks
 * Always an `error`, whatever `bundle-config-invalid` is set to: a checkout okfit refused to read was not validated, and
 * a run must never pass over it. The refused key names and paths come from the checkout, so the message is one
 * plain line like every text from another repository. It carries no file (`""`), the bundle's root.
 *
 * @public
 */
export const refusedCheckoutFinding = (input: {
	readonly bundle: string;
	/** Why it was not validated: the error that refused the checkout or the read. */
	readonly refused: { readonly message: string };
}): Diagnostic =>
	Diagnostic.make({
		file: "",
		code: "bundle-config-invalid",
		severity: "error",
		message: plainLine(`${notValidated(input.bundle)}${input.refused.message}`),
	});

const notValidated = (bundle: string): string => `bundle "${bundle}" was not validated: `;

/**
 * Why the bundle called `bundle` was not validated, out of its findings: the reason {@link refusedCheckoutFinding} gave, or
 * `undefined` when none of them is one.
 *
 * @internal
 */
export const whyNotValidated = (bundle: string, findings: ReadonlyArray<Diagnostic>): string | undefined => {
	const lead = plainLine(`${notValidated(bundle)}x`).slice(0, -1);
	return findings.find(({ message }) => message.startsWith(lead))?.message.slice(lead.length);
};
