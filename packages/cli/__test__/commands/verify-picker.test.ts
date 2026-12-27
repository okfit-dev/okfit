import { readFile, writeFile } from "node:fs/promises";
import { assert, describe, it, vi } from "@effect/vitest";
import { CliUi, Confirm, MultiSelect } from "@effected/cli-kit/ui";
import { CliUiTest } from "@effected/cli-kit/ui/testing";
import type { Actor } from "@okfit/core";
import type { BundleEntry, VerifyBundlePlan } from "@okfit/engine";
import { planVerifySet, runVerifyIds } from "@okfit/engine";
import { DateTime, Effect, Exit, Fiber, Option } from "effect";
import { pickConcepts, pickerLabel, pickerSections } from "../../src/commands/verify-picker.js";
import { refusalLine } from "../../src/render/verify.js";
import { entryOf } from "../utils/entry.js";
import {
	AT,
	DRIFT_EDIT,
	FILES,
	HOSTILE,
	HOSTILE_CODE_POINTS,
	bundleEntry,
	config,
	isCleanLine,
	platform,
	read,
	repoPlatform,
	setOf,
	unverifiedSource,
	withBundle,
	withBundles,
	withDriftedRepoBundle,
} from "../utils/picker.js";

const options = (root: string, at?: DateTime.Utc) => ({
	bundleRoot: root,
	projectRoot: root,
	config,
	...(at === undefined ? {} : { at }),
});

/** Fork `pickConcepts` over one bundle on a fresh session; the caller drives the screens and joins. */
const start = (root: string, interactive = true, at?: DateTime.Utc) =>
	Effect.gen(function* () {
		const session = yield* CliUiTest.session({ interactive });
		const entries = [bundleEntry(root, "kb")];
		const fiber = yield* Effect.forkScoped(
			pickConcepts({ set: setOf(entries) }, unverifiedSource(entries, at === undefined ? {} : { at })).pipe(
				Effect.provide(session.layer),
				Effect.provide(platform),
			),
		);
		return { session, fiber };
	});

/** As {@link start}, over a git repository (real history, so drifted rows preview a diff). */
const startInRepo = (
	root: string,
	size: { readonly columns: number; readonly rows: number },
	candidates: "unverified" | "stale" = "unverified",
) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => import("../../src/commands/verify-preview.js"));
		const session = yield* CliUiTest.session(size);
		const entries = [bundleEntry(root, "kb")];
		const source =
			candidates === "unverified"
				? unverifiedSource(entries)
				: {
						plan: planVerifySet({ entries, candidates, dryRun: false, now: AT }),
						empty: () => "nothing stale",
						message: "Re-verify which stale concepts?",
					};
		const fiber = yield* Effect.forkScoped(
			pickConcepts({ set: setOf(entries) }, source).pipe(Effect.provide(session.layer), Effect.provide(repoPlatform)),
		);
		return { session, fiber };
	});

