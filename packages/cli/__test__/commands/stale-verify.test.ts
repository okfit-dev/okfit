import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { CliEnv, CliExit, CliLinks } from "@effected/cli-kit";
import { CliUiTest } from "@effected/cli-kit/ui/testing";
import { DateTime, Effect, Exit, Fiber, Layer, Option } from "effect";
import { reverifyStale } from "../../src/commands/stale-verify.js";
import { appendLine, bundleEntry, platform, read, setOf, withBundle } from "../utils/picker.js";

const NOW = DateTime.makeUnsafe("2026-10-09T00:00:00Z");

const stale = (title: string, extra = ""): string =>
	`---\ntype: Decision\ntitle: ${title}\nstale_after: 2026-01-01T00:00:00Z\n${extra}---\n\n# ${title}\n`;

const FILES: ReadonlyArray<readonly [string, string]> = [
	["decisions/old.md", stale("Old")],
	["decisions/fresh.md", "---\ntype: Decision\ntitle: Fresh\nstale_after: 2027-01-01T00:00:00Z\n---\n\n# Fresh\n"],
];

const start = (root: string, dryRun = false, access: "read" | "read-write" = "read-write") =>
	Effect.gen(function* () {
		const session = yield* CliUiTest.session({ interactive: true });
		const entry = bundleEntry(root, "kb", access);
		const fiber = yield* Effect.forkScoped(
			reverifyStale({
				set: setOf([entry]),
				entries: [entry],
				now: NOW,
				at: NOW,
				dryRun,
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

describe("reverifyStale", () => {
	it.effect("lists only stale concepts under the re-verify title", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					const frame = yield* list.plainFrame;
					assert.include(frame, "decisions/old");
					assert.notInclude(frame, "decisions/fresh");
					yield* list.press("escape");
					yield* Fiber.join(fiber).pipe(Effect.exit);
				}),
			),
		),
	);

	it.effect("space + enter + enter attests and rolls stale_after forward", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s) as human:ada?" });
					yield* confirm.press("enter");
					yield* Fiber.join(fiber);
					const text = yield* read(root, "decisions/old.md");
					assert.include(text, "stale_after: 2027-01-07T00:00:00Z");
					assert.include(text, "by: human:ada");
					assert.include(yield* session.stdout, "verified decisions/old by human:ada at 2026-10-09T00:00:00Z");
				}),
			),
		),
	);

	it.effect("a concept edited while the confirm is up is skipped and keeps its stale_after (#605)", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s) as human:ada?" });
					yield* appendLine(root, "decisions/old.md", "An edit nobody was shown.");
					const edited = yield* read(root, "decisions/old.md");
					yield* confirm.press("enter");
					yield* Fiber.join(fiber);
					const text = yield* read(root, "decisions/old.md");
					assert.include(text, "stale_after: 2026-01-01T00:00:00Z");
					assert.strictEqual(text, edited);
					assert.include(yield* session.stdout, "skipped decisions/old: changed or was removed since it was shown");
				}),
			),
		),
	);

	it.effect("a stale_after set while the confirm is up is not overwritten (#605)", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s) as human:ada?" });
					const edited = stale("Old").replace("2026-01-01", "2027-12-01");
					yield* Effect.promise(() => writeFile(join(root, "decisions/old.md"), edited));
					yield* confirm.press("enter");
					yield* Fiber.join(fiber);
					assert.strictEqual(yield* read(root, "decisions/old.md"), edited);
					assert.include(yield* session.stdout, "skipped decisions/old: changed or was removed since it was shown");
				}),
			),
		),
	);

	it.effect("--dry-run previews the whole entry and writes nothing", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const before = yield* read(root, "decisions/old.md");
					const { session, fiber } = yield* start(root, true);
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s)" });
					yield* confirm.press("enter");
					yield* Fiber.join(fiber);
					assert.strictEqual(yield* read(root, "decisions/old.md"), before);
					const out = yield* session.stdout;
					assert.include(out, "would verify decisions/old");
					assert.include(out, "  stale_after: 2027-01-07T00:00:00Z");
				}),
			),
		),
	);

	it.effect(
		"a read-only bundle is refused before the list opens: BundleReadOnlyError, nothing mounted, the file byte-identical",
		() =>
			withBundle(FILES, (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const before = yield* read(root, "decisions/old.md");
						const { session, fiber } = yield* start(root, false, "read");
						const exit = yield* Fiber.await(fiber);
						assert.isTrue(Exit.isFailure(exit));
						assert.include(String(exit), "BundleReadOnlyError");
						assert.strictEqual(yield* session.mounts, 0);
						assert.strictEqual(yield* read(root, "decisions/old.md"), before);
					}),
				),
			),
	);

	it.effect("a read-only bundle under --dry-run is planned Ready: the list opens and nothing is written", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const before = yield* read(root, "decisions/old.md");
					const { session, fiber } = yield* start(root, true, "read");
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s)" });
					yield* confirm.press("enter");
					yield* Fiber.join(fiber);
					assert.strictEqual(yield* read(root, "decisions/old.md"), before);
					assert.include(yield* session.stdout, "would verify decisions/old");
				}),
			),
		),
	);

	it.effect("Esc leaves the file byte-identical and fails Cancelled", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const before = yield* read(root, "decisions/old.md");
					const { session, fiber } = yield* start(root);
					const list = yield* session.next({ contains: "Re-verify which stale concepts?" });
					yield* list.press("space", "escape");
					const exit = yield* Fiber.await(fiber);
					assert.isTrue(Exit.isFailure(exit));
					assert.deepStrictEqual(CliUiTest.cancelReason(exit), Option.some("escape"));
					assert.strictEqual(yield* read(root, "decisions/old.md"), before);
				}),
			),
		),
	);

	it.effect("an empty stale set prints one line and mounts nothing", () =>
		withBundle([FILES[1] as readonly [string, string]], (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { session, fiber } = yield* start(root);
					yield* Fiber.join(fiber);
					assert.strictEqual(yield* session.mounts, 0);
					assert.strictEqual(yield* session.stdout, "nothing to re-verify: no stale concepts\n");
				}),
			),
		),
	);

	it.effect("when every stale row is left out it prints the left-out line then a true empty line (#470)", () =>
		withBundle(
			[["decisions/old.md", stale("Old", "generated:\n  by: process:sync\n  at: 2026-10-10T00:00:00Z\n")]],
			(root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const { session, fiber } = yield* start(root);
						yield* Fiber.join(fiber);
						assert.strictEqual(yield* session.mounts, 0);
						assert.strictEqual(
							yield* session.stdout,
							"left out decisions/old: generated.at 2026-10-10T00:00:00Z is later than now, so no verification made now would count; run okfit sync, which re-stamps it to now (commit any edits to it first), then verify it again\nnothing to verify now: every candidate was left out, for the reason on its line above\n",
						);
					}),
				),
		),
	);
});
