import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { CliEnv, CliExit, CliLinks } from "@effected/cli-kit";
import { CliUiTest } from "@effected/cli-kit/ui/testing";
import { planVerifySet } from "@okfit/engine";
import { Effect, Fiber, Layer } from "effect";
import { verifyPicked } from "../../src/commands/verify-set.js";
import { AT, appendLine, bundleEntry, platform, read, setOf, withBundles } from "../utils/picker.js";

const EDIT = "An edit nobody was shown.";
const SKIPPED_A = "skipped a: changed or was removed since it was shown";

const decision = (title: string, body = title): string => `---\ntype: Decision\ntitle: ${title}\n---\n\n# ${body}\n`;

const DRAFT = decision("Beta").replace("title: Beta\n", "title: Beta\nstatus: draft\n");

const FILES: ReadonlyArray<readonly [string, string]> = [
	["a.md", decision("Alpha")],
	["b.md", decision("Beta")],
];

/** Forks `verifyPicked` over the plan of `roots`, one bundle each; the fiber gives the exit cell. */
const start = (roots: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const session = yield* CliUiTest.session({ interactive: true });
		const entries = roots.map((root, index) => bundleEntry(root, ["kb", "other"][index] ?? `bundle-${index}`));
		const fiber = yield* Effect.forkScoped(
			Effect.gen(function* () {
				yield* verifyPicked({
					set: setOf(entries),
					plan: yield* planVerifySet({ entries, candidates: "unverified", dryRun: false, at: AT, now: AT }),
					source: { empty: (by) => `nothing to verify for ${by}`, message: "Attest which concepts?" },
					at: AT,
					now: AT,
					dryRun: false,
					refreshStaleAfter: false,
				});
				return yield* CliExit.get;
			}).pipe(
				Effect.provide(session.layer),
				Effect.provide(platform),
				Effect.provide(
					Layer.mergeAll(CliEnv.layerTest({ audience: "agent" }), CliLinks.layerTest("off"), CliExit.layer),
				),
			),
		);
		return { session, fiber };
	});

/** One bundle of {@link FILES}: picks both rows, runs `change` while the confirm is up, answers yes. */
const pickBothThen = (change: (root: string) => Effect.Effect<void>, check: (root: string) => Effect.Effect<void>) =>
	withBundles([FILES], ([root = ""]) =>
		Effect.scoped(
			Effect.gen(function* () {
				const { session, fiber } = yield* start([root]);
				const list = yield* session.next({ contains: "Attest which concepts?" });
				yield* list.press({ char: "a" }, "enter");
				const confirm = yield* session.next({ contains: "Attest 2 concept(s) as human:ada?" });
				yield* change(root);
				yield* confirm.press("enter");
				assert.strictEqual(yield* Fiber.join(fiber), 0);
				const out = yield* session.stdout;
				assert.include(out, SKIPPED_A);
				assert.include(out, "verified b by human:ada");
				assert.notInclude(out, "verified a by");
				assert.include(yield* read(root, "b.md"), "by: human:ada");
				yield* check(root);
			}),
		),
	);

describe("verifyPicked writes only what the picker showed (#605)", () => {
	it.effect("a concept edited while the confirm is up is skipped, the others are verified", () =>
		pickBothThen(
			(root) => appendLine(root, "a.md", EDIT),
			(root) =>
				Effect.gen(function* () {
					const text = yield* read(root, "a.md");
					assert.include(text, EDIT);
					assert.notInclude(text, "human:ada");
				}),
		),
	);

	it.effect("a stable concept moved back to draft while the confirm is up is not promoted with the drafts shown", () =>
		withBundles(
			[
				[
					["a.md", decision("Alpha")],
					["b.md", DRAFT],
				],
			],
			([root = ""]) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* start([root]);
						const list = yield* session.next({ contains: "Attest which concepts?" });
						yield* list.press({ char: "a" }, "enter");
						const confirm = yield* session.next({ contains: "promote 1 draft(s) to stable" });
						const edited = DRAFT.replaceAll("Beta", "Alpha");
						yield* Effect.promise(() => writeFile(join(root, "a.md"), edited));
						yield* confirm.press("enter");
						assert.strictEqual(yield* Fiber.join(fiber), 0);
						assert.include(yield* session.stdout, SKIPPED_A);
						assert.strictEqual(yield* read(root, "a.md"), edited);
						assert.include(yield* read(root, "b.md"), "status: stable");
					}),
				),
		),
	);

	it.effect("a concept deleted while the confirm is up is skipped and not created again", () =>
		pickBothThen(
			(root) => Effect.promise(() => rm(join(root, "a.md"))),
			(root) => Effect.sync(() => assert.isFalse(existsSync(join(root, "a.md")))),
		),
	);

	it.effect("the same id in two bundles is compared with its own bundle's row", () =>
		withBundles([[["a.md", decision("Alpha", "In kb")]], [["a.md", decision("Alpha", "In other")]]], (roots) =>
			Effect.scoped(
				Effect.gen(function* () {
					const [kb = "", other = ""] = roots;
					const { session, fiber } = yield* start(roots);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					// One row per bundle: the `a` key takes the focused section only.
					yield* list.press("space", "end", "space", "enter");
					const confirm = yield* session.next({ contains: "Attest 2 concept(s) in 2 bundle(s)?" });
					yield* appendLine(other, "a.md", EDIT);
					yield* confirm.press("enter");
					assert.strictEqual(yield* Fiber.join(fiber), 0);
					assert.include(yield* read(kb, "a.md"), "by: human:ada");
					assert.notInclude(yield* read(other, "a.md"), "human:ada");
					const out = yield* session.stdout;
					assert.include(out, "verified a by human:ada");
					assert.include(out, SKIPPED_A);
				}),
			),
		),
	);

	it.effect("a concept that cannot be hashed does not stop the list or the others", () =>
		withBundles([[["a.md", decision('"x\\uD800"', "Bad")], FILES[1] as readonly [string, string]]], ([root = ""]) =>
			Effect.scoped(
				Effect.gen(function* () {
					const before = yield* read(root, "a.md");
					const { session, fiber } = yield* start([root]);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const frame = yield* list.plainFrame;
					assert.match(frame, /\ba {2}/);
					assert.match(frame, /\bb {2}/);
					yield* list.press("down", "space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s) as human:ada?" });
					yield* confirm.press("enter");
					assert.strictEqual(yield* Fiber.join(fiber), 0);
					assert.include(yield* session.stdout, "verified b by human:ada");
					assert.strictEqual(yield* read(root, "a.md"), before);
				}),
			),
		),
	);
});
