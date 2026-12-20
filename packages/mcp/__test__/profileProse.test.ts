import { writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { ProfileResolver } from "@okfit/engine";
import { Effect, Layer } from "effect";
import { handleDescribeVocabulary } from "../src/tools/describeVocabulary.js";
import { copyFixtureProject } from "./utils/fixtureProject.js";
import { PlatformLayer } from "./utils/harness.js";
import { HOSTILE_PROSE, hostileBuiltin } from "./utils/hostileProfile.js";
import { UNSAFE, stringsOf } from "./utils/unsafeText.js";

// A profile is another author's data: what it says in a description or in guidance is untrusted text, even in the
// project's own bundle. What the project writes itself stays as it is written.

const Services = Layer.mergeAll(PlatformLayer, Git.layer.pipe(Layer.provide(PlatformLayer)));
const Hostile = ProfileResolver.layer({ builtins: [hostileBuiltin] });

/** The vocabulary of the fixture project under `profile = "hx"`, with `extra` appended to its config. */
const vocabulary = (extra: string) =>
	Effect.gen(function* () {
		const root = yield* copyFixtureProject("project");
		writeFileSync(`${root}/.config/okfit.toml`, `[bundle]\npath = "bundle"\nprofile = "hx"\n\n${extra}`);
		return yield* handleDescribeVocabulary(root, {}).pipe(Effect.provide(Hostile), Effect.provide(Services));
	}).pipe(Effect.scoped);

interface Found {
	readonly types: ReadonlyArray<{
		readonly name: string;
		readonly description: string | null;
		readonly guidance: string | null;
		readonly fields: ReadonlyArray<{
			readonly name: string;
			readonly description: string;
			readonly values: ReadonlyArray<{ readonly name: string; readonly description: string }> | null;
		}>;
	}>;
	readonly tags: ReadonlyArray<{ readonly name: string; readonly description: string | null }>;
	readonly docs_presets: ReadonlyArray<{ readonly name: string; readonly description: string }>;
}

describe("describe_vocabulary over the project's own bundle", () => {
	it.effect("hands a profile's descriptions and guidance cleaned", () =>
		Effect.gen(function* () {
			const found = (yield* vocabulary("")) as unknown as Found;
			const note = found.types.find((type) => type.name === "Note");
			const owner = note?.fields.find((field) => field.name === "owner");
			const texts = [
				note?.description,
				note?.guidance,
				owner?.description,
				owner?.values?.[0]?.description,
				found.tags.find((tag) => tag.name === "hx-tag")?.description,
			];
			for (const text of texts) {
				assert.isString(text);
				assert.notMatch(String(text), UNSAFE);
				assert.include(String(text), "[31m x y");
			}
		}),
	);

	it.effect("hands a docs preset's name and description cleaned, and no string of the answer carries a control", () =>
		Effect.gen(function* () {
			const result = yield* vocabulary("");
			const found = result as unknown as Found;
			assert.lengthOf(found.docs_presets, 1);
			for (const text of [found.docs_presets[0]?.name, found.docs_presets[0]?.description]) {
				assert.isString(text);
				assert.notMatch(String(text), UNSAFE);
				assert.include(String(text), "[31m x y");
			}
			// The profile's own `description`, `version` and its code's description have no field in the answer; were one
			// added, it would carry the hostile text here.
			// A preset body is Markdown to write (its own guards run at decode), so its lines are the one exception.
			for (const text of stringsOf(result, ["body"])) assert.notMatch(text, UNSAFE);
		}),
	);

	it.effect("leaves what the project wrote itself as it wrote it, and cleans what it did not override", () =>
		Effect.gen(function* () {
			const raw = String.fromCodePoint(0x1b);
			const found = (yield* vocabulary(
				`[types.Note]\ndescription = "mine \\u001b[1m x\\ny"\n\n[tags.own-tag]\ndescription = "own \\u001b[1m"\n`,
			)) as unknown as Found;
			const note = found.types.find((type) => type.name === "Note");
			// The project's own description: raw, as it is today
			assert.strictEqual(note?.description, `mine ${raw}[1m x\ny`);
			assert.strictEqual(found.tags.find((tag) => tag.name === "own-tag")?.description, `own ${raw}[1m`);
			// The guidance the project did not override is still the profile's
			assert.notMatch(String(note?.guidance), UNSAFE);
			assert.notEqual(note?.guidance, HOSTILE_PROSE);
		}),
	);
});
