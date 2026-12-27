import { writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { ContextShape } from "@okfit/engine";
import { ProcessOwner, ProfileResolver } from "@okfit/engine";
import { Effect, Layer } from "effect";
import { handleDescribeVocabulary } from "../src/tools/describeVocabulary.js";
import { copyFixtureProject, copyMountedSetProject } from "./utils/fixtureProject.js";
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

interface ScaffoldOptions {
	readonly name: string;
	readonly description: string;
	readonly values: ReadonlyArray<{ readonly name: string; readonly description: string }> | null;
}

interface Found {
	readonly profile_source: {
		readonly name: string;
		readonly version: string | null;
		readonly description: string | null;
		readonly code_state: string;
		readonly code_owner_note: string | null;
	} | null;
	readonly codes: ReadonlyArray<{ readonly code: string; readonly owner: string; readonly description: string }>;
	readonly types: ReadonlyArray<{
		readonly name: string;
		readonly origin: string;
		readonly scaffold_error: string | null;
		readonly pending: ReadonlyArray<string>;
		readonly shape: ContextShape | null;
		readonly scaffold: { readonly file: string; readonly options: ReadonlyArray<ScaffoldOptions> } | null;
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
			// The profile's `description`, `version`, a code's description and a scaffold's text are in the answer too
			// (`profile_source`, `codes`, `types[].scaffold`); no string of it carries a control either.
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

describe("describe_vocabulary's profile fields", () => {
	it.effect("hands the profile's source, version, description and each code's description cleaned", () =>
		Effect.gen(function* () {
			const found = (yield* vocabulary("")) as unknown as Found;
			// control: the profile loaded, and the fields are there
			assert.strictEqual(found.profile_source?.name, "hx");
			assert.strictEqual(found.profile_source?.code_state, "none");
			const own = found.codes.filter((code) => code.owner === "hx");
			assert.deepStrictEqual(
				own.map((code) => code.code),
				["hx/c"],
			);
			// control: core's codes are listed beside it
			assert.isTrue(found.codes.some((code) => code.owner === "core" && code.code === "broken-links"));
			const texts = [found.profile_source?.version, found.profile_source?.description, own[0]?.description];
			for (const text of texts) {
				assert.isString(text);
				assert.notMatch(String(text), UNSAFE);
				assert.include(String(text), "[31m x y");
			}
		}),
	);

	it.effect(
		"hands a scaffold's options cleaned: one the profile declares, and one derived from a field it described",
		() =>
			Effect.gen(function* () {
				const found = (yield* vocabulary("")) as unknown as Found;
				const options = (type: string) => found.types.find((entry) => entry.name === type)?.scaffold?.options ?? [];
				const texts = [
					options("Menu").find((option) => option.name === "title")?.description,
					options("Menu").find((option) => option.name === "kind")?.description,
					options("Menu").find((option) => option.name === "kind")?.values?.[0]?.description,
					options("Recipe").find((option) => option.name === "owner")?.description,
					options("Recipe").find((option) => option.name === "owner")?.values?.[0]?.description,
				];
				assert.lengthOf(texts, 5);
				for (const text of texts) {
					assert.isString(text);
					assert.notMatch(String(text), UNSAFE);
					assert.include(String(text), "[31m x y");
				}
				assert.strictEqual(found.types.find((entry) => entry.name === "Menu")?.origin, "profile");
			}),
	);

	it.effect("leaves what the project wrote of a scaffold as it wrote it", () =>
		Effect.gen(function* () {
			const raw = String.fromCodePoint(0x1b);
			const found = (yield* vocabulary(
				`[types.Menu.scaffold.options.title]\ndescription = "mine \\u001b[1m"\nrequired = true\n`,
			)) as unknown as Found;
			const menu = found.types.find((entry) => entry.name === "Menu");
			assert.strictEqual(menu?.origin, "both");
			assert.strictEqual(
				menu?.scaffold?.options.find((option) => option.name === "title")?.description,
				`mine ${raw}[1m`,
			);
			assert.notMatch(String(menu?.scaffold?.options.find((option) => option.name === "kind")?.description), UNSAFE);
		}),
	);
});

describe("describe_vocabulary over a mounted bundle's scaffold", () => {
	it.effect("hands every scaffold description of another repository's config as one plain line", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			writeFileSync(
				`${root}/mounts/notes/api/okfit.toml`,
				`[bundle]\nprofile = "none"\n\n[types.Note]\ndescription = "A note."\n\n[types.Note.scaffold.options.title]\ndescription = "t \\u001b[31m\\u202e x\\ny"\nrequired = true\n\n[types.Note.scaffold.options.description]\ndescription = "d"\nrequired = true\n`,
			);
			const found = (yield* handleDescribeVocabulary(root, { bundle: "api" }).pipe(
				Effect.provide(Hostile),
				Effect.provide(Services),
			)) as unknown as Found;
			const title = found.types
				.find((entry) => entry.name === "Note")
				?.scaffold?.options.find((option) => option.name === "title");
			// control: the option is there and its text survived as text
			assert.include(String(title?.description), "[31m x y");
			assert.notMatch(String(title?.description), UNSAFE);
		}).pipe(Effect.scoped),
	);

	it.effect("hands a scaffold failure that quotes a hostile type name of another repository as one plain line", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			writeFileSync(
				`${root}/mounts/notes/api/okfit.toml`,
				`[bundle]\nprofile = "none"\n\n[types."Bad\\u001b[31m\\u202ex\\ny"]\ndescription = "A bad one."\n\n[types."Bad\\u001b[31m\\u202ex\\ny".scaffold.options.title]\ndescription = "t"\nrequired = true\n`,
			);
			const found = (yield* handleDescribeVocabulary(root, { bundle: "api" }).pipe(
				Effect.provide(Hostile),
				Effect.provide(Services),
			)) as unknown as Found;
			const failed = found.types.find((entry) => entry.scaffold_error !== null);
			// control: the failure is there and its text survived as text
			assert.include(String(failed?.scaffold_error), "Bad");
			assert.notMatch(String(failed?.scaffold_error), UNSAFE);
		}).pipe(Effect.scoped),
	);
});

