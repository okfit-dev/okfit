import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Shape } from "../src/Shape.js";

// A declared heading is quoted in messages and written into a document by the fix, so it is held to the rule a
// scaffold's literals are.

const decode = Schema.decodeUnknownEffect(Shape.Declaration);
const RLO = String.fromCodePoint(0x202e);
const positions: ReadonlyArray<readonly [string, (text: string) => unknown]> = [
	["heading", (text) => ({ sections: { a: { heading: text } } })],
	["aliases", (text) => ({ sections: { a: { heading: "A", aliases: ["B", text] } } })],
];

describe("a hidden character in a declared section heading", () => {
	for (const [label, table] of positions) {
		it.effect(`is refused in ${label}, and never echoed raw`, () =>
			Effect.gen(function* () {
				for (const hostile of [`Con${RLO}text`, "Con\ntext"]) {
					const text = String(yield* Effect.flip(decode(table(hostile))));
					assert.include(text, "may not hold", label);
					assert.notInclude(text, RLO, label);
				}
			}),
		);

		it.effect(`accepts plain, accented and joined text in ${label}, as a control`, () =>
			Effect.gen(function* () {
				for (const plain of ["Alternatives rejected", "Décision", "a\u200cb"]) yield* decode(table(plain));
			}),
		);
	}
});
