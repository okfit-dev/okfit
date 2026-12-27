import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import type { Actor, OkfitConfig as OkfitConfigType } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer, Option, Path } from "effect";
import { NO_PROFILE_PROSE } from "../../src/config/prose.js";
import type { BundleEntry } from "../../src/config/set.js";
import { BundleReadOnlyError, NewError } from "../../src/errors.js";
import { planNew, runNew } from "../../src/new/run.js";
import { describeProfile } from "../../src/render/context.js";
import { entryOf } from "../utils/entry.js";
import { HANG_TIMEOUT } from "../utils/linkFixture.js";
import type { TestServices } from "../utils/platform.js";
import { TestPlatform } from "../utils/platform.js";
import { softwareProject } from "../utils/profiles.js";
import { treeOf } from "../utils/tree.js";

const NOW = DateTime.makeUnsafe("2026-12-20T10:00:00Z");
const AGENT = "okfit/test" as Actor;
const hex = (...codePoints: ReadonlyArray<number>) => String.fromCodePoint(...codePoints);
/** The characters of `text` a reader cannot see or that reorder what is seen (control, zero-width, bidi override, BOM, TAG). */
const hiddenIn = (text: string): ReadonlyArray<string> =>
	[...text].filter((char) => {
		const code = char.codePointAt(0) ?? 0;
		return (
			code < 0x20 ||
			code === 0x7f ||
			code === 0x200b ||
			code === 0x202e ||
			code === 0xfeff ||
			(code >= 0xe0000 && code <= 0xe007f)
		);
	});

const profile = Effect.map(softwareProject, Option.some);
const configWith = (extra: OkfitConfigType = { extensions: {} }) =>
	Effect.map(softwareProject, (loaded) =>
		OkfitConfig.merge(OkfitConfig.merge(OkfitConfig.DEFAULTS, loaded.config), extra),
	);
const withAgent: OkfitConfigType = { actors: { agent: AGENT }, extensions: {} };

/** A real temp project holding a bundle `okf/` and `outside/` beside it; `body` gets both and `project`. */
const withBundle = <A, E>(body: (okf: string, project: string) => Effect.Effect<A, E, TestServices>) =>
	Effect.gen(function* () {
		const project = yield* Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "okfit-new-"))));
		const okf = join(project, "okf");
		yield* Effect.promise(async () => {
			await mkdir(join(okf, "decisions"), { recursive: true });
			await mkdir(join(project, "outside"));
			await writeFile(join(okf, "index.md"), "# Index\n");
			await writeFile(join(okf, "log.md"), "# Log\n");
			await writeFile(join(project, "outside", "keep.md"), "keep\n");
		});
		return yield* body(okf, project).pipe(
			Effect.ensuring(Effect.promise(() => rm(project, { recursive: true, force: true }))),
		);
	}).pipe(Effect.provide(TestPlatform));

const DECISION = { title: "Use Effect", description: "Why the engine is on Effect." };

