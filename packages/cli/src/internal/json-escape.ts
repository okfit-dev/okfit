import { Console, Effect } from "effect";

/** Format characters (bidi controls, zero-width, tag, BOM, soft hyphen) and the two line separators `JSON.stringify` writes raw. */
const INVISIBLE = /[\p{Cf}\u2028\u2029]/gu;

/**
 * Writes each invisible character of a JSON text as a `\uXXXX` escape (an astral one as its surrogate pair), so the text carries
 * no raw override that would re-order what a person reads while a JSON parser still decodes the same string, byte for byte.
 * JSON puts text only inside strings and its structure is ASCII, so no escape lands outside a string.
 *
 * @internal
 */
export const escapeInvisibles = (text: string): string =>
	text.replace(INVISIBLE, (character) =>
		Array.from(
			{ length: character.length },
			(_, unit) => `\\u${(character.charCodeAt(unit) as number).toString(16).padStart(4, "0")}`,
		).join(""),
	);

/**
 * Runs a program with its standard output (`Console.log`) escaped by {@link escapeInvisibles}. The kit's `CliFormat.printJson`
 * (which already neutralizes what a GitHub Actions runner would read as a command) has no hook for it, so the line is changed on
 * its way to the console. Used where a JSON string carries a path the user's own machine named, which a hostile repository can
 * pick.
 *
 * @internal
 */
export const escapingInvisibles = <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
	Console.consoleWith((console) =>
		Effect.provideService(
			program,
			Console.Console,
			Object.assign(Object.create(console) as Console.Console, {
				log: (...args: ReadonlyArray<unknown>) =>
					console.log(...args.map((arg) => (typeof arg === "string" ? escapeInvisibles(arg) : arg))),
			}),
		),
	);
