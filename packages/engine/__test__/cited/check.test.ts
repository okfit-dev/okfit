import { rmSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { makeEngineWith } from "../../src/engine/Engine.js";
import type { RenderedDiagnostic } from "../../src/render/sort.js";
import type { Privacy } from "../utils/cited.js";
import { CitedPlatform, citedTree, citing, readAt, verifyLimit, writeAt, writeTree } from "../utils/cited.js";
import { NO_GIT_CHECKS, edited, opened } from "../utils/engine.js";
import { added, folderAt } from "../utils/folders.js";
import { committing, recordingPlatform, validating } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";

const CHANGED = "export const LIMIT = 10;\n";

/** A project whose concept cites `values`, already verified, and an engine that holds its folder. */
const verified = <A, E>(
	values: ReadonlyArray<string>,
	body: (world: World) => Effect.Effect<A, E>,
	options: { readonly privacy?: Privacy; readonly extra?: string; readonly config?: string } = {},
) =>
	withDir("okfit-cited-", (dir) =>
		Effect.gen(function* () {
			const tree = citedTree(citing(values, options.extra), options.privacy);
			yield* writeTree(dir, { ...tree, "okfit.toml": `${tree["okfit.toml"]}${options.config ?? ""}` });
			yield* Effect.provide(verifyLimit(dir), CitedPlatform);
			const calls: Array<string> = [];
			return yield* Effect.gen(function* () {
				const engine = yield* makeEngineWith({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [added(folderAt(dir))]);
				const root = join(dir, "okf");
				const found = (tier: "full" | "edit" = "full") =>
					Effect.gen(function* () {
						yield* validating(engine, [root], tier);
						const files = yield* engine.bundleDiagnostics(root);
						return (files.get("limit.md") ?? []).filter(({ code }) => !code.startsWith("generated"));
					});
				return yield* body({
					dir,
					root,
					calls,
					found,
					codes: (tier) => Effect.map(found(tier), (all) => all.map(({ code }) => code)),
					state: Effect.map(engine.cited(root, "limit"), (signal) => Option.getOrThrow(signal)),
					type: (text) => committing(engine, [edited(join(root, "limit.md"), text)]),
					open: (text) => committing(engine, [opened(join(root, "limit.md"), text)]),
				});
			}).pipe(Effect.scoped, Effect.provide(recordingPlatform(calls)));
		}),
	);

interface World {
	readonly dir: string;
	readonly root: string;
	/** Every `<method> <path>` the engine asked of the file system. */
	readonly calls: Array<string>;
	readonly found: (tier?: "full" | "edit") => Effect.Effect<ReadonlyArray<RenderedDiagnostic>>;
	readonly codes: (tier?: "full" | "edit") => Effect.Effect<ReadonlyArray<string>>;
	readonly state: Effect.Effect<{ readonly state: string; readonly changed: ReadonlyArray<string> }>;
	readonly type: (text: string) => Effect.Effect<unknown>;
	readonly open: (text: string) => Effect.Effect<unknown>;
}

describe("resource-changed", () => {
	it.effect("says nothing while the files are as they were, and names each one that is not, at its value", () =>
		verified(["../src/limit.ts", "api:src/auth.ts", "../src/other.ts"], (world) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* world.found(), []);
				assert.deepStrictEqual(yield* world.state, { state: "unchanged", changed: [] });
				yield* writeAt(world.dir, "src/limit.ts", CHANGED);
				yield* writeAt(world.dir, "code/api/src/auth.ts", "export const AUTH = false;\n");
				const found = yield* world.found();
				assert.deepStrictEqual(
					found.map(({ code, severity, message, range }) => [code, severity, message, range?.line]),
					[
						[
							"resource-changed",
							"info",
							'"../src/limit.ts" changed since human:ada verified this concept at 2026-10-10T18:00:00Z; read it again, then run okfit verify limit',
							4,
						],
						[
							"resource-changed",
							"info",
							'"api:src/auth.ts" changed since human:ada verified this concept at 2026-10-10T18:00:00Z; read it again, then run okfit verify limit',
							5,
						],
					],
				);
				assert.deepStrictEqual(yield* world.state, {
					state: "changed",
					changed: ["../src/limit.ts", "api:src/auth.ts"],
				});
			}),
		),
	);

	it.effect("a file with other line endings has not changed", () =>
		verified(["../src/limit.ts"], (world) =>
			Effect.gen(function* () {
				yield* writeAt(world.dir, "src/limit.ts", "export const LIMIT = 5;\r\n");
				assert.deepStrictEqual(yield* world.codes(), []);
				assert.strictEqual((yield* world.state).state, "unchanged");
			}),
		),
	);

	it.effect("a file that cannot be compared is not checked, never unchanged and never a finding of this code", () =>
		Effect.gen(function* () {
			const cases: ReadonlyArray<
				readonly [value: string, change: (dir: string) => Effect.Effect<void>, codes: ReadonlyArray<string>]
			> = [
				["../src/limit.ts", (dir) => writeAt(dir, "src/limit.ts", "x".repeat(1024 * 1024 + 1)), []],
				[
					"../src/limit.ts",
					(dir) => writeAt(dir, "src/limit.ts", "version https://git-lfs.github.com/spec/v1\noid sha256:a\nsize 1\n"),
					[],
				],
				["../src/limit.ts", (dir) => Effect.sync(() => rmSync(join(dir, "src/limit.ts"))), ["source-resource-missing"]],
				[
					"api:src/auth.ts",
					(dir) => Effect.sync(() => rmSync(join(dir, "code/api/src/auth.ts"))),
					["reference-missing"],
				],
				[
					"api:src/auth.ts",
					(dir) => Effect.sync(() => rmSync(join(dir, "code/api"), { recursive: true })),
					["reference-not-mounted"],
				],
			];
			for (const [value, change, codes] of cases) {
				yield* verified([value], (world) =>
					Effect.gen(function* () {
						yield* change(world.dir);
						assert.deepStrictEqual(yield* world.codes(), codes);
						assert.deepStrictEqual(yield* world.state, { state: "not-checked", changed: [] });
					}),
				);
			}
		}),
	);

	it.effect("a verification with no digests gives no finding and reads as not recorded", () =>
		verified(["../src/limit.ts"], (world) =>
			Effect.gen(function* () {
				const text = yield* readAt(world.dir, "okf/limit.md");
				yield* writeAt(world.dir, "okf/limit.md", text.replace(/ {4}resources:\n.*\n/u, ""));
				yield* writeAt(world.dir, "src/limit.ts", CHANGED);
				assert.deepStrictEqual(yield* world.codes(), []);
				assert.strictEqual((yield* world.state).state, "not-recorded");
				// One entry that is no digest is the same as none, and leaves the verification standing.
				yield* writeAt(world.dir, "okf/limit.md", text.replace(/('\.\.\/src\/limit\.ts': ).*/u, "$1nope"));
				assert.deepStrictEqual(yield* world.codes(), ["value-malformed"]);
				assert.strictEqual((yield* world.state).state, "not-recorded");
			}),
		),
	);

	it.effect("says nothing of a concept whose own text drifted, of a draft, or with the code off", () =>
		Effect.gen(function* () {
			yield* verified(["../src/limit.ts"], (world) =>
				Effect.gen(function* () {
					yield* writeAt(world.dir, "src/limit.ts", CHANGED);
					const text = yield* readAt(world.dir, "okf/limit.md");
					yield* writeAt(world.dir, "okf/limit.md", text.replace("is five", "is ten"));
					assert.deepStrictEqual(yield* world.codes(), ["verified-drift"]);
					assert.strictEqual((yield* world.state).state, "none");
				}),
			);
			for (const options of [{ extra: "status: draft\n" }, { config: '[lint]\nresource_changed = "off"\n' }]) {
				yield* verified(
					["../src/limit.ts"],
					(world) =>
						Effect.gen(function* () {
							yield* writeAt(world.dir, "src/limit.ts", CHANGED);
							assert.notInclude(yield* world.codes(), "resource-changed");
						}),
					options,
				);
			}
		}),
	);

	it.effect(
		"a keystroke reads no cited file, keeps the finding of another edit and withholds it for the file edited",
		() =>
			verified(["../src/limit.ts"], (world) =>
				Effect.gen(function* () {
					yield* writeAt(world.dir, "src/limit.ts", CHANGED);
					const text = yield* readAt(world.dir, "okf/limit.md");
					yield* world.open(text);
					assert.deepStrictEqual(yield* world.codes(), ["resource-changed"]);
					const cited = join(world.dir, "src/limit.ts");
					const reads = () =>
						world.calls.filter((call) => /^(open|readFile|readFileString|stream) /u.test(call) && call.endsWith(cited));
					// Control: the full event did read it, through the file system observed here.
					assert.lengthOf(reads(), 1);
					yield* writeAt(world.dir, "src/limit.ts", "export const LIMIT = 5;\n");
					assert.deepStrictEqual(yield* world.codes("edit"), ["resource-changed"]);
					yield* world.type(text.replace("The limit", "\nThe limit"));
					assert.notInclude(yield* world.codes("edit"), "resource-changed");
					assert.lengthOf(reads(), 1);
					// The next full event reads it again: it is as it was.
					yield* world.type(text);
					assert.deepStrictEqual(yield* world.codes(), []);
					assert.lengthOf(reads(), 2);
				}),
			),
	);

	it.effect("does not read a file of a checkout that was marked private since, whatever the concept recorded", () =>
		verified(["api:src/auth.ts"], (world) =>
			Effect.gen(function* () {
				const recorded = yield* readAt(world.dir, "okf/limit.md");
				assert.include(recorded, "'api:src/auth.ts': ");
				yield* verified(
					["../src/limit.ts"],
					(later) =>
						Effect.gen(function* () {
							yield* writeAt(later.dir, "okf/limit.md", recorded);
							yield* writeAt(later.dir, "code/api/src/auth.ts", "export const AUTH = false;\n");
							later.calls.length = 0;
							assert.deepStrictEqual(yield* later.codes(), []);
							assert.deepStrictEqual(yield* later.state, { state: "not-checked", changed: [] });
							assert.isFalse(later.calls.some((call) => call.startsWith("open ") && call.endsWith("auth.ts")));
						}),
					{ privacy: { api: true } },
				);
			}),
		),
	);
});