describe("pickConcepts", () => {
	it("labels a row compactly, counting only other attestations", () => {
		assert.strictEqual(
			pickerLabel({
				id: "a",
				type: "T",
				status: "draft",
				title: null,
				description: null,
				otherAttestations: 0,
				integrity: "none",
				cited: "none",
				stale: false,
				path: "/b/a.md",
				boundAt: null,
				source: "",
			}),
			"a  draft",
		);
		assert.strictEqual(
			pickerLabel({
				id: "a",
				type: "T",
				status: "stable",
				title: null,
				description: null,
				otherAttestations: 0,
				integrity: "current",
				cited: "changed",
				stale: true,
				path: "/b/a.md",
				boundAt: null,
				source: "",
			}),
			"a  stable  code changed  stale",
		);
		assert.strictEqual(
			pickerLabel({
				id: "a",
				type: "T",
				status: "stable",
				title: null,
				description: null,
				otherAttestations: 2,
				integrity: "none",
				cited: "none",
				stale: false,
				path: "/b/a.md",
				boundAt: null,
				source: "",
			}),
			"a  stable  2 other attestation(s)",
		);
		assert.strictEqual(
			pickerLabel({
				id: "a",
				type: "T",
				status: "stable",
				title: null,
				description: null,
				otherAttestations: 0,
				integrity: "drifted",
				cited: "none",
				stale: false,
				path: "/b/a.md",
				boundAt: null,
				source: "",
			}),
			"a  stable  drifted",
		);
		assert.strictEqual(
			pickerLabel({
				id: "a",
				type: "T",
				status: "stable",
				title: null,
				description: null,
				otherAttestations: 0,
				integrity: "drifted",
				cited: "none",
				stale: true,
				path: "/b/a.md",
				boundAt: null,
				source: "",
			}),
			"a  stable  drifted  stale",
		);
		assert.strictEqual(
			pickerLabel({
				id: "a",
				type: "T",
				status: "stable",
				title: null,
				description: null,
				otherAttestations: 0,
				integrity: "none",
				cited: "none",
				stale: true,
				path: "/b/a.md",
				boundAt: null,
				source: "",
			}),
			"a  stable  stale",
		);
	});

	it.effect("shows one section per type with labels and offers only what ada has not attested", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const frame = yield* list.plainFrame;
					assert.include(frame, "Decision");
					assert.include(frame, "Module");
					assert.include(frame, "decisions/a  draft");
					assert.include(frame, "decisions/b  stable");
					assert.include(frame, "modules/m  stable  1 other attestation(s)");
					assert.notInclude(frame, "decisions/c");
					yield* list.press("escape");
					yield* Fiber.join(fiber).pipe(Effect.exit);
				}),
			),
		),
	);

	it.effect("space + enter + confirm resolves exactly the chosen ids; promote defaults on with drafts", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					yield* list.press("space", "down", "down", "space", "enter");
					const confirm = yield* session.next({ contains: "Attest 2 concept(s) as human:ada?" });
					assert.include(yield* confirm.plainFrame, "promote 1 draft(s) to stable");
					yield* confirm.press("enter");
					const picked = yield* Fiber.join(fiber);
					assert.deepStrictEqual(picked, {
						bundles: [{ entry: bundleEntry(root, "kb"), by: "human:ada" as Actor, ids: ["decisions/a", "modules/m"] }],
						promote: true,
					});
					assert.strictEqual(yield* session.mounts, 2);
				}),
			),
		),
	);

	it.effect("promote toggled off reports promote false; no drafts selected shows no toggle", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const first = yield* start(root);
					const list = yield* first.session.next({ contains: "Attest which concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* first.session.next({ contains: "promote 1 draft(s)" });
					yield* confirm.press("down", "space", "enter");
					assert.strictEqual((yield* Fiber.join(first.fiber))?.promote, false);
				}),
			),
		),
	);

	it.effect("selecting only stable concepts offers no promote toggle", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					yield* list.press("down", "space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s)" });
					assert.notInclude(yield* confirm.plainFrame, "promote");
					yield* confirm.press("enter");
					assert.deepStrictEqual((yield* Fiber.join(fiber))?.promote, false);
				}),
			),
		),
	);

	it.effect("an empty submit prints one line, mounts no confirm and resolves undefined", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					yield* list.press("enter");
					assert.isUndefined(yield* Fiber.join(fiber));
					assert.strictEqual(yield* session.mounts, 1);
					assert.strictEqual(yield* session.stdout, "nothing selected; nothing written\n");
				}),
			),
		),
	);

	it.effect("the picker prints the left-out line before the list, with `at` before the stamp (#470)", () =>
		withBundle(
			[
				...FILES,
				[
					"decisions/late.md",
					"---\ntype: Decision\ntitle: Late\ngenerated:\n  by: process:sync\n  at: 2026-09-20T00:00:00Z\n---\n\n# Late\n",
				],
			],
			(root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* start(root, true, DateTime.makeUnsafe("2026-09-19T00:00:00Z"));
						const list = yield* session.next({ contains: "Attest which concepts?" });
						assert.notInclude(yield* list.plainFrame, "decisions/late");
						yield* list.press("enter");
						assert.isUndefined(yield* Fiber.join(fiber));
						assert.strictEqual(
							yield* session.stdout,
							"left out decisions/late: generated.at 2026-09-20T00:00:00Z is later than now, so no verification made now would count; run okfit sync, which re-stamps it to now (commit any edits to it first), then verify it again\nnothing selected; nothing written\n",
						);
					}),
				),
		),
	);

	it.effect("with `at` after the stamp the row is listed and no left-out line is printed (#470)", () =>
		withBundle(
			[
				...FILES,
				[
					"decisions/late.md",
					"---\ntype: Decision\ntitle: Late\ngenerated:\n  by: process:sync\n  at: 2026-09-20T00:00:00Z\n---\n\n# Late\n",
				],
			],
			(root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* start(root, true, DateTime.makeUnsafe("2026-09-21T00:00:00Z"));
						const list = yield* session.next({ contains: "Attest which concepts?" });
						assert.include(yield* list.plainFrame, "decisions/late");
						yield* list.press("enter");
						yield* Fiber.join(fiber);
						assert.notInclude(yield* session.stdout, "left out");
					}),
				),
		),
	);

	it.effect("when every row is left out it prints the left-out line then a true empty line (#470)", () =>
		withBundle(
			[
				[
					"decisions/late.md",
					"---\ntype: Decision\ntitle: Late\ngenerated:\n  by: process:sync\n  at: 2026-09-20T00:00:00Z\n---\n\n# Late\n",
				],
			],
			(root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* start(root, true, DateTime.makeUnsafe("2026-09-19T00:00:00Z"));
						assert.isUndefined(yield* Fiber.join(fiber));
						assert.strictEqual(yield* session.mounts, 0);
						assert.strictEqual(
							yield* session.stdout,
							"left out decisions/late: generated.at 2026-09-20T00:00:00Z is later than now, so no verification made now would count; run okfit sync, which re-stamps it to now (commit any edits to it first), then verify it again\nnothing to verify now: every candidate was left out, for the reason on its line above\n",
						);
					}),
				),
		),
	);

	it.effect("confirming no fails Cancelled(escape)", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s)" });
					yield* confirm.press({ char: "n" }, "enter");
					const exit = yield* Fiber.await(fiber);
					assert.isTrue(Exit.isFailure(exit));
					assert.deepStrictEqual(CliUiTest.cancelReason(exit), Option.some("escape"));
				}),
			),
		),
	);

	it.effect("Esc on the list cancels and leaves every file as it was", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const before = yield* Effect.forEach(FILES, ([name]) => read(root, name));
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					yield* list.press("space", "escape");
					const exit = yield* Fiber.await(fiber);
					assert.isTrue(Exit.isFailure(exit));
					assert.deepStrictEqual(CliUiTest.cancelReason(exit), Option.some("escape"));
					assert.deepStrictEqual(yield* Effect.forEach(FILES, ([name]) => read(root, name)), before);
				}),
			),
		),
	);

	it.effect("prints a single line and mounts nothing when ada has attested everything", () =>
		withBundle([["decisions/c.md", FILES[2]?.[1] ?? ""]], (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					assert.isUndefined(yield* Fiber.join(fiber));
					assert.strictEqual(yield* session.mounts, 0);
					assert.strictEqual(
						yield* session.stdout,
						"nothing to verify: every require_verified concept is already attested by human:ada\n",
					);
				}),
			),
		),
	);

	it.effect("a non-interactive session fails NotInteractive and writes nothing", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root, false);
					const exit = yield* Fiber.await(fiber);
					assert.isTrue(Exit.isFailure(exit));
					assert.strictEqual(yield* session.mounts, 0);
				}),
			),
		),
	);

	it.effect("the picked ids drive runVerifyIds: promote settles the draft, off keeps it", () =>
		withBundle(FILES, (root) =>
			Effect.gen(function* () {
				const base = { ...options(root), entry: entryOf(root), at: AT, ids: ["decisions/a", "decisions/b"] };
				yield* runVerifyIds({ ...base, dryRun: true, promote: true }).pipe(Effect.provide(platform));
				assert.notInclude(yield* read(root, "decisions/a.md"), "human:ada");
				yield* runVerifyIds({ ...base, dryRun: false, promote: false }).pipe(Effect.provide(platform));
				const kept = yield* read(root, "decisions/a.md");
				assert.include(kept, "status: draft");
				assert.include(kept, "human:ada");
				yield* runVerifyIds({ ...base, dryRun: false, promote: true }).pipe(Effect.provide(platform));
				assert.include(yield* read(root, "decisions/a.md"), "status: stable");
			}),
		),
	);

	it.effect(
		"with no drifted row and nothing pinned the list is the kit's own MultiSelect screen, frame for frame",
		() => {
			// Fourteen rows (more than the stock screen's ten), two types, and rows with no detail at all.
			const files: ReadonlyArray<readonly [string, string]> = [
				...Array.from({ length: 9 }, (_, i): readonly [string, string] => [
					`decisions/d${i}.md`,
					`---\ntype: Decision\n---\n\n# D${i}\n`,
				]),
				...Array.from({ length: 5 }, (_, i): readonly [string, string] => [
					`modules/m${i}.md`,
					`---\ntype: Module\ntitle: M${i}\ndescription: about ${i}\n---\n\n# M${i}\n`,
				]),
			];
			return withBundle(files, (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const entries = [bundleEntry(root, "kb")];
						const size = { columns: 100, rows: 30 };
						const keys = ["down", "down", "end", "up", "home"] as const;
						/** The first frame, then the frame after each key, of whatever `open` mounts. */
						const framesOf = <A, E, R>(open: Effect.Effect<A, E, R>) =>
							Effect.scoped(
								Effect.gen(function* () {
									const session = yield* CliUiTest.session(size);
									const fiber = yield* Effect.forkScoped(open.pipe(Effect.provide(session.layer)));
									const screen = yield* session.next({ contains: "Attest which concepts?" });
									const frames = [yield* screen.plainFrame];
									for (const key of keys) {
										yield* screen.press(key);
										frames.push(yield* screen.plainFrame);
									}
									yield* screen.press("escape");
									yield* Fiber.join(fiber).pipe(Effect.exit);
									return frames;
								}),
							);
						const mine = yield* framesOf(
							pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(Effect.provide(platform)),
						);
						// What the stock screen draws over the very sections the picker builds.
						const plan = yield* planVerifySet({
							entries,
							candidates: "unverified",
							dryRun: false,
						}).pipe(Effect.provide(platform));
						const ready = plan.bundles.flatMap((bundle) => (bundle._tag === "Ready" ? [bundle] : []));
						const stock = yield* framesOf(
							CliUi.prompt(MultiSelect.screen({ message: "Attest which concepts?", sections: pickerSections(ready) })),
						);
						assert.deepStrictEqual(mine, stock);
						// More rows than the stock screen's ten, so the comparison would catch a taller list.
						assert.isBelow((mine[0] ?? "").split("\n").filter((line) => line.includes("/")).length, 14);
					}),
				),
			);
		},
	);

	it.effect("an unbound drifted row previews why there is no baseline, without reading git history", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					// `platform`'s Git fakes identity only: a history read would die, so this proves none happens.
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					assert.include(yield* list.plainFrame, "not drifted");
					yield* list.press("down", "down");
					const frame = yield* list.plainFrame;
					assert.include(frame, "modules/m  stable  1 other attestation(s)  drifted");
					assert.include(frame, "no baseline to compare: no integrity binding records what was verified");
					yield* list.press("escape");
					yield* Fiber.join(fiber).pipe(Effect.exit);
				}),
			),
		),
	);

	describe("with a drifted concept: the diff preview screen", () => {
		it.effect("moving the highlight changes the preview; submit resolves as the stock picker does", () =>
			withDriftedRepoBundle((root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* startInRepo(root, { columns: 140, rows: 30 });
						const screen = yield* session.next({ contains: "Attest which concepts?" });
						const first = yield* screen.plainFrame;
						// decisions/a is highlighted first: never verified, so nothing to diff.
						assert.include(first, "decisions/a  draft");
						assert.include(first, "decisions/c  stable  drifted");
						assert.include(first, "not drifted");
						assert.notInclude(first, "@@");
						yield* screen.press("down", "down");
						const drifted = yield* screen.plainFrame;
						assert.include(drifted, "changed since");
						assert.include(drifted, "@@");
						assert.include(drifted, `+${DRIFT_EDIT}`);
						assert.notInclude(drifted, "not drifted");
						// Back up one row: the preview follows the highlight.
						yield* screen.press("up");
						assert.notInclude(yield* screen.plainFrame, "@@");
						yield* screen.press("down", "space", "enter");
						const confirm = yield* session.next({ contains: "Attest 1 concept(s) as human:ada?" });
						assert.notInclude(yield* confirm.plainFrame, "promote");
						yield* confirm.press("enter");
						assert.deepStrictEqual(yield* Fiber.join(fiber), {
							bundles: [{ entry: bundleEntry(root, "kb"), by: "human:ada" as Actor, ids: ["decisions/c"] }],
							promote: false,
						});
					}),
				),
			),
		);

		it.effect("a narrow terminal stacks the preview below the list; a section toggle and a draft still promote", () =>
			withDriftedRepoBundle((root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* startInRepo(root, { columns: 60, rows: 30 });
						const screen = yield* session.next({ contains: "Attest which concepts?" });
						yield* screen.press("down", "down");
						const lines = (yield* screen.plainFrame).split("\n");
						const row = lines.findIndex((line) => line.includes("decisions/c  stable  drifted"));
						const hunk = lines.findIndex((line) => line.includes("@@"));
						assert.isAbove(row, -1);
						assert.isAbove(hunk, row);
						// The preview is below the list, not beside the row.
						assert.notInclude(lines[row], "@@");
						yield* screen.press({ char: "a" }, "enter");
						const confirm = yield* session.next({ contains: "Attest 3 concept(s) as human:ada?" });
						assert.include(yield* confirm.plainFrame, "promote 1 draft(s) to stable");
						yield* confirm.press("enter");
						assert.deepStrictEqual(yield* Fiber.join(fiber), {
							bundles: [
								{
									entry: bundleEntry(root, "kb"),
									by: "human:ada" as Actor,
									ids: ["decisions/a", "decisions/b", "decisions/c"],
								},
							],
							promote: true,
						});
					}),
				),
			),
		);

		it.effect("q cancels the preview screen with escape", () =>
			withDriftedRepoBundle((root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* startInRepo(root, { columns: 140, rows: 30 });
						const screen = yield* session.next({ contains: "Attest which concepts?" });
						yield* screen.press({ char: "q" });
						const exit = yield* Fiber.await(fiber);
						assert.isTrue(Exit.isFailure(exit));
						assert.deepStrictEqual(CliUiTest.cancelReason(exit), Option.some("escape"));
					}),
				),
			),
		);

		it.effect("serves a custom source too (stale --verify): its title over the same preview", () =>
			withDriftedRepoBundle((root) =>
				Effect.scoped(
					Effect.gen(function* () {
						// The stale set is empty here, so add a stale_after to the drifted concept.
						const file = `${root}/decisions/c.md`;
						const text = yield* read(root, "decisions/c.md");
						yield* Effect.promise(() =>
							writeFile(file, text.replace("title: Gamma\n", "title: Gamma\nstale_after: 2026-01-01T00:00:00Z\n")),
						);
						const { session, fiber } = yield* startInRepo(root, { columns: 140, rows: 30 }, "stale");
						const screen = yield* session.next({ contains: "Re-verify which stale concepts?" });
						const frame = yield* screen.plainFrame;
						assert.include(frame, "decisions/c  stable  drifted  stale");
						assert.include(frame, "@@");
						yield* screen.press("escape");
						yield* Fiber.join(fiber).pipe(Effect.exit);
					}),
				),
			),
		);
	});
});