describe("runNew", () => {
	it.effect(
		"writes a Decision from its derived scaffold, stamped with the agent, and the file loads without a finding",
		() =>
			withBundle((okf) =>
				Effect.gen(function* () {
					const config = yield* configWith(withAgent);
					const result = yield* runNew({
						type: "Decision",
						options: DECISION,
						bundleRoot: okf,
						entry: entryOf(okf, "read-write"),
						config,
						profile: yield* profile,
						now: NOW,
						dryRun: false,
					});
					assert.strictEqual(result.plan.file, "decisions/use-effect.md");
					assert.strictEqual(result.plan.generatedBy, AGENT);
					assert.deepStrictEqual(result.plan.pending, []);
					const written = yield* Effect.promise(() => readFile(join(okf, "decisions", "use-effect.md"), "utf8"));
					assert.strictEqual(written, result.plan.text);
					assert.strictEqual(
						written,
						[
							"---",
							"type: Decision",
							"title: Use Effect",
							"description: Why the engine is on Effect.",
							"status: draft",
							"generated:",
							"  by: okfit/test",
							"  at: 2026-12-20T10:00:00Z",
							"---",
							"",
							"# Use Effect",
							"",
							// The headings the profile's Decision shape requires, each left for the author to write.
							"## Context",
							"",
							"## Decision",
							"",
							"## Alternatives rejected",
							"",
							"## Consequences",
							"",
						].join("\n"),
					);
					// never `verified`, and never an integrity block: only a human verifies, and sync records the digest
					assert.notInclude(written, "verified");
					assert.notInclude(written, "x-okfit-integrity");
					const loaded = yield* Bundle.load({ root: okf });
					assert.deepStrictEqual(
						loaded.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
						[],
					);
					assert.strictEqual(loaded.concepts.size, 1);
				}),
			),
	);

	it.effect("writes no generated block when the config sets no agent", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				const result = yield* runNew({
					type: "Decision",
					options: DECISION,
					bundleRoot: okf,
					entry: entryOf(okf, "read-write"),
					config: yield* configWith(),
					profile: yield* profile,
					now: NOW,
					dryRun: false,
				});
				assert.isUndefined(result.plan.generatedBy);
				assert.notInclude(result.plan.text, "generated");
			}),
		),
	);

	it.effect("creates the directories above the file that do not exist yet", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				const result = yield* runNew({
					type: "Convention",
					options: { title: "Name files for topics", description: "Two to four words." },
					bundleRoot: okf,
					entry: entryOf(okf, "read-write"),
					config: yield* configWith(),
					profile: yield* profile,
					now: NOW,
					dryRun: false,
				});
				assert.strictEqual(result.plan.file, "conventions/name-files-for-topics.md");
				assert.include(yield* Effect.promise(() => readFile(join(okf, result.plan.file), "utf8")), "type: Convention");
			}),
		),
	);

	it.effect("a dry run plans the same file and writes nothing, not even a directory", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => treeOf(project));
				const result = yield* runNew({
					type: "Convention",
					options: { title: "Name files for topics", description: "Two to four words." },
					bundleRoot: okf,
					entry: entryOf(okf, "read-write"),
					config: yield* configWith(),
					profile: yield* profile,
					now: NOW,
					dryRun: true,
				});
				assert.strictEqual(result.dryRun, true);
				assert.strictEqual(result.plan.file, "conventions/name-files-for-topics.md");
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
			}),
		),
	);

	it.effect("lists a required key the file lacks as pending, for the author to add by hand", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				const base = yield* configWith();
				const config = OkfitConfig.merge(base, {
					types: { Decision: { required: ["sources"] } },
					extensions: {},
				});
				const result = yield* planNew({
					type: "Decision",
					options: DECISION,
					bundleRoot: okf,
					config,
					profile: yield* profile,
					now: NOW,
				});
				assert.deepStrictEqual(result.pending, ["sources"]);
				// `okfit context` lists the same keys before anything is made.
				const described = describeProfile({ config, profile: yield* profile, profileProse: NO_PROFILE_PROSE });
				assert.deepStrictEqual(described.types.get("Decision")?.pending, result.pending);
				assert.deepStrictEqual(described.types.get("Reference")?.pending, ["sources"]);
			}),
		),
	);
});

/** The error `effect` fails with, as a `NewError`; fails the test when it is anything else. */
const refusal = <A, R>(effect: Effect.Effect<A, unknown, R>) =>
	Effect.map(Effect.flip(effect), (error) => {
		if (!(error instanceof NewError)) throw new Error(`expected a NewError, got ${String(error)}`);
		return error;
	});

describe("a value that reads as YAML or frontmatter syntax is written as the text it is", () => {
	const values = [
		"---",
		"--- ",
		"...",
		"a: b",
		"- item",
		"{y: 1}",
		"[a, b]",
		"&anchor",
		"*alias",
		"!!str tag",
		"'single'",
		'"double"',
		"# not a comment",
		"key: value # c",
		"%directive",
		"@at",
		"`tick`",
		"|",
		">",
		"? key",
		"null",
		"true",
		"123",
		"0x1f",
		"1e3",
		" leading space",
		"trailing space ",
		"x: |",
		"日本語",
		"emoji \u{1f600}",
	];

	it.effect(
		"each value reads back, through the loader, as the same string, and the file holds one frontmatter block",
		() =>
			withBundle((okf) =>
				Effect.gen(function* () {
					const config = yield* configWith();
					const loaded = yield* profile;
					for (const [index, value] of values.entries()) {
						const result = yield* runNew({
							type: "Decision",
							options: { title: `Case ${index}`, description: value },
							bundleRoot: okf,
							entry: entryOf(okf, "read-write"),
							config,
							profile: loaded,
							now: NOW,
							dryRun: false,
						});
						assert.strictEqual(
							result.plan.text.split("\n").filter((line) => line === "---").length,
							2,
							JSON.stringify(value),
						);
					}
					const bundle = yield* Bundle.load({ root: okf });
					assert.deepStrictEqual(
						bundle.diagnostics.filter(
							(diagnostic) => diagnostic.severity === "error" || diagnostic.code === "frontmatter-unparseable",
						),
						[],
					);
					const read = [...bundle.concepts.values()]
						.map((concept) => [concept.frontmatter.title, concept.frontmatter.description] as const)
						.toSorted((a, b) => String(a[0]).localeCompare(String(b[0]), "en", { numeric: true }));
					assert.deepStrictEqual(
						read,
						values.map((value, index) => [`Case ${index}`, value] as const),
					);
				}),
			),
	);
});

