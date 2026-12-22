import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";

// A name or key in a config is read, matched and echoed by every front end, so a hidden character in one is refused at
// decode wherever one is spelt: the same guard the frontmatter keys of a scaffold have, at every sibling position.

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);
const at = (...codePoints: ReadonlyArray<number>): string => String.fromCodePoint(...codePoints);

const RLO = at(0x202e);
const TAG_A = at(0xe0041);
const NEWLINE = "\n";

/** One position a name or key is spelt in: its label and a config that holds `name` there. */
const positions: ReadonlyArray<readonly [string, (name: string) => unknown]> = [
	["concepts.required", (name) => ({ concepts: { required: ["owner", name] } })],
	["concepts.tags.required", (name) => ({ concepts: { tags: { required: ["keep", name] } } })],
	["a [lint] namespace name", (name) => ({ lint: { [name]: { some_code: "off" } } })],
	["a [lint.<ns>] key", (name) => ({ lint: { recipes: { [name]: "off" } } })],
	["a [lint.markdown] key", (name) => ({ lint: { markdown: { [name]: "off" } } })],
	["an override's [lint] namespace name", (name) => ({ overrides: { a: { lint: { [name]: { some_code: "off" } } } } })],
	["an override's [lint.<ns>] key", (name) => ({ overrides: { a: { lint: { recipes: { [name]: "off" } } } } })],
	["an override's files", (name) => ({ overrides: { a: { files: [name] } } })],
	["an override's excluded files", (name) => ({ overrides: { a: { files: ["x/**", `!${name}`] } } })],
	["a markdown rule's setting", (name) => ({ markdown: { rules: { "line-length": { [name]: 1 } } } })],
	["bundle.profile", (name) => ({ bundle: { profile: name } })],
	["bundle.profile.path", (name) => ({ bundle: { profile: { path: name } } })],
	["bundle.profile.package", (name) => ({ bundle: { profile: { package: name } } })],
];

// A type name, a tag name, a field key and an allowed value are not here: the MCP tests of #581 declare hostile ones on
// purpose (a mounted bundle's config may), and every front end cleans a name it shows. The review's Minor 3 listed them; see the report.

describe("a hidden character in a name or a key of the config", () => {
	for (const [label, config] of positions) {
		it.effect(`is refused in ${label}, and never echoed raw`, () =>
			Effect.gen(function* () {
				for (const hostile of [`x-a${RLO}b`, `x-a${TAG_A}b`, `x${NEWLINE}b`]) {
					const error = yield* Effect.flip(decodeConfig(config(hostile)));
					const text = String(error);
					assert.include(text, "may not hold", `${label}: ${text}`);
					// An error text has line breaks of its own, so only the hidden characters are looked for.
					for (const raw of [RLO, TAG_A]) {
						if (hostile.includes(raw)) assert.notInclude(text, raw, `${label}: raw character echoed`);
					}
				}
			}),
		);

		it.effect(`accepts a plain name in ${label}, as a control`, () =>
			Effect.gen(function* () {
				yield* decodeConfig(config("plain-name_1"));
			}),
		);
	}
});
