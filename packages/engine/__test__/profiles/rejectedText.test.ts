import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { loadProfile } from "../../src/profiles/load.js";
import { fixtureBuiltin, probe } from "../utils/profiles.js";

// A refusal's problem lines are shown by every front end that names a profile it could not load, and a profile is
// third-party code: a key it chose reaches a problem line, so every line of every branch is one plain line.

const ESC = String.fromCodePoint(0x1b);
const RLO = String.fromCodePoint(0x202e);
const NEWLINE = "\n";
const HOSTILE = (head: string) => `${head}${ESC}[31m${RLO}${NEWLINE}forged`;

const fixture = fixtureBuiltin("fixture").manifest;
const base = { profile: { name: "hx", contract: 1 } };

/** Control, bidi and line-break characters, built from code points. */
const UNSAFE = new RegExp(
	`[${String.fromCodePoint(0)}-${String.fromCodePoint(0x1f)}${String.fromCodePoint(0x7f)}-${String.fromCodePoint(0x9f)}${RLO}${String.fromCodePoint(0x2066)}-${String.fromCodePoint(0x2069)}]`,
	"u",
);

const rejection = (source: Parameters<typeof loadProfile>[0]) => Effect.flip(loadProfile(source));

describe("the problems of a refused profile", { timeout: 60_000 }, () => {
	const rows: ReadonlyArray<readonly [string, unknown]> = [
		["an unknown top-level key", { ...base, [HOSTILE("k")]: 1 }],
		["an unknown key under [profile]", { profile: { name: "hx", contract: 1, [HOSTILE("z")]: 1 } }],
		["a [codes] key", { ...base, codes: { [HOSTILE("a")]: { description: "d", default: "error" } } }],
		["a [lint] namespace key", { ...base, lint: { [HOSTILE("n")]: { x: "off" } } }],
		[
			"a docs preset's frontmatter key",
			{
				...base,
				docs_presets: [
					{
						name: "n",
						description: "d",
						additive: false,
						surfaces: [{ file: "a.md", frontmatter: { [HOSTILE("k")]: "v" }, body: "b" }],
					},
				],
			},
		],
		["a [checks] key", { ...base, checks: { [HOSTILE("c")]: { codes: ["x"], scope: "document", kind: "memoized" } } }],
	];

	for (const [label, manifest] of rows) {
		it.effect(`${label} reaches the problems as plain lines`, () =>
			Effect.gen(function* () {
				const rejected = yield* rejection({ origin: "builtin", manifest });
				assert.strictEqual(rejected.reason, "manifest-invalid");
				assert.isAbove(rejected.problems.length, 0);
				for (const line of rejected.problems) assert.isFalse(UNSAFE.test(line), JSON.stringify(line));
				assert.isFalse(UNSAFE.test(rejected.message), JSON.stringify(rejected.message));
				assert.isTrue(
					rejected.problems.some((line) => line.includes("forged")),
					"the visible text of the key is kept",
				);
			}),
		);
	}

	it.effect("the other branches clean their lines the same way", () =>
		Effect.gen(function* () {
			const thrown = yield* rejection({
				origin: "builtin",
				manifest: fixture,
				register: () => {
					throw new Error(HOSTILE("boom"));
				},
			});
			const mismatch = yield* rejection({
				origin: "builtin",
				manifest: probe().manifest,
				register: () =>
					({
						checks: [
							{
								id: HOSTILE("probe/x"),
								codes: ["probe/x"],
								scope: "document",
								kind: "memoized",
								status: "implemented",
							},
						],
					}) as never,
			});
			for (const rejected of [thrown, mismatch]) {
				for (const line of rejected.problems) assert.isFalse(UNSAFE.test(line), JSON.stringify(line));
			}
		}),
	);
});