describe("a refusal writes nothing", () => {
	const attempt = (okf: string, type: string, options: Record<string, string>, extra?: OkfitConfigType) =>
		Effect.gen(function* () {
			return yield* runNew({
				type,
				options,
				bundleRoot: okf,
				entry: entryOf(okf, "read-write"),
				config: yield* configWith(extra),
				profile: yield* profile,
				now: NOW,
				dryRun: false,
			});
		});

	it.effect("an undeclared type, naming the declared ones", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => treeOf(project));
				const error = yield* refusal(attempt(okf, "Nope", DECISION));
				assert.strictEqual(error.reason, "unknown-type");
				assert.include(error.message, '"Decision"');
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
				// the name is quoted cleaned: no escape sequence, bidi override or line break reaches a reader
				const hostileType = `Dec${hex(0x1b)}[31m${hex(0x202e)}${hex(0x0a)}ision`;
				const hostile = yield* refusal(attempt(okf, hostileType, DECISION));
				assert.strictEqual(hostile.reason, "unknown-type");
				assert.deepStrictEqual(hiddenIn(hostile.message), []);
				// a type name that is an Object.prototype key is no declared type either
				for (const type of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
					assert.strictEqual((yield* refusal(attempt(okf, type, DECISION))).reason, "unknown-type", type);
				}
			}),
		),
	);

	it.effect("a missing or an unknown option, and a value outside the enum", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => treeOf(project));
				const missing = yield* refusal(attempt(okf, "Decision", { title: "Only a title" }));
				assert.strictEqual(missing.reason, "scaffold");
				assert.strictEqual(missing.problem, "ScaffoldOptionMissing");
				const unknown = yield* refusal(attempt(okf, "Decision", { ...DECISION, colour: "red" }));
				assert.strictEqual(unknown.problem, "ScaffoldOptionUnknown");
				const notIn = yield* refusal(attempt(okf, "Interface", { ...DECISION, "x-okfit-kind": "carrier-pigeon" }));
				assert.strictEqual(notIn.problem, "ScaffoldOptionInvalid");
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
			}),
		),
	);

	it.effect("a scaffold failure for a hostile declared type name reaches the refusal cleaned, message and detail", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				const hostileType = `Bad${hex(0x1b)}[31m${hex(0x202e)}Type${hex(0x0a)}x`;
				const declared: OkfitConfigType = { types: { [hostileType]: {} }, extensions: {} };
				for (const options of [
					{},
					{ title: "T", description: "D", colour: "red" },
					{ title: "T", description: hex(0x202e) },
				]) {
					const error = yield* refusal(attempt(okf, hostileType, options, declared));
					assert.strictEqual(error.reason, "scaffold");
					assert.deepStrictEqual(hiddenIn(error.message), []);
					assert.deepStrictEqual(hiddenIn(error.detail ?? ""), []);
					assert.include(error.message, "Bad");
				}
			}),
		),
	);

	it.effect("a value that is not text or would not stay one name, built from code points", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => treeOf(project));
				const hostile = [
					`line one${hex(0x0a)}line two`,
					`a${hex(0x0d)}b`,
					`nul${hex(0)}byte`,
					`esc${hex(0x1b)}[31mred`,
					`rlo${hex(0x202e)}gnp.exe`,
					`zwsp${hex(0x200b)}x`,
					`tag${hex(0xe0041)}x`,
					`bom${hex(0xfeff)}x`,
				];
				for (const value of hostile) {
					const error = yield* refusal(attempt(okf, "Decision", { title: "T", description: value }));
					assert.strictEqual(error.reason, "scaffold", JSON.stringify(value));
					assert.strictEqual(error.problem, "ScaffoldOptionInvalid", JSON.stringify(value));
					// the message names the value cleaned: no raw control, bidi or TAG character reaches a reader
					assert.deepStrictEqual(hiddenIn(error.message), [], JSON.stringify(value));
				}
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
			}),
		),
	);

	it.effect("a value in the file pattern that would climb out, go absolute, or name a reserved file", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => treeOf(project));
				const pattern: OkfitConfigType = {
					types: {
						Note: {
							scaffold: {
								file: "{area}/{slug}.md",
								options: {
									title: { description: "The title.", required: true },
									area: { description: "A free-text directory.", required: true },
								},
								frontmatter: { title: "{title}" },
							},
						},
					},
					extensions: {},
				};
				for (const area of [
					"..",
					"../outside",
					"../../x",
					"/etc",
					"a/b",
					"a//b",
					"a/../b",
					"./x",
					"x\\y",
					"C:\\x",
					"C:x",
				]) {
					const error = yield* refusal(attempt(okf, "Note", { title: "T", area }, pattern));
					assert.strictEqual(error.reason, "scaffold", area);
				}
				// a title whose slug is a reserved file name, in any letter case, as the file or inside a directory
				const reserved: OkfitConfigType = {
					types: { Note: { scaffold: { file: "{slug}.md", frontmatter: { title: "{title}" } } } },
					extensions: {},
				};
				for (const title of ["index", "Index", "INDEX", "log", "Log", "LOG"]) {
					const error = yield* refusal(attempt(okf, "Note", { title, description: "d" }, reserved));
					assert.strictEqual(error.problem, "ScaffoldFileInvalid", title);
				}
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
				// control: the same pattern writes a plain area
				yield* attempt(okf, "Note", { title: "T", area: "plain" }, pattern);
				assert.strictEqual(
					yield* Effect.promise(() => readFile(join(okf, "plain", "t.md"), "utf8")).pipe(
						Effect.map((text) => text.includes("type: Note")),
					),
					true,
				);
			}),
		),
	);

	it.effect(
		"a file where a directory is needed, and a path too long for the file system, are refusals, not raw failures",
		() =>
			withBundle((okf, project) =>
				Effect.gen(function* () {
					// `decisions` is a regular file here, so the file cannot be made in it
					yield* Effect.promise(async () => {
						await rm(join(okf, "decisions"), { recursive: true });
						await writeFile(join(okf, "decisions"), "a file\n");
					});
					const before = yield* Effect.promise(() => treeOf(project));
					const blocked = yield* refusal(attempt(okf, "Decision", DECISION));
					assert.strictEqual(blocked.reason, "path-unusable");
					assert.strictEqual(blocked.file, "decisions/use-effect.md");
					assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
					// a path of 25 segments of 200 characters is over every common PATH_MAX
					const where: OkfitConfigType = {
						types: {
							Note: {
								scaffold: {
									file: "{where}/{slug}.md",
									options: {
										title: { description: "The title.", required: true },
										where: { description: "Where.", required: true, kind: "path" },
									},
									frontmatter: { title: "{title}" },
								},
							},
						},
						extensions: {},
					};
					const long = Array.from({ length: 25 }, () => "d".repeat(200)).join("/");
					const tooLong = yield* refusal(attempt(okf, "Note", { title: "T", where: long }, where));
					assert.strictEqual(tooLong.reason, "path-unusable");
					for (const error of [blocked, tooLong]) {
						// one clean line that names the file as the bundle knows it and never an absolute path of the machine
						assert.notInclude(error.message, project);
						assert.notInclude(error.message, "\n");
						assert.isBelow(error.message.length, 600);
					}
					assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
				}),
			),
	);

	it.effect("a file already there, any content, and a second run over the same options", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(join(okf, "decisions", "use-effect.md"), "mine\n"));
				const before = yield* Effect.promise(() => treeOf(project));
				const error = yield* refusal(attempt(okf, "Decision", DECISION));
				assert.strictEqual(error.reason, "destination-exists");
				assert.strictEqual(error.file, "decisions/use-effect.md");
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
				// a dry run refuses the same
				const dry = yield* refusal(
					planNew({
						type: "Decision",
						options: DECISION,
						bundleRoot: okf,
						config: yield* configWith(),
						profile: yield* profile,
						now: NOW,
					}),
				);
				assert.strictEqual(dry.reason, "destination-exists");
			}),
		),
	);

	it.effect("a second `new` of the same concept is refused and leaves the first untouched", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				yield* attempt(okf, "Decision", DECISION);
				const first = yield* Effect.promise(() => readFile(join(okf, "decisions", "use-effect.md"), "utf8"));
				const error = yield* refusal(attempt(okf, "Decision", { ...DECISION, description: "Another." }));
				assert.strictEqual(error.reason, "destination-exists");
				assert.strictEqual(
					yield* Effect.promise(() => readFile(join(okf, "decisions", "use-effect.md"), "utf8")),
					first,
				);
			}),
		),
	);
});