type Ready = Extract<VerifyBundlePlan, { readonly _tag: "Ready" }>;
type Refused = Extract<VerifyBundlePlan, { readonly _tag: "Refused" }>;

const candidate = (id: string, over: Partial<Ready["candidates"][number]> = {}): Ready["candidates"][number] => ({
	id,
	type: "Decision",
	status: "stable",
	title: null,
	description: null,
	otherAttestations: 0,
	integrity: "none",
	cited: "none",
	stale: false,
	path: `/b/${id}.md`,
	boundAt: null,
	source: "",
	...over,
});

const ready = (entry: BundleEntry, candidates: Ready["candidates"], by = "human:ada"): Ready => ({
	_tag: "Ready",
	entry,
	by: by as Ready["by"],
	candidates,
	leftOut: [],
});

const refused = (
	entry: BundleEntry,
	reason: Refused["reason"],
	message: string,
	over: Partial<Refused> = {},
): Refused => ({ _tag: "Refused", entry, reason, message, exitCode: 3, ...over });

/** Runs `pickConcepts` over a hand-built plan on a fresh interactive session. */
const startPlan = (
	bundles: ReadonlyArray<VerifyBundlePlan>,
	entries: ReadonlyArray<BundleEntry>,
	size: { readonly columns: number; readonly rows: number } = { columns: 100, rows: 40 },
) =>
	Effect.gen(function* () {
		const session = yield* CliUiTest.session(size);
		const fiber = yield* Effect.forkScoped(
			pickConcepts(
				{ set: setOf(entries) },
				{ plan: Effect.succeed({ bundles }), empty: (by) => `nothing for ${by}`, message: "Attest which concepts?" },
			).pipe(Effect.provide(session.layer), Effect.provide(platform)),
		);
		return { session, fiber };
	});

/** The lines of a frame that start with the highlight arrow. */
const highlighted = (frame: string): ReadonlyArray<string> => frame.split("\n").filter((line) => line.startsWith("→ "));

describe("refusalLine", () => {
	const entry = bundleEntry("/work/vendor", "vendor");
	const set = setOf([entry]);

	it.effect("says read-only with how many it would have offered, or without a count", () =>
		Effect.sync(() => {
			assert.strictEqual(
				refusalLine(set, refused(entry, "read-only", "x", { exitCode: 0, pending: 4 })),
				"bundle vendor (vendor)  read-only, 4 need verifying",
			);
			assert.strictEqual(
				refusalLine(set, refused(entry, "read-only", "x", { exitCode: 0 })),
				"bundle vendor (vendor)  read-only",
			);
		}),
	);

	it.effect("says cannot verify with the plan's message for every other reason", () =>
		Effect.sync(() => {
			for (const reason of ["no-identity", "actor-not-allowed", "unreadable"] as const) {
				assert.strictEqual(
					refusalLine(set, refused(entry, reason, "your identity is not allowed")),
					"bundle vendor (vendor)  cannot verify: your identity is not allowed",
				);
			}
		}),
	);
});

