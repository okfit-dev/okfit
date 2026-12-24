import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { Effect, FileSystem } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	committing,
	edited,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
	validatedOf,
} from "../utils/engine.js";
import { fakeScanner, ruleOf } from "../utils/secrets.js";

// The registered `secrets` check through the engine, over a fake scanner: when a file is scanned, and what is reported.

type Tables = Partial<Pick<OkfitConfig, "overrides" | "lint">>;

const CONFIG = "/repo/.config/betterleaks.toml";
const A = moduleConcept("A", "caf\u00E9 \u{1F600} PLANT here");
const SEED = {
	[`${ROOT}/a.md`]: A,
	[`${ROOT}/b.md`]: moduleConcept("B", "OTHER"),
	[`${ROOT}/plain.md`]: "# Not a concept\n\nPLANT\n",
};

const regiven = (tables: Tables = {}) =>
	givenBundle(inputsAt(ROOT, { config: { ...sessionConfig(), ...tables }, projectRoot: "/repo" }));

const started = (tables: Tables = {}) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [regiven(tables)]);
		const after = (changes: ReadonlyArray<EngineChange> = [], tier: "edit" | "full" = "full") =>
			Effect.map(engine.dispatch(eventOf(changes, { validate: [ROOT], tier })), (outcome) => {
				const found = [...validatedOf(outcome.bundles.get(ROOT)).current.values()]
					.flat()
					.filter(({ code }) => code === "secret-detected");
				return {
					ran: outcome.checkRuns.filter(({ id }) => id === "secrets").map(({ file }) => file ?? ""),
					found,
					said: found.map(({ file, severity, message }) => `${file} ${severity} ${message}`).toSorted(),
				};
			});
		return { engine, after };
	});

const secret = (file: string, rule: string, severity = "error") =>
	`${file} ${severity} Secret detected by rule ${rule}`;

describe("the secrets check, through the engine", () => {
	it.effect("reports each secret of every Markdown file, at its place and without its value", () => {
		const fake = fakeScanner();
		return Effect.gen(function* () {
			const { after } = yield* started();
			const { found, said } = yield* after();
			assert.deepStrictEqual(said, [secret("a.md", "built-in"), secret("plain.md", "built-in")]);
			const range = found.find(({ file }) => file === "a.md")?.range;
			assert.isDefined(range);
			assert.strictEqual(A.slice(range.offset, range.offset + range.length), "PLANT");
			assert.notInclude(JSON.stringify(found), "PLANT");
			// the path the config's filters match is relative to the project, not to the bundle
			assert.include(fake.scanned, `${ROOT.slice("/repo/".length)}/a.md`);
		}).pipe(Effect.provide([enginePlatform(SEED), fake.layer]));
	});

	it.effect("scans an edited document alone, on a keystroke, and makes one scanner for it all", () => {
		const fake = fakeScanner();
		return Effect.gen(function* () {
			const { after } = yield* started();
			assert.lengthOf((yield* after([], "edit")).ran, 3);
			yield* after([opened(`${ROOT}/b.md`, SEED[`${ROOT}/b.md`] ?? "")], "edit");
			const typed = yield* after([edited(`${ROOT}/b.md`, moduleConcept("B", "PLANT"))], "edit");
			assert.deepStrictEqual(typed.ran, ["b.md"]);
			assert.include(typed.said, secret("b.md", "built-in"));
			assert.lengthOf(fake.made, 1);
		}).pipe(Effect.provide([enginePlatform(SEED), fake.layer]));
	});

	it.effect("scans everything again under a changed config, and keeps the last good one through a broken one", () => {
		const fake = fakeScanner();
		return Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const { after } = yield* started();
			assert.deepStrictEqual((yield* after()).said, [secret("a.md", "ours"), secret("plain.md", "ours")]);
			assert.deepStrictEqual((yield* after()).ran, []);

			yield* fs.writeFileString(CONFIG, ruleOf("theirs", "OTHER"));
			const moved = yield* after();
			assert.lengthOf(moved.ran, 3);
			assert.deepStrictEqual(moved.said, [secret("b.md", "theirs")]);
			assert.strictEqual(fake.open.count, 1);

			for (const broken of ["[[rules]\n", "", `# refused\n${ruleOf("x", "X")}`]) {
				yield* fs.writeFileString(CONFIG, broken);
				const kept = yield* after();
				assert.deepStrictEqual(kept.ran, [], broken);
				assert.deepStrictEqual(kept.said, [secret("b.md", "theirs")], broken);
			}
			assert.strictEqual(fake.open.count, 1);
		}).pipe(Effect.provide([enginePlatform({ ...SEED, [CONFIG]: ruleOf("ours", "PLANT") }), fake.layer]));
	});

	it.effect("reports at the level the config gives a file, and makes no scanner while every level is off", () => {
		const fake = fakeScanner();
		return Effect.gen(function* () {
			const { after } = yield* started({ lint: { secret_detected: "off" } });
			assert.deepStrictEqual((yield* after()).said, []);
			assert.lengthOf(fake.made, 0);
			const lowered = yield* after([
				regiven({ overrides: { plain: { files: ["**/plain.md"], lint: { secret_detected: "warn" } } } }),
			]);
			assert.deepStrictEqual(lowered.said, [secret("a.md", "built-in"), secret("plain.md", "built-in", "warning")]);
		}).pipe(Effect.provide([enginePlatform(SEED), fake.layer]));
	});

	it.effect("reports a file it could not finish, and does not repeat an id that is no plain name", () => {
		const fake = fakeScanner();
		return Effect.gen(function* () {
			const { after } = yield* started();
			const { said } = yield* after();
			assert.lengthOf(said, 2);
			assert.match(said[0] ?? "", /^a\.md error This file was not fully checked for secrets/);
			assert.strictEqual(said[1], secret("b.md", "custom rule"));
		}).pipe(
			Effect.provide([
				enginePlatform({
					[`${ROOT}/a.md`]: moduleConcept("A", "too-much"),
					[`${ROOT}/b.md`]: moduleConcept("B", "PLANT"),
					[CONFIG]: ruleOf("odd name: run this", "PLANT"),
				}),
				fake.layer,
			]),
		);
	});

	it.effect("cannot be silenced by a comment in the file", () => {
		const fake = fakeScanner();
		return Effect.gen(function* () {
			const { after } = yield* started();
			assert.deepStrictEqual((yield* after()).said, [secret("a.md", "built-in")]);
		}).pipe(
			Effect.provide([
				enginePlatform({ [`${ROOT}/a.md`]: moduleConcept("A", "<!-- okfit-disable-file -->\n\nPLANT") }),
				fake.layer,
			]),
		);
	});
});