describe("a link is never written through", () => {
	const attempt = (okf: string) =>
		Effect.gen(function* () {
			return yield* runNew({
				type: "Decision",
				options: DECISION,
				bundleRoot: okf,
				entry: entryOf(okf, "read-write"),
				config: yield* configWith(),
				profile: yield* profile,
				now: NOW,
				dryRun: false,
			});
		});

	const cases: ReadonlyArray<{
		readonly name: string;
		readonly setup: (okf: string, project: string) => Promise<void>;
		readonly reason: "symlinked" | "symlink-escape";
	}> = [
		{
			name: "the directory above the file links out of the bundle",
			setup: async (okf, project) => {
				await rm(join(okf, "decisions"), { recursive: true });
				await symlink(join(project, "outside"), join(okf, "decisions"));
			},
			reason: "symlink-escape",
		},
		{
			name: "the directory above the file links to another directory inside the bundle",
			setup: async (okf) => {
				await mkdir(join(okf, "real"));
				await rm(join(okf, "decisions"), { recursive: true });
				await symlink(join(okf, "real"), join(okf, "decisions"));
			},
			reason: "symlinked",
		},
		{
			name: "the file is a dangling link that points out of the bundle",
			setup: async (okf, project) => {
				await symlink(join(project, "outside", "new.md"), join(okf, "decisions", "use-effect.md"));
			},
			reason: "symlink-escape",
		},
		{
			name: "the file is a dangling link that points inside the bundle",
			setup: async (okf) => {
				await symlink(join(okf, "decisions", "nowhere.md"), join(okf, "decisions", "use-effect.md"));
			},
			reason: "symlink-escape",
		},
		{
			name: "the file is a link to an existing file inside the bundle",
			setup: async (okf) => {
				await writeFile(join(okf, "decisions", "other.md"), "other\n");
				await symlink(join(okf, "decisions", "other.md"), join(okf, "decisions", "use-effect.md"));
			},
			reason: "symlinked",
		},
		{
			name: "the file is a link to an existing file outside the bundle",
			setup: async (okf, project) => {
				await symlink(join(project, "outside", "keep.md"), join(okf, "decisions", "use-effect.md"));
			},
			reason: "symlink-escape",
		},
	];
	for (const { name, setup, reason } of cases) {
		it.effect(
			`refuses when ${name}, and nothing under the project changes`,
			() =>
				withBundle((okf, project) =>
					Effect.gen(function* () {
						yield* Effect.promise(() => setup(okf, project));
						const before = yield* Effect.promise(() => treeOf(project));
						const error = yield* refusal(attempt(okf));
						assert.strictEqual(error.reason, reason);
						assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
						assert.strictEqual(
							yield* Effect.promise(() => readFile(join(project, "outside", "keep.md"), "utf8")),
							"keep\n",
						);
					}),
				),
			HANG_TIMEOUT,
		);
	}

	// `swap` runs once, just before the first call of `method` the write makes after the plan: `makeDirectory` (the directories
	// above the file are made) or `open` (the temp beside the file is opened). The interleave sits in `layerFaulty` over the real
	// file system, so the rest of the run is real.
	const swapBefore = (method: "makeDirectory" | "open", swap: () => Promise<void>) => {
		const change = MemoryFileSystem.interleave(() => Effect.promise(swap));
		return [
			Effect.provide(
				MemoryFileSystem.layerFaulty(method === "makeDirectory" ? { makeDirectory: change } : { open: change }),
			),
			change,
		] as const;
	};

	it.effect("a directory swapped for a link out after the plan: refused, and no concept lands outside the bundle", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const [provide, change] = swapBefore("open", async () => {
					await rm(join(okf, "decisions"), { recursive: true });
					await symlink(join(project, "outside"), join(okf, "decisions"));
				});
				const error = yield* refusal(attempt(okf).pipe(provide));
				assert.strictEqual(change.ran, 1, "the swap must have run");
				assert.strictEqual(error.reason, "symlink-escape");
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(join(project, "outside"))), { "keep.md": "keep\n" });
			}),
		),
	);

	it.effect(
		"a directory that is a link out by the time the directories are made: refused, nothing made through it",
		() =>
			withBundle((okf, project) =>
				Effect.gen(function* () {
					yield* Effect.promise(() => rm(join(okf, "decisions"), { recursive: true }));
					const [provide, change] = swapBefore("makeDirectory", async () => {
						await symlink(join(project, "outside"), join(okf, "decisions"));
					});
					const error = yield* refusal(attempt(okf).pipe(provide));
					assert.strictEqual(change.ran, 1, "the swap must have run");
					assert.strictEqual(error.reason, "symlink-escape");
					assert.deepStrictEqual(yield* Effect.promise(() => treeOf(join(project, "outside"))), {
						"keep.md": "keep\n",
					});
				}),
			),
	);

	it.effect(
		"a directory of a multi-level path value swapped for a link out before the directories are made: no directory is made through it",
		() =>
			withBundle((okf, project) =>
				Effect.gen(function* () {
					const where: OkfitConfigType = {
						types: {
							Note: {
								scaffold: {
									file: "{where}/{slug}.md",
									options: {
										title: { description: "The title.", required: true },
										where: { description: "Where.", required: true, kind: "path" },
									},
									frontmatter: { title: "{title}" },
								},
							},
						},
						extensions: {},
					};
					const [provide, change] = swapBefore("makeDirectory", async () => {
						await symlink(join(project, "outside"), join(okf, "deep"));
					});
					const error = yield* refusal(
						Effect.gen(function* () {
							return yield* runNew({
								type: "Note",
								options: { title: "T", where: "deep/er/still" },
								bundleRoot: okf,
								entry: entryOf(okf, "read-write"),
								config: yield* configWith(where),
								profile: yield* profile,
								now: NOW,
								dryRun: false,
							});
						}).pipe(provide),
					);
					assert.strictEqual(change.ran, 1, "the swap must have run");
					assert.strictEqual(error.reason, "symlink-escape");
					assert.deepStrictEqual(yield* Effect.promise(() => treeOf(join(project, "outside"))), {
						"keep.md": "keep\n",
					});
				}),
			),
	);

	it.effect("a file that appears after the plan is refused as already there, and left as it is", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				const target = join(okf, "decisions", "use-effect.md");
				const [provide, change] = swapBefore("open", () => writeFile(target, "mine\n"));
				const error = yield* refusal(attempt(okf).pipe(provide));
				assert.strictEqual(change.ran, 1, "the swap must have run");
				assert.strictEqual(error.reason, "destination-exists");
				assert.strictEqual(error.file, "decisions/use-effect.md");
				assert.strictEqual(yield* Effect.promise(() => readFile(target, "utf8")), "mine\n");
			}),
		),
	);

	it.effect(
		"a directory swapped for a link that stays inside the bundle is refused as symlinked, not as an escape",
		() =>
			withBundle((okf, project) =>
				Effect.gen(function* () {
					const [provide, change] = swapBefore("open", async () => {
						await mkdir(join(okf, "real"));
						await rm(join(okf, "decisions"), { recursive: true });
						await symlink(join(okf, "real"), join(okf, "decisions"));
					});
					const before = yield* Effect.promise(() => treeOf(join(project, "outside")));
					const error = yield* refusal(attempt(okf).pipe(provide));
					assert.strictEqual(change.ran, 1, "the swap must have run");
					assert.strictEqual(error.reason, "symlinked");
					assert.deepStrictEqual(yield* Effect.promise(() => treeOf(join(okf, "real"))), {});
					assert.deepStrictEqual(yield* Effect.promise(() => treeOf(join(project, "outside"))), before);
				}),
			),
	);

	describe("a dry run through a linked directory", () => {
		const dry = (okf: string) =>
			Effect.gen(function* () {
				return yield* runNew({
					type: "Decision",
					options: DECISION,
					bundleRoot: okf,
					entry: entryOf(okf, "read-write"),
					config: yield* configWith(),
					profile: yield* profile,
					now: NOW,
					dryRun: true,
				});
			});
		for (const [name, reason, setup] of [
			[
				"out of the bundle",
				"symlink-escape",
				async (okf: string, project: string) => {
					await rm(join(okf, "decisions"), { recursive: true });
					await symlink(join(project, "outside"), join(okf, "decisions"));
				},
			],
			[
				"to a directory inside it",
				"symlinked",
				async (okf: string) => {
					await mkdir(join(okf, "real"));
					await rm(join(okf, "decisions"), { recursive: true });
					await symlink(join(okf, "real"), join(okf, "decisions"));
				},
			],
			[
				"above a directory that is not made yet",
				"symlink-escape",
				async (okf: string, project: string) => {
					await rm(join(okf, "decisions"), { recursive: true });
					await symlink(join(project, "outside"), join(okf, "decisions"));
					await mkdir(join(project, "outside", "nested"));
				},
			],
		] as const) {
			it.effect(
				`reports the refusal when the directory is a link ${name}, and writes nothing`,
				() =>
					withBundle((okf, project) =>
						Effect.gen(function* () {
							yield* Effect.promise(() => setup(okf, project));
							const before = yield* Effect.promise(() => treeOf(project));
							const error = yield* refusal(dry(okf));
							assert.strictEqual(error.reason, reason);
							assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
						}),
					),
				HANG_TIMEOUT,
			);
		}
	});

	it.effect("control: the same runs with a no-op swap write the file", () =>
		withBundle((okf) =>
			Effect.gen(function* () {
				const [provide, change] = swapBefore("open", () => Promise.resolve());
				yield* attempt(okf).pipe(provide);
				assert.strictEqual(change.ran, 1, "the call was reached, and nothing was swapped");
				assert.include(
					yield* Effect.promise(() => readFile(join(okf, "decisions", "use-effect.md"), "utf8")),
					"type: Decision",
				);
			}),
		),
	);
});

