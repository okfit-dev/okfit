import { assert, describe, it } from "@effect/vitest";
import { renderHover } from "../../src/features/hover.js";

// A hover over a type or a field of the project's own bundle shows what the project wrote as it wrote it; a string a
// profile wrote is another author's text, rendered as one escaped plain line.

const ESC = String.fromCodePoint(0x1b);
const RLO = String.fromCodePoint(0x202e);
const HOSTILE = `${ESC}[31m${RLO} x\ny`;

/** The key `isProfileProse` reads: the path of a string in the config. */
const prose = (...paths: ReadonlyArray<ReadonlyArray<string>>): ReadonlySet<string> =>
	new Set(paths.map((path) => JSON.stringify(path)));

describe("a hover over a profile's prose in the project's own bundle", () => {
	const declaration = { description: HOSTILE, guidance: HOSTILE };

	it("renders a type's description and guidance of a profile as one plain line", () => {
		const text = renderHover({
			type: {
				name: "Note",
				declaration,
				profileProse: prose(["types", "Note", "description"], ["types", "Note", "guidance"]),
			},
		});
		assert.isString(text);
		for (const raw of [ESC, RLO, "\n\ny"]) assert.notInclude(String(text), raw);
		assert.include(String(text), "x y");
	});

	it("renders each string by its own origin: the project's description raw, the profile's guidance cleaned", () => {
		const text = String(
			renderHover({
				type: { name: "Note", declaration, profileProse: prose(["types", "Note", "guidance"]) },
			}),
		);
		// The description is the project's, as written
		assert.include(text, `${ESC}[31m${RLO} x\ny`);
		// The guidance is the profile's: only one escape-free copy remains
		assert.strictEqual(text.split(ESC).length - 1, 1);
	});

	it("renders a field's description of a profile cleaned, and the project's own raw", () => {
		const field = { key: "owner", description: HOSTILE, type: "Note" };
		const profiles = String(
			renderHover({ field: { ...field, profileProse: prose(["types", "Note", "fields", "owner", "description"]) } }),
		);
		assert.notInclude(profiles, ESC);
		assert.include(
			String(renderHover({ field: { ...field, profileProse: prose() } })),
			ESC,
			"control: the project's own stays as it is",
		);
	});
});