describe("describe_vocabulary's facts `okfit new` and a hold would tell", () => {
	it.effect(
		"lists the keys a new concept of a mounted bundle's type is left without, and an empty list for a type with none",
		() =>
			Effect.gen(function* () {
				const root = yield* copyMountedSetProject();
				writeFileSync(
					`${root}/mounts/notes/api/okfit.toml`,
					`[bundle]\nprofile = "none"\n\n[types.Note]\ndescription = "A note."\nrequired = ["sources", "tags"]\n\n[types.Topic]\ndescription = "A topic."\n`,
				);
				const found = (yield* handleDescribeVocabulary(root, { bundle: "api" }).pipe(
					Effect.provide(Hostile),
					Effect.provide(Services),
				)) as unknown as Found;
				const pending = (type: string) => found.types.find((entry) => entry.name === type)?.pending;
				assert.deepStrictEqual(pending("Note"), ["sources", "tags"]);
				assert.deepStrictEqual(pending("Topic"), []);
			}).pipe(Effect.scoped),
	);

	it.effect("says when the working directory's owner stood in for the user, and null when the user is known", () =>
		Effect.gen(function* () {
			const noteUnder = (owner: { readonly uid: number | undefined; readonly workingDirectory?: true }) =>
				vocabulary("").pipe(
					Effect.provideService(ProcessOwner, owner),
					Effect.map((found) => (found as unknown as Found).profile_source?.code_owner_note),
				);
			assert.include(yield* noteUnder({ uid: undefined, workingDirectory: true }), "owner of the working directory");
			assert.isNull(yield* noteUnder({ uid: process.getuid?.() ?? 0 }));
		}),
	);
});

describe("describe_vocabulary's shapes", () => {
	// A config that holds a control in a heading or an alias is refused, so a hostile one that gets here is a long one.
	const LONG = "Long ".repeat(200).trim();
	const SHAPE = `[types.Note]\ndescription = "A note."\n\n[types.Note.shape]\nlead = "required"\norder = ["why", "gone"]\n\n[types.Note.shape.sections.why]\nheading = "${LONG}"\naliases = ["${LONG} alias"]\nmin_links = 1\n`;

	it.effect("hands the project's own shape as `okfit context` lists it, its words as written", () =>
		Effect.gen(function* () {
			const found = (yield* vocabulary(SHAPE)) as unknown as Found;
			assert.deepStrictEqual(found.types.find((entry) => entry.name === "Note")?.shape, {
				lead: "required",
				extra_sections: "allow",
				order: ["why"],
				sections: [
					{
						id: "why",
						heading: LONG,
						aliases: [`${LONG} alias`],
						required: true,
						allow_empty: false,
						contains: [],
						min_links: 1,
						min_words: null,
						role: null,
					},
				],
				notes: ['order names "gone", which is no declared section'],
			});
			assert.isNull(found.types.find((entry) => entry.name === "Menu")?.shape);
		}),
	);

	it.effect("hands a mounted bundle's headings and aliases as one plain line of at most 500 characters", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			writeFileSync(`${root}/mounts/notes/api/okfit.toml`, `[bundle]\nprofile = "none"\n\n${SHAPE}`);
			const found = (yield* handleDescribeVocabulary(root, { bundle: "api" }).pipe(
				Effect.provide(Hostile),
				Effect.provide(Services),
			)) as unknown as Found;
			const section = found.types.find((entry) => entry.name === "Note")?.shape?.sections[0];
			for (const text of [section?.heading, section?.aliases[0]]) {
				assert.strictEqual(text?.length, 500);
				assert.match(String(text), /^Long Long .*…$/u);
			}
		}).pipe(Effect.scoped),
	);
});

describe("describe_vocabulary's markdown rules", () => {
	it.effect("gives a rule's settings and globs with every hidden character made visible", () =>
		Effect.gen(function* () {
			const found = (yield* vocabulary(
				'[lint.markdown]\nproper_names = "warn"\n\n[markdown.rules.proper-names]\nnames = ["ok\\u202efit", { deep = "a\\u001b[31mb" }]\nlimit = 3\n',
			)) as unknown as {
				readonly markdown_rules: ReadonlyArray<{ readonly code: string; readonly settings?: object }>;
			};
			const rule = found.markdown_rules.find(({ code }) => code === "markdown/proper-names");
			assert.include(JSON.stringify(rule?.settings), "fit");
			assert.propertyVal(rule?.settings, "limit", 3);
			for (const text of stringsOf(rule)) assert.notMatch(text, UNSAFE);
		}),
	);
});