describe("a name that differs only in letter case or Unicode form", () => {
	const ROOT = "/project/okf";
	// memfs is case-sensitive, like ext4: the exact-path check alone finds nothing at a twin's name
	const planOver = (seed: Record<string, string>, title: string) =>
		Effect.gen(function* () {
			return yield* planNew({
				type: "Decision",
				options: { title, description: "D" },
				bundleRoot: ROOT,
				config: yield* configWith(),
				profile: yield* profile,
				now: NOW,
			});
		}).pipe(Effect.provide(Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer)));
	const seedOf = (...names: ReadonlyArray<string>): Record<string, string> =>
		Object.fromEntries([
			[`${ROOT}/index.md`, "# Index\n"],
			...names.map((name) => [`${ROOT}/decisions/${name}`, "mine\n"] as const),
		]);

	it.effect("an existing Use-Effect.md refuses use-effect.md, naming the file that is there", () =>
		Effect.gen(function* () {
			const error = yield* refusal(planOver(seedOf("Use-Effect.md"), "Use Effect"));
			assert.strictEqual(error.reason, "name-clash");
			assert.strictEqual(error.file, "decisions/use-effect.md");
			assert.include(error.message, "Use-Effect.md");
			assert.deepStrictEqual(hiddenIn(error.message), []);
		}),
	);

	it.effect("an NFD twin of the file name refuses an NFC name, and the other way round", () =>
		Effect.gen(function* () {
			const nfc = "caf\u00e9";
			const nfd = "cafe\u0301";
			assert.notStrictEqual(nfc, nfd);
			const slugged = yield* planOver(seedOf("other.md"), nfc);
			const stem = slugged.file.replace(/^decisions\//u, "");
			const twin = stem.normalize("NFD");
			assert.notStrictEqual(twin, stem, "the slug keeps the accent, so the twin differs");
			const error = yield* refusal(planOver(seedOf(twin), nfc));
			assert.strictEqual(error.reason, "name-clash");
			const reverse = yield* refusal(planOver(seedOf(stem), nfd));
			assert.strictEqual(reverse.reason, "name-clash");
		}),
	);

	// Each pair is one file on APFS (`stat` of the second finds the first); the title makes the second name.
	const DOT = "\u0307";
	it.effect.each([
		["a final sigma beside an inner one", "\u03bf\u03b4\u03bf\u03c2", "\u03bf\u03b4\u03bf\u03c3"],
		["a capital sigma at the end of a word", "\u039f\u0394\u039f\u03a3", "\u03bf\u03b4\u03bf\u03c3"],
		["a capital dotted I beside i and a dot", "\u0130zmir", `i${DOT}zmir`],
		["a sharp s beside ss", "stra\u00dfe", "strasse"],
		["a capital sharp s beside a small one", "stra\u1e9ee", "stra\u00dfe"],
	] as const)("refuses %s", ([, there, wanted]) =>
		Effect.gen(function* () {
			const { file } = yield* planOver(seedOf(), wanted);
			const stem = file.slice("decisions/".length, -".md".length);
			assert.notStrictEqual(there, stem);
			const error = yield* refusal(planOver(seedOf(`${there}.md`), wanted));
			assert.strictEqual(error.reason, "name-clash");
			assert.strictEqual(error.detail, `decisions/${there}.md`);
		}),
	);

	it.effect("control: a dotless i, and a capital dotted I, are not the letter i", () =>
		Effect.gen(function* () {
			for (const there of ["\u0131zmir.md", "\u0130zmir.md"]) {
				assert.strictEqual((yield* planOver(seedOf(there), "izmir")).file, "decisions/izmir.md");
			}
		}),
	);

	it.effect("a directory above the file that has a twin refuses it: Decisions beside decisions", () =>
		Effect.gen(function* () {
			const error = yield* refusal(planOver({ ...seedOf(), [`${ROOT}/Decisions/other.md`]: "mine\n" }, "Use Effect"));
			assert.strictEqual(error.reason, "name-clash");
			assert.strictEqual(error.file, "decisions/use-effect.md");
			assert.strictEqual(error.detail, "Decisions");
			assert.include(error.message, "Decisions");
			// control: no directory of that name at all is no clash
			const none = yield* planOver({ [`${ROOT}/index.md`]: "# Index\n" }, "Use Effect");
			assert.strictEqual(none.file, "decisions/use-effect.md");
		}),
	);

	it.effect("control: a file that is no twin, and a file in another directory, are no clash", () =>
		Effect.gen(function* () {
			const plan = yield* planOver(seedOf("use-effects.md", "other.md"), "Use Effect");
			assert.strictEqual(plan.file, "decisions/use-effect.md");
			const elsewhere = yield* planOver({ ...seedOf(), [`${ROOT}/topics/Use-Effect.md`]: "x" }, "Use Effect");
			assert.strictEqual(elsewhere.file, "decisions/use-effect.md");
		}),
	);
});