describe("pickerSections", () => {
	it.effect("builds today's sections for a one-bundle plan, scoped to the bundle by the section's id", () =>
		Effect.gen(function* () {
			const entry = bundleEntry("/work/a", "a");
			const sections = pickerSections([
				ready(entry, [
					candidate("decisions/a", { status: "draft", title: "Alpha", description: "first choice" }),
					candidate("modules/m", { type: "Module", otherAttestations: 1 }),
					candidate("decisions/b"),
				]),
			]);
			assert.deepStrictEqual(
				sections.map((section) => [section.title, section.items.map((item) => [item.label, item.detail])]),
				[
					[
						"Decision",
						[
							["decisions/a  draft", "Alpha — first choice"],
							["decisions/b  stable", undefined],
						],
					],
					["Module", [["modules/m  stable  1 other attestation(s)", undefined]]],
				],
			);
			assert.deepStrictEqual(sections[0]?.items[0]?.value, { bundle: 0, id: "decisions/a" });
			// The row's key is the concept id: the section's `id` (the bundle's name) is what scopes it.
			assert.strictEqual(sections[0]?.items[0]?.key, "decisions/a");
			assert.deepStrictEqual(
				sections.map((section) => [section.id, section.group]),
				[
					["a", undefined],
					["a", undefined],
				],
			);
		}),
	);

	it.effect("gives one id in two bundles two scopes, and names each section's bundle as its group when asked", () =>
		Effect.gen(function* () {
			const a = bundleEntry("/work/a", "a");
			const b = bundleEntry("/work/b", "b");
			const sections = pickerSections([ready(a, [candidate("x")]), ready(b, [candidate("x")])], ["HA", "HB"]);
			assert.deepStrictEqual(
				sections.map((section) => [section.group, section.title]),
				[
					["HA", "Decision"],
					["HB", "Decision"],
				],
			);
			// The two rows share a key and differ in scope: the kit keeps them apart.
			const keys = sections.flatMap((section) => section.items.map((item) => item.key));
			assert.deepStrictEqual(keys, ["x", "x"]);
			assert.deepStrictEqual(
				sections.map((section) => section.id),
				["a", "b"],
			);
		}),
	);
});

describe("pickConcepts over several bundles", () => {
	it.effect("groups the rows under a heading per bundle and pins a refused bundle's line under the list", () =>
		withBundles([FILES, FILES, FILES], ([a, b, c]) =>
			Effect.scoped(
				Effect.gen(function* () {
					const entries = [
						bundleEntry(a as string, "okf"),
						bundleEntry(b as string, "team"),
						bundleEntry(c as string, "vendor", "read"),
					];
					const session = yield* CliUiTest.session({ columns: 100, rows: 40 });
					const fiber = yield* Effect.forkScoped(
						pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(
							Effect.provide(session.layer),
							Effect.provide(platform),
						),
					);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const lines = (yield* list.plainFrame).split("\n");
					const at = (needle: string) => lines.findIndex((line) => line.includes(needle));
					const okfDecision = at("bundle okf (");
					const teamDecision = at("bundle team (");
					assert.isAbove(okfDecision, -1);
					assert.isAbove(teamDecision, okfDecision);
					// The kit draws the bundle's heading once, and each type's title indented under it.
					assert.include(lines[okfDecision] ?? "", "(verifying as human:ada)");
					assert.strictEqual(lines[okfDecision + 1], "  Decision");
					assert.strictEqual(lines.filter((line) => line.includes("bundle okf (")).length, 1);
					// The refused bundle is one line with its reason and the count, below every group.
					const refusal = at("read-only, 3 need verifying");
					assert.include(lines[refusal] ?? "", "bundle vendor (");
					assert.isAbove(refusal, teamDecision);
					assert.notInclude(lines.join("\n"), "bundle vendor (okfit-picker-undefined");
					yield* list.press("escape");
					yield* Fiber.join(fiber).pipe(Effect.exit);
				}),
			),
		),
	);

	it.effect("a refused bundle's line cannot be focused: the focus runs over rows only, to both ends", () =>
		withBundles([FILES, FILES, FILES], ([a, b, c]) =>
			Effect.scoped(
				Effect.gen(function* () {
					const entries = [
						bundleEntry(a as string, "okf"),
						bundleEntry(b as string, "team"),
						bundleEntry(c as string, "vendor", "read"),
					];
					const session = yield* CliUiTest.session({ columns: 100, rows: 40 });
					const fiber = yield* Effect.forkScoped(
						pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(
							Effect.provide(session.layer),
							Effect.provide(platform),
						),
					);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const seen: Array<string> = [];
					for (let step = 0; step < 12; step++) {
						const [line, ...extra] = highlighted(yield* list.plainFrame);
						assert.strictEqual(extra.length, 0);
						seen.push(line ?? "");
						yield* list.press("down");
					}
					// Six rows (two bundles of three); the cursor stops at the last row and never reaches a heading.
					assert.isTrue(seen.every((line) => /decisions\/|modules\//.test(line)));
					assert.include(seen[5] ?? "", "modules/m");
					assert.strictEqual(seen[11], seen[5]);
					yield* list.press("home");
					assert.include(highlighted(yield* list.plainFrame)[0] ?? "", "decisions/a");
					yield* list.press("end", "space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s) in 1 bundle(s)?" });
					yield* confirm.press("enter");
					const picked = yield* Fiber.join(fiber);
					assert.deepStrictEqual(
						picked?.bundles.map((bundle) => [bundle.entry.name, bundle.ids]),
						[["team", ["modules/m"]]],
					);
				}),
			),
		),
	);

	it.effect(
		"the same id in two bundles is two rows: selecting one leaves the other, and each pick names its bundle",
		() =>
			withBundles([FILES, FILES], ([a, b]) =>
				Effect.scoped(
					Effect.gen(function* () {
						const entries = [bundleEntry(a as string, "okf"), bundleEntry(b as string, "team")];
						const run = (keys: ReadonlyArray<"space" | "down">) =>
							Effect.gen(function* () {
								const session = yield* CliUiTest.session({ columns: 100, rows: 40 });
								const fiber = yield* Effect.forkScoped(
									pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(
										Effect.provide(session.layer),
										Effect.provide(platform),
									),
								);
								const list = yield* session.next({ contains: "Attest which concepts?" });
								// Rows: okf decisions/a, b, modules/m, then team decisions/a, b, modules/m.
								yield* list.press(...keys, "enter");
								const confirm = yield* session.next({ contains: "concept(s)" });
								// The per-bundle summary is the confirm screen's detail, not a line printed before it.
								assert.include(yield* confirm.plainFrame, "concept(s) as human:ada");
								assert.notInclude(yield* session.stdout, "concept(s) as human:ada");
								yield* confirm.press("enter");
								return yield* Fiber.join(fiber);
							});
						const one = yield* run(["space"]);
						assert.deepStrictEqual(
							one?.bundles.map((bundle) => [bundle.entry.name, bundle.ids]),
							[["okf", ["decisions/a"]]],
						);
						const both = yield* run(["space", "down", "down", "down", "space"]);
						assert.deepStrictEqual(
							both?.bundles.map((bundle) => [bundle.entry.name, bundle.ids]),
							[
								["okf", ["decisions/a"]],
								["team", ["decisions/a"]],
							],
						);
						assert.strictEqual(both?.promote, true);
					}),
				),
			),
	);

	it.effect("every bundle refused: no screen mounts, each refusal prints on stderr and the result is undefined", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const a = bundleEntry("/work/a", "a", "read");
				const b = bundleEntry("/work/b", "b");
				const { session, fiber } = yield* startPlan(
					[
						refused(a, "read-only", "read-only", { exitCode: 0, pending: 2 }),
						refused(b, "actor-not-allowed", "your identity is not allowed"),
					],
					[a, b],
				);
				assert.isUndefined(yield* Fiber.join(fiber));
				assert.strictEqual(yield* session.mounts, 0);
				assert.strictEqual(yield* session.stdout, "");
				assert.strictEqual(
					yield* session.stderr,
					"bundle a (a)  read-only, 2 need verifying\nbundle b (b)  cannot verify: your identity is not allowed\n",
				);
			}),
		),
	);

	it.effect("no candidates anywhere: one empty line per Ready bundle under its heading, the refusal on stderr", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const a = bundleEntry("/work/a", "a");
				const b = bundleEntry("/work/b", "b");
				const c = bundleEntry("/work/c", "c");
				const { session, fiber } = yield* startPlan(
					[ready(a, []), ready(b, [], "human:bob"), refused(c, "unreadable", "cannot read it")],
					[a, b, c],
				);
				assert.isUndefined(yield* Fiber.join(fiber));
				assert.strictEqual(yield* session.mounts, 0);
				assert.strictEqual(
					yield* session.stdout,
					"bundle a (a)\nnothing for human:ada\nbundle b (b)\nnothing for human:bob\n",
				);
				assert.strictEqual(yield* session.stderr, "bundle c (c)  cannot verify: cannot read it\n");
			}),
		),
	);

	it.effect(
		"a Ready bundle with nothing to offer beside one that offers rows is a pinned line, not a heading with rows",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const a = bundleEntry("/work/a", "a");
					const b = bundleEntry("/work/b", "b");
					const { session, fiber } = yield* startPlan([ready(a, []), ready(b, [candidate("x")])], [a, b]);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const frame = yield* list.plainFrame;
					assert.include(frame, "bundle a (a)  (verifying as human:ada): nothing to verify");
					assert.include(frame, "bundle b (b)  (verifying as human:ada)");
					assert.notInclude(frame, "bundle a (a)  (verifying as human:ada)\n");
					assert.strictEqual(highlighted(frame).length, 1);
					yield* list.press("escape");
					yield* Fiber.join(fiber).pipe(Effect.exit);
				}),
			),
	);

	it.effect("a hostile bundle name, title, id and refusal message stay on one line each and inject no line", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const evil = bundleEntry("/work/evil", HOSTILE);
				const gone = bundleEntry("/work/gone", HOSTILE, "read");
				const good = bundleEntry("/work/good", "good");
				const { session, fiber } = yield* startPlan(
					[
						ready(evil, [candidate(HOSTILE, { title: HOSTILE, description: HOSTILE })], HOSTILE),
						refused(gone, "unreadable", "refusal text"),
						ready(good, [candidate("ok")]),
					],
					[evil, gone, good],
					{ columns: 200, rows: 40 },
				);
				const list = yield* session.next({ contains: "Attest which concepts?" });
				const raw = yield* list.rawFrame;
				const frame = yield* list.plainFrame;
				// Nothing of the hostile text survives as a control; the visible words stay on their own line.
				assert.isTrue(frame.split("\n").every(isCleanLine));
				assert.notInclude(raw, String.fromCodePoint(0x202e));
				assert.notInclude(frame, "[31m");
				assert.isFalse(frame.split("\n").some((line) => line.startsWith("forged") || line.startsWith("second")));
				assert.isTrue(frame.split("\n").some((line) => line.includes("evil") && line.includes("forged")));
				yield* list.press("space", "enter");
				const confirm = yield* session.next({ contains: "concept(s)" });
				// The summary lines on the confirm screen are one clean line each too, and nothing was printed before it.
				const written = (yield* confirm.plainFrame).split("\n");
				assert.isTrue(written.every(isCleanLine));
				assert.isTrue(written.some((line) => line.includes("evil") && line.includes("forged")));
				assert.strictEqual(yield* session.stdout, "");
				yield* confirm.press("escape");
				yield* Fiber.join(fiber).pipe(Effect.exit);
			}),
		),
	);

	it.effect("a hostile name in a plan with no screen prints one clean line on stdout and stderr", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const evil = bundleEntry("/work/evil", HOSTILE);
				const gone = bundleEntry("/work/gone", HOSTILE, "read");
				const other = bundleEntry("/work/other", "other");
				const { session, fiber } = yield* startPlan(
					[ready(evil, []), ready(other, []), refused(gone, "unreadable", "refusal text")],
					[evil, gone, other],
				);
				assert.isUndefined(yield* Fiber.join(fiber));
				const lines = [...(yield* session.stdout).split("\n"), ...(yield* session.stderr).split("\n")];
				assert.isTrue(lines.every(isCleanLine));
				assert.isFalse(lines.some((line) => line.startsWith("forged") || line.startsWith("second")));
			}),
		),
	);

	it.effect(
		"a long list scrolls, and the focus skips every heading in both directions, first and last rows included",
		() =>
			withBundles(
				[
					Array.from({ length: 6 }, (_, i): readonly [string, string] => [
						`decisions/a${i}.md`,
						`---\ntype: Decision\ntitle: A${i}\n---\n\n# A${i}\n`,
					]),
					Array.from({ length: 6 }, (_, i): readonly [string, string] => [
						`modules/b${i}.md`,
						`---\ntype: Module\ntitle: B${i}\n---\n\n# B${i}\n`,
					]),
				],
				([a, b]) =>
					Effect.scoped(
						Effect.gen(function* () {
							const entries = [bundleEntry(a as string, "okf"), bundleEntry(b as string, "team")];
							const session = yield* CliUiTest.session({ columns: 100, rows: 12 });
							const fiber = yield* Effect.forkScoped(
								pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(
									Effect.provide(session.layer),
									Effect.provide(platform),
								),
							);
							const list = yield* session.next({ contains: "Attest which concepts?" });
							const rows = (frame: string) =>
								frame.split("\n").filter((line) => /decisions\/a|modules\/b/.test(line)).length;
							// Twelve rows do not fit in twelve terminal lines: the list scrolls.
							assert.isBelow(rows(yield* list.plainFrame), 12);
							const down: Array<string> = [];
							for (let step = 0; step < 14; step++) {
								const [line, ...extra] = highlighted(yield* list.plainFrame);
								assert.strictEqual(extra.length, 0);
								assert.match(line ?? "", /decisions\/a\d|modules\/b\d/);
								down.push(
									(line ?? "")
										.slice(2)
										.split(" ")
										.filter((word) => word.includes("/"))[0] ?? "",
								);
								yield* list.press("down");
							}
							assert.strictEqual(down[0], "decisions/a0");
							assert.strictEqual(down[11], "modules/b5");
							assert.strictEqual(down[13], "modules/b5");
							// Back up over the bundle boundary: the row before modules/b0 is decisions/a5, never a heading.
							const up: Array<string> = [];
							for (let step = 0; step < 14; step++) {
								const [line] = highlighted(yield* list.plainFrame);
								assert.match(line ?? "", /decisions\/a\d|modules\/b\d/);
								up.push(
									(line ?? "")
										.slice(2)
										.split(" ")
										.filter((word) => word.includes("/"))[0] ?? "",
								);
								yield* list.press("up");
							}
							assert.strictEqual(up[5], "modules/b0");
							assert.strictEqual(up[6], "decisions/a5");
							assert.strictEqual(up[11], "decisions/a0");
							assert.strictEqual(up[13], "decisions/a0");
							yield* list.press("escape");
							yield* Fiber.join(fiber).pipe(Effect.exit);
						}),
					),
			),
	);
});

