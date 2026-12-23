import type { LoadedConcept } from "@okfit/core";
import { Bundle } from "@okfit/core";
import type { SecretsBundle, SecretsReader } from "@okfit/engine";
import { SECRET_MASK, makeSecretsReader, maskSecrets, secretsReason } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Context, Effect, Layer, Option } from "effect";

/** What was done about the secrets in a text the server returns. */
export interface MaskedSecrets {
	readonly checked: boolean;
	readonly masked: number;
	readonly reason: string | null;
}

/** The server's scanners, kept between calls. With none provided a call makes its own and closes them. */
const SecretScanners = Context.Reference<SecretsReader | undefined>("@okfit/mcp/SecretScanners", {
	defaultValue: () => undefined,
});

/** @internal */
export const secretScannersLayer: Layer.Layer<never, never, FileSystem.FileSystem | Path.Path> = Layer.effect(
	SecretScanners,
	makeSecretsReader,
);

/** The frontmatter's strings that `text` does not hold as they are, each with its key, one after another. */
const decodedOnly = (concept: LoadedConcept | undefined, text: string): string => {
	const lines: Array<string> = [];
	const visit = (value: unknown, key: string): void => {
		if (typeof value === "string") {
			if (!text.includes(value)) lines.push(`${key}: ${value}`);
		} else if (Array.isArray(value)) for (const one of value) visit(one, key);
		else if (typeof value === "object" && value !== null)
			for (const [name, one] of Object.entries(value)) {
				if (!text.includes(name)) lines.push(name);
				visit(one, name);
			}
	};
	visit(concept?.frontmatter.raw, "");
	return lines.join("\n");
};

const UNFINISHED = "the scan did not finish: the text may be too large, or hold too many secrets";

/**
 * `text`, the bundle-relative `file` of `bundle`, with every secret the bundle's rules find masked. They are the rules of
 * the `secrets` check, so a mounted bundle's own config or allow markers unmask nothing.
 *
 * @internal
 */
export const maskText = (
	bundle: SecretsBundle,
	file: string,
	text: string,
	isConcept: boolean,
): Effect.Effect<
	{ readonly text: string; readonly secrets: MaskedSecrets },
	never,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const reader = (yield* SecretScanners) ?? (yield* makeSecretsReader);
		return yield* reader.use(bundle, ({ status, levelOf, scan }) =>
			Effect.gen(function* () {
				const unchecked = (reason: string) => ({ text, secrets: { checked: false, masked: 0, reason } });
				if (Option.isNone(status) || levelOf(file, isConcept) === "off") return unchecked("secret-detected is off");
				const state = status.value;
				const first = yield* scan(file, text);
				const masked = maskSecrets(text, first.found);
				// A value the file spells with escapes, or folds over lines, is another text once it is decoded.
				const decoded = isConcept ? decodedOnly(Bundle.parseFile(file, masked ?? "").concept, masked ?? "") : "";
				const hidden = decoded === "" ? [] : (yield* scan(file, decoded)).found;
				// What is left is scanned again: a mask that missed part of a secret must not pass for one that worked.
				const isWhole =
					hidden.length === 0 &&
					(first.found.length === 0 || (masked !== undefined && (yield* scan(file, masked)).found.length === 0));
				return {
					text: masked === undefined || !isWhole ? SECRET_MASK : masked,
					secrets: {
						checked: state._tag !== "NotChecked" && first._tag === "Scanned",
						masked: first.found.length + hidden.length,
						reason: state._tag === "Checked" ? (first._tag === "Scanned" ? null : UNFINISHED) : secretsReason(state),
					},
				};
			}),
		);
	}).pipe(Effect.scoped);

/**
 * `text` with an `x` for each character of every secret the bundle's rules find, line breaks kept, so each place in it is the
 * same place in `text`; `undefined` when a secret names no place, and so none of the text can be quoted.
 *
 * @internal
 */
export const redactText = (
	bundle: SecretsBundle,
	file: string,
	text: string,
	isConcept: boolean,
): Effect.Effect<
	{ readonly text: string | undefined; readonly secrets: MaskedSecrets },
	never,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const reader = (yield* SecretScanners) ?? (yield* makeSecretsReader);
		return yield* reader.use(bundle, ({ status, levelOf, scan }) =>
			Effect.gen(function* () {
				if (Option.isNone(status) || levelOf(file, isConcept) === "off")
					return { text, secrets: { checked: false, masked: 0, reason: "secret-detected is off" } };
				const { _tag, found } = yield* scan(file, text);
				let redacted: string | undefined = text;
				for (const { range } of found) {
					if (range === undefined || redacted === undefined) {
						redacted = undefined;
						break;
					}
					const end = range.offset + range.length;
					redacted = `${redacted.slice(0, range.offset)}${redacted.slice(range.offset, end).replace(/[^\r\n]/g, "x")}${redacted.slice(end)}`;
				}
				const state = status.value;
				return {
					text: redacted,
					secrets: {
						checked: state._tag !== "NotChecked" && _tag === "Scanned",
						masked: found.length,
						reason: state._tag === "Checked" ? (_tag === "Scanned" ? null : UNFINISHED) : secretsReason(state),
					},
				};
			}),
		);
	}).pipe(Effect.scoped);

/** What a resource read says beside the text, or nothing when it was checked and holds no secret. @internal */
export const secretsNoteOf = ({ checked, masked, reason }: MaskedSecrets): string | undefined => {
	const lines = [
		...(masked === 0
			? []
			: [`okfit masked ${masked} secret(s) in this text. "${SECRET_MASK}" is not in the file: never write it back.`]),
		...(checked ? [] : [`okfit did not check this text for secrets (${reason}); it may hold one.`]),
	];
	return lines.length === 0 ? undefined : lines.join("\n");
};