describe("a read-only bundle", () => {
	const entryOf = (okf: string, access: "read" | "read-write"): BundleEntry => ({
		name: "kit",
		root: okf,
		projectRoot: join(okf, ".."),
		config: OkfitConfig.DEFAULTS,
		profile: Option.none(),
		profileName: "none",
		profileProse: NO_PROFILE_PROSE,
		profileSources: [],
		held: undefined,
		grant: null,
		configPath: undefined,
		access,
		readOnlyBy: access === "read" ? ["shared"] : [],
		state: "present",
		declaredIn: "project",
		checkout: Option.some("shared"),
		purpose: Option.none(),
		references: new Map(),
		issues: [],
	});
	const make = (okf: string, access: "read" | "read-write", dryRun: boolean) =>
		Effect.gen(function* () {
			return yield* runNew({
				type: "Decision",
				options: DECISION,
				bundleRoot: okf,
				config: yield* configWith(),
				profile: yield* profile,
				now: NOW,
				dryRun,
				entry: entryOf(okf, access),
			});
		});

	it.effect("refuses before anything is made, names the bundle and the checkout, and a dry run is allowed", () =>
		withBundle((okf, project) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => treeOf(project));
				const error = yield* Effect.flip(make(okf, "read", false));
				if (!(error instanceof BundleReadOnlyError))
					throw new Error(`expected BundleReadOnlyError, got ${String(error)}`);
				assert.strictEqual(error.bundle, "kit");
				assert.strictEqual(error.checkout, "shared");
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
				const dry = yield* make(okf, "read", true);
				assert.strictEqual(dry.plan.file, "decisions/use-effect.md");
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(project)), before);
				// control: the same call into a read-write bundle writes the file
				yield* make(okf, "read-write", false);
				assert.include(
					yield* Effect.promise(() => readFile(join(okf, "decisions", "use-effect.md"), "utf8")),
					"type: Decision",
				);
			}),
		),
	);
});