const read_ = (file: string) => readFile(file, "utf8");

describe("pickConcepts: footer, small terminals and hostile diffs", () => {
	const hiddenPlan = (rows: number) =>
		Effect.gen(function* () {
			const empty = bundleEntry("/work/empty", "empty");
			const offer = bundleEntry("/work/offer", "offer");
			const noId = bundleEntry("/work/noid", "noid");
			const denied = bundleEntry("/work/denied", "denied");
			const entries = [empty, offer, noId, denied];
			return yield* startPlan(
				[
					ready(empty, []),
					ready(offer, [candidate("x")]),
					refused(noId, "no-identity", "no git identity"),
					refused(denied, "actor-not-allowed", "not in the allow-list"),
				],
				entries,
				{ columns: 100, rows },
			);
		});

	it.effect("pins the refusals before the empty bundle's line, and says on stderr what a short terminal cut", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const { session, fiber } = yield* hiddenPlan(10);
				const list = yield* session.next({ contains: "Attest which concepts?" });
				const frame = yield* list.plainFrame;
				assert.include(frame, "bundle noid (noid)  cannot verify: no git identity");
				// Three lines do not fit in two: the first refusal and a count of the rest.
				assert.notInclude(frame, "bundle denied");
				assert.notInclude(frame, "nothing to verify");
				assert.include(frame, "2 more not shown");
				yield* list.press("escape");
				const exit = yield* Fiber.await(fiber);
				assert.isTrue(Exit.isFailure(exit));
				// The cancelled run still tells the person what was never on screen: the cut refusal, not the one drawn.
				assert.strictEqual(yield* session.stderr, "bundle denied (denied)  cannot verify: not in the allow-list\n");
			}),
		),
	);

	it.effect("says the same on stderr when the cut list is confirmed", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const { session, fiber } = yield* hiddenPlan(10);
				const list = yield* session.next({ contains: "Attest which concepts?" });
				yield* list.press("space", "enter");
				const confirm = yield* session.next({ contains: "concept(s)" });
				yield* confirm.press("enter");
				assert.isDefined(yield* Fiber.join(fiber));
				assert.strictEqual(yield* session.stderr, "bundle denied (denied)  cannot verify: not in the allow-list\n");
			}),
		),
	);

	it.effect("draws every pinned line, refusals first, when the terminal is tall enough, and prints nothing cut", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const { session, fiber } = yield* hiddenPlan(30);
				const list = yield* session.next({ contains: "Attest which concepts?" });
				const lines = (yield* list.plainFrame).split("\n");
				const at = (needle: string) => lines.findIndex((line) => line.includes(needle));
				assert.isAbove(at("bundle noid"), -1);
				assert.isAbove(at("bundle denied"), at("bundle noid"));
				assert.isAbove(at("bundle empty (empty)  (verifying as human:ada): nothing to verify"), at("bundle denied"));
				yield* list.press("escape");
				yield* Fiber.await(fiber);
				assert.strictEqual(yield* session.stderr, "");
			}),
		),
	);

	// The kit decides how many footer lines it draws and says so through `onFooterDrawn`; `MultiSelect.footerFit` is its
	// own rule as a function, used here only to predict the frame. What the picker prints is checked against the frame.
	it.effect("the footer lines drawn follow the kit's footerFit at every height, and the picker prints the rest", () =>
		Effect.gen(function* () {
			const names = ["r1", "r2", "r3", "r4", "r5", "r6"];
			let cut = 0;
			for (let rows = 5; rows <= 40; rows++) {
				yield* Effect.scoped(
					Effect.gen(function* () {
						const offer = bundleEntry("/work/offer", "offer");
						const denied = names.map((name) => bundleEntry(`/work/${name}`, name));
						const { session, fiber } = yield* startPlan(
							[
								ready(offer, [candidate("x")]),
								...denied.map((entry) => refused(entry, "no-identity", "no git identity")),
							],
							[offer, ...denied],
							{ columns: 100, rows },
						);
						const list = yield* session.next({ contains: "Attest which concepts?" });
						const frame = (yield* list.plainFrame).split("\n");
						// `useTerminalSize` reports one row fewer than the terminal has.
						const { shown, more } = MultiSelect.footerFit(names.length, rows - 1);
						const drawn = names.filter((name) => frame.some((line) => line.includes(`bundle ${name} (${name})`)));
						assert.deepStrictEqual(drawn, names.slice(0, shown), `${rows} rows`);
						assert.strictEqual(
							frame.some((line) => line.includes(`${more} more not shown`)),
							more > 0,
							`${rows} rows`,
						);
						yield* list.press("escape");
						yield* Fiber.await(fiber);
						const printed = (yield* session.stderr).split("\n").filter((line) => line !== "");
						assert.deepStrictEqual(
							printed,
							names.slice(shown).map((name) => `bundle ${name} (${name})  cannot verify: no git identity`),
							`${rows} rows`,
						);
						if (more > 0) cut++;
					}),
				);
			}
			// Control: the rule is not a constant. Short terminals cut and tall ones do not.
			assert.isAbove(cut, 0);
			assert.isBelow(cut, 36);
		}),
	);

	it.effect("a prompt that closes before its first frame prints every refusal, once", () =>
		Effect.scoped(
			Effect.gen(function* () {
				// A session that cannot mount fails `NotInteractive` before any frame: `onFooterDrawn` never fires.
				const offer = bundleEntry("/work/offer", "offer");
				const denied = bundleEntry("/work/denied", "denied");
				const session = yield* CliUiTest.session({ interactive: false, columns: 100, rows: 40 });
				const exit = yield* pickConcepts(
					{ set: setOf([offer, denied]) },
					{
						plan: Effect.succeed({
							bundles: [ready(offer, [candidate("x")]), refused(denied, "no-identity", "no git identity")],
						}),
						empty: (by) => `nothing for ${by}`,
						message: "Attest which concepts?",
					},
				).pipe(Effect.provide(session.layer), Effect.provide(platform), Effect.exit);
				assert.isTrue(Exit.isFailure(exit));
				assert.strictEqual(yield* session.mounts, 0);
				assert.strictEqual(yield* session.stderr, "bundle denied (denied)  cannot verify: no git identity\n");
			}),
		),
	);

	it.effect("at every height each refusal is drawn or printed on stderr, exactly once", () =>
		Effect.gen(function* () {
			const names = ["r1", "r2", "r3", "r4", "r5"];
			for (const rows of [6, 8, 10, 12, 16, 20, 24, 40]) {
				yield* Effect.scoped(
					Effect.gen(function* () {
						const offer = bundleEntry("/work/offer", "offer");
						const denied = names.map((name) => bundleEntry(`/work/${name}`, name));
						const { session, fiber } = yield* startPlan(
							[
								ready(offer, [candidate("x")]),
								...denied.map((entry) => refused(entry, "no-identity", "no git identity")),
							],
							[offer, ...denied],
							{ columns: 100, rows },
						);
						const list = yield* session.next({ contains: "Attest which concepts?" });
						const frame = yield* list.plainFrame;
						yield* list.press("escape");
						yield* Fiber.await(fiber);
						const printed = yield* session.stderr;
						for (const name of names) {
							const inFrame = frame.includes(`bundle ${name} (${name})`);
							const onStderr = printed.includes(`bundle ${name} (${name})`);
							assert.isTrue(inFrame !== onStderr, `${name} at ${rows} rows: drawn ${inFrame}, printed ${onStderr}`);
						}
						// Control: a tall terminal draws all of them and prints none; a short one prints some.
						if (rows === 40) assert.strictEqual(printed, "");
						if (rows === 6) assert.notStrictEqual(printed, "");
					}),
				);
			}
		}),
	);

	it.effect("across several resizes each refusal is drawn or printed exactly once, by the last height", () =>
		Effect.gen(function* () {
			const names = ["r1", "r2", "r3", "r4", "r5"];
			for (const last of [40, 12, 8, 6]) {
				yield* Effect.scoped(
					Effect.gen(function* () {
						const offer = bundleEntry("/work/offer", "offer");
						const denied = names.map((name) => bundleEntry(`/work/${name}`, name));
						const { session, fiber } = yield* startPlan(
							[
								ready(offer, [candidate("x")]),
								...denied.map((entry) => refused(entry, "no-identity", "no git identity")),
							],
							[offer, ...denied],
							{ columns: 100, rows: 30 },
						);
						const list = yield* session.next({ contains: "Attest which concepts?" });
						let frame = "";
						for (const rows of [30, 6, 40, 10, last]) {
							if (rows !== 30) yield* list.resize(100, rows);
							frame = yield* list.plainFrame;
							const { shown } = MultiSelect.footerFit(names.length, rows - 1);
							const drawn = names.filter((name) => frame.includes(`bundle ${name} (${name})`));
							assert.deepStrictEqual(drawn, names.slice(0, shown), `${rows} rows`);
						}
						yield* list.press("escape");
						yield* Fiber.await(fiber);
						const printed = (yield* session.stderr).split("\n").filter((line) => line !== "");
						for (const name of names) {
							const inFrame = frame.includes(`bundle ${name} (${name})`);
							const count = printed.filter((line) => line.startsWith(`bundle ${name} (${name})`)).length;
							assert.strictEqual(count, inFrame ? 0 : 1, `${name}, last ${last} rows`);
						}
					}),
				);
			}
		}),
	);

	it.effect(
		"a resize while the list is mounted fits the footer to the new height, and the last height decides what prints",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* hiddenPlan(30);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					assert.include(yield* list.plainFrame, "bundle denied");
					yield* list.resize(100, 10);
					const small = yield* list.plainFrame;
					assert.isBelow(small.split("\n").length, 8);
					assert.notInclude(small, "bundle denied");
					assert.strictEqual(highlighted(small).length, 1);
					yield* list.press("escape");
					yield* Fiber.await(fiber);
					assert.strictEqual(yield* session.stderr, "bundle denied (denied)  cannot verify: not in the allow-list\n");
				}),
			),
	);

	/** Six bundles with one row each, picked and submitted: the confirm screen's session, its frame and the fiber. */
	const startConfirm = (names: ReadonlyArray<string>, rows: number) =>
		Effect.gen(function* () {
			const entries = names.map((name) => bundleEntry(`/work/${name}`, name));
			const { session, fiber } = yield* startPlan(
				entries.map((entry) => ready(entry, [candidate("x")])),
				entries,
				{ columns: 100, rows },
			);
			const list = yield* session.next({ contains: "Attest which concepts?" });
			// One row per bundle: pick each, the highlight stepping over the bundle headings.
			yield* list.press(...names.flatMap(() => ["space", "down"] as const), "enter");
			const confirm = yield* session.next({ contains: `concept(s) in ${names.length} bundle(s)?` });
			return { session, fiber, confirm };
		});

	const summaryLine = (name: string) => `bundle ${name} (${name}): 1 concept(s) as human:ada`;

	it.effect("a confirm whose summary a short terminal cuts scrolls it, and yes waits for its last line", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const names = ["b1", "b2", "b3", "b4", "b5", "b6"];
				const { session, fiber, confirm } = yield* startConfirm(names, 8);
				const first = yield* confirm.plainFrame;
				// Control: the summary is cut, so the last bundle's line is not on screen yet.
				assert.include(first, summaryLine("b1"));
				assert.notInclude(first, summaryLine("b6"));
				// A premature yes does nothing, now or later.
				yield* confirm.press({ char: "y" });
				assert.isUndefined(fiber.pollUnsafe());
				// Page to the end: the last line is drawn and yes is available.
				let frame = first;
				for (let page = 0; page < 6 && !frame.includes(summaryLine("b6")); page++) {
					yield* confirm.press({ char: "d" });
					frame = yield* confirm.plainFrame;
				}
				assert.include(frame, summaryLine("b6"));
				yield* confirm.press({ char: "y" }, "enter");
				const picked = yield* Fiber.join(fiber);
				assert.deepStrictEqual(
					picked?.bundles.map((bundle) => bundle.entry.name),
					names,
				);
				// The summary is shown on the screen, never printed after the answer: stderr and stdout stay empty.
				assert.strictEqual(yield* session.stderr, "");
				assert.strictEqual(yield* session.stdout, "");
			}),
		),
	);

	it.effect(
		"enter on a locked confirm answers no and writes nothing; the question is no until the last line is drawn",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const names = ["b1", "b2", "b3", "b4", "b5", "b6"];
					const { session, fiber, confirm } = yield* startConfirm(names, 8);
					// Control: the screen is locked, and says which line must be shown.
					assert.include(yield* confirm.plainFrame, "yes after line 6 is shown");
					yield* confirm.press("enter");
					const exit = yield* Fiber.await(fiber);
					assert.isTrue(Exit.isFailure(exit));
					assert.strictEqual(yield* session.stderr, "");
					assert.strictEqual(yield* session.stdout, "");
				}),
			),
	);

	it.effect("a summary that fits is drawn whole and confirmed at once, at every height that fits it", () =>
		Effect.gen(function* () {
			const names = ["b1", "b2", "b3", "b4", "b5", "b6"];
			let cut = 0;
			for (const rows of [6, 8, 10, 14, 40]) {
				yield* Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber, confirm } = yield* startConfirm(names, rows);
						const frame = yield* confirm.plainFrame;
						const { shown, more } = Confirm.detailFit(names.length, rows - 1);
						if (more === 0) {
							assert.deepStrictEqual(
								names.filter((name) => frame.includes(summaryLine(name))),
								names,
								`${rows} rows`,
							);
							yield* confirm.press("enter");
							const picked = yield* Fiber.join(fiber);
							assert.deepStrictEqual(
								picked?.bundles.map((bundle) => bundle.entry.name),
								names,
							);
						} else {
							cut++;
							assert.isBelow(shown, names.length);
							assert.notInclude(frame, summaryLine("b6"), `${rows} rows`);
							yield* confirm.press("enter");
							assert.isTrue(Exit.isFailure(yield* Fiber.await(fiber)), `${rows} rows`);
						}
						assert.strictEqual(yield* session.stderr, "");
						assert.strictEqual(yield* session.stdout, "");
					}),
				);
			}
			// Control: some heights cut and the tallest does not.
			assert.isAbove(cut, 0);
			assert.isBelow(cut, 5);
		}),
	);

	it.effect("a cancelled confirm prints no summary line: nothing is going to be written", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const names = ["b1", "b2", "b3", "b4", "b5", "b6"];
				const entries = names.map((name) => bundleEntry(`/work/${name}`, name));
				const { session, fiber } = yield* startPlan(
					entries.map((entry) => ready(entry, [candidate("x")])),
					entries,
					{ columns: 100, rows: 8 },
				);
				const list = yield* session.next({ contains: "Attest which concepts?" });
				yield* list.press(...names.flatMap(() => ["space", "down"] as const), "enter");
				const confirm = yield* session.next({ contains: "concept(s) in 6 bundle(s)?" });
				yield* confirm.press({ char: "n" }, "enter");
				assert.isTrue(Exit.isFailure(yield* Fiber.await(fiber)));
				assert.strictEqual(yield* session.stderr, "");
			}),
		),
	);

	it.effect("keeps every frame inside the terminal from four to seven rows, below it from five", () =>
		Effect.gen(function* () {
			for (const rows of [4, 5, 6, 7]) {
				yield* Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* hiddenPlan(rows);
						const list = yield* session.next({ contains: "Attest which concepts?" });
						const frame = (yield* list.plainFrame).split("\n");
						// Four rows hold the title, the kit's one header with its one row, and the key help: the least it draws.
						assert.isAtMost(frame.length, rows === 4 ? 4 : rows - 1);
						assert.strictEqual(highlighted(yield* list.plainFrame).length, 1);
						yield* list.press("escape");
						yield* Fiber.await(fiber);
					}),
				);
			}
		}),
	);

	it.effect("keeps a section's type under its bundle's heading at a narrow width", () =>
		withBundles([FILES, FILES], ([a, b]) =>
			Effect.scoped(
				Effect.gen(function* () {
					const entries = [bundleEntry(a as string, "okf"), bundleEntry(b as string, "team")];
					const session = yield* CliUiTest.session({ columns: 40, rows: 40 });
					const fiber = yield* Effect.forkScoped(
						pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(
							Effect.provide(session.layer),
							Effect.provide(platform),
						),
					);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const frame = yield* list.plainFrame;
					// Each bundle's heading stands once and its two types sit under it, so two sections never read alike.
					assert.strictEqual(frame.split("\n").filter((line) => line.startsWith("bundle ")).length, 2);
					assert.strictEqual(frame.split("\n").filter((line) => line === "  Decision").length, 2);
					assert.strictEqual(frame.split("\n").filter((line) => line === "  Module").length, 2);
					yield* list.press("escape");
					yield* Fiber.join(fiber).pipe(Effect.exit);
				}),
			),
		),
	);

	it.effect("two equal pinned lines are both drawn and raise no React key warning", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const twin = bundleEntry("/work/twin", "twin");
				const offer = bundleEntry("/work/offer", "offer");
				const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
				const exit = yield* Effect.exit(
					Effect.gen(function* () {
						const { session, fiber } = yield* startPlan(
							[
								ready(offer, [candidate("x")]),
								refused(twin, "unreadable", "same"),
								refused(twin, "unreadable", "same"),
							],
							[offer, twin],
							{ columns: 100, rows: 30 },
						);
						const list = yield* session.next({ contains: "Attest which concepts?" });
						const lines = (yield* list.plainFrame).split("\n");
						assert.strictEqual(lines.filter((line) => line.includes("bundle twin")).length, 2);
						yield* list.press("escape");
						yield* Fiber.await(fiber);
					}),
				);
				const warned = spy.mock.calls.map((call) => String(call[0]));
				spy.mockRestore();
				assert.isTrue(Exit.isSuccess(exit));
				assert.deepStrictEqual(
					warned.filter((text) => text.includes("same key")),
					[],
				);
			}),
		),
	);

	it.effect("a plan that names one bundle twice dies before anything mounts, naming the duplicate", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const entry = bundleEntry("/work/twice", "twice");
				const { session, fiber } = yield* startPlan(
					[ready(entry, [candidate("x")]), ready(entry, [candidate("x")])],
					[entry],
				);
				const exit = yield* Fiber.await(fiber);
				assert.isTrue(Exit.isFailure(exit));
				assert.include(String(Exit.isFailure(exit) ? exit.cause : ""), 'concept "x" of bundle "twice"');
				assert.strictEqual(yield* session.mounts, 0);
			}),
		),
	);

	it.effect("names an empty bundle under its heading when the list is grouped, even with one Ready bundle", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const a = bundleEntry("/work/a", "a");
				const c = bundleEntry("/work/c", "c");
				const { session, fiber } = yield* startPlan([ready(a, []), refused(c, "unreadable", "cannot read it")], [a, c]);
				assert.isUndefined(yield* Fiber.join(fiber));
				assert.strictEqual(yield* session.stdout, "bundle a (a)\nnothing for human:ada\n");
			}),
		),
	);

	describe("the diff preview over a repository", () => {
		/** The text a drifted file's patch could carry: a bidi override, a TAG character, an isolate, a run of lone CRs. */
		const hostilePatch = [
			`+bidi${String.fromCodePoint(0x202e)}tag${String.fromCodePoint(0xe0041)}iso${String.fromCodePoint(0x2066)}end`,
			`+cr${"\r".repeat(60)}end`,
		].join("\n");

		/** Append `extra` to the drifted concept, open the picker over it and return the frame with the pane showing. */
		const paneFor = (extra: string, check: (frame: string, raw: string) => void) =>
			withDriftedRepoBundle((root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const file = `${root}/decisions/c.md`;
						yield* Effect.promise(async () => writeFile(file, `${await read_(file)}\n${extra}\n`));
						const { session, fiber } = yield* startInRepo(root, { columns: 140, rows: 20 });
						const screen = yield* session.next({ contains: "Attest which concepts?" });
						yield* screen.press("down", "down");
						check(yield* screen.plainFrame, yield* screen.rawFrame);
						yield* screen.press("escape");
						yield* Fiber.join(fiber).pipe(Effect.exit);
					}),
				),
			);

		it.effect("reveals bidi, invisible and TAG characters as markers, and no lone CR makes the pane taller", () =>
			paneFor(hostilePatch, (frame) => {
				assert.include(frame, "@@");
				assert.include(frame, "+bidi<U+202E>tag<U+E0041>iso<U+2066>end");
				// Sixty lone CRs: each is its marker on its own line, not a line break.
				assert.include(frame, `+cr${"<U+000D>".repeat(60)}end`.slice(0, 40));
				for (const point of HOSTILE_CODE_POINTS) {
					if (point !== 0x0a) assert.notInclude(frame, String.fromCodePoint(point));
				}
				assert.isBelow(frame.split("\n").length, 20);
			}),
		);

		it.effect("shows a concept whose only change is an inserted U+202E as a marker on the + line", () =>
			paneFor(`ordinary text${String.fromCodePoint(0x202e)}`, (frame) => {
				assert.isTrue(frame.split("\n").some((line) => line.includes("+ordinary text<U+202E>")));
				assert.notInclude(frame, String.fromCodePoint(0x202e));
			}),
		);

		it.effect("never lets an ESC reach the terminal raw, and marks a lone one", () =>
			paneFor(`esc${String.fromCodePoint(0x1b)}lone and ${String.fromCodePoint(0x1b)}[31mred`, (frame, raw) => {
				assert.include(frame, "+esc<U+001B>lone");
				assert.notInclude(frame, String.fromCodePoint(0x1b));
				// The kit's own colour sequences are the only ESCs in the raw frame; none is the patch's.
				assert.notInclude(raw, `${String.fromCodePoint(0x1b)}lone`);
				assert.notInclude(raw, `${String.fromCodePoint(0x1b)}[31mred`);
			}),
		);

		it.effect("shows a diff that adds a colour sequence as <U+001B>[31m, with no ESC in the frame", () =>
			paneFor(`added${String.fromCodePoint(0x1b)}[31mred`, (frame, raw) => {
				assert.isTrue(frame.split("\n").some((line) => line.includes("+added<U+001B>[31mred")));
				assert.notInclude(frame, String.fromCodePoint(0x1b));
				// The kit's own colour sequences are the only ESCs in the raw frame; none is the patch's.
				assert.notInclude(raw, `added${String.fromCodePoint(0x1b)}[31m`);
			}),
		);

		it.effect(
			"shows the CR that ends a changed line's own content before its CRLF, and none of a plain CRLF line",
			() =>
				paneFor(`own${"\r"}${"\r"}`, (frame) => {
					// The line is `own\r\r\n`: the second CR is the line end, the first is the line's own and is marked.
					assert.isTrue(
						frame.split("\n").some((line) => line.includes("+own<U+000D>") && !line.includes("<U+000D><U+000D>")),
					);
				}).pipe(
					Effect.andThen(
						paneFor(`plain${"\r"}`, (frame) => {
							assert.isTrue(frame.split("\n").some((line) => line.includes("+plain")));
							assert.notInclude(frame, "<U+000D>");
						}),
					),
				),
		);

		it.effect("shows a no-break space edit as <U+00A0> on the + line", () =>
			paneFor(`no${String.fromCodePoint(0xa0)}break`, (frame) => {
				assert.isTrue(frame.split("\n").some((line) => line.includes("+no<U+00A0>break")));
				assert.notInclude(frame, String.fromCodePoint(0xa0));
			}),
		);

		it.effect("shows the highlighted row's own bundle's diff when two bundles each hold a drifted row", () =>
			withDriftedRepoBundle((a) =>
				withDriftedRepoBundle((b) =>
					Effect.scoped(
						Effect.gen(function* () {
							for (const [root, word] of [
								[a, "alpha-only-edit"],
								[b, "beta-only-edit"],
							] as const) {
								const file = `${root}/decisions/c.md`;
								yield* Effect.promise(async () => writeFile(file, `${await read_(file)}\n${word}\n`));
							}
							yield* Effect.promise(() => import("../../src/commands/verify-preview.js"));
							const entries = [bundleEntry(a, "okf"), bundleEntry(b, "team")];
							const session = yield* CliUiTest.session({ columns: 140, rows: 40 });
							const fiber = yield* Effect.forkScoped(
								pickConcepts({ set: setOf(entries) }, unverifiedSource(entries)).pipe(
									Effect.provide(session.layer),
									Effect.provide(repoPlatform),
								),
							);
							const screen = yield* session.next({ contains: "Attest which concepts?" });
							// Rows: okf a, b, c, m; team a, b, c, m.
							yield* screen.press("down", "down");
							const first = yield* screen.plainFrame;
							assert.include(first, "+alpha-only-edit");
							assert.notInclude(first, "beta-only-edit");
							yield* screen.press("down", "down", "down", "down");
							const second = yield* screen.plainFrame;
							assert.include(second, "+beta-only-edit");
							assert.notInclude(second, "alpha-only-edit");
							yield* screen.press("escape");
							yield* Fiber.join(fiber).pipe(Effect.exit);
						}),
					),
				),
			),
		);
	});
});
