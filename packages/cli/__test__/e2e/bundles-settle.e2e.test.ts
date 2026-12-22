/**
 * @module-tag e2e
 */

// `okfit bundles settle` against the built bin: usage refusals, nothing in flight, and the checkout lock's process
// facts (a lock naming a live pid is busy, one naming a dead pid is taken over at once) through the real engine. An
// in-flight entry that names a branch okfit did not use is reported before any network call, so nothing here reaches
// GitHub; GH_TOKEN is a placeholder only the token lookup reads.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { REASONS } from "@okfit/engine";
import { Effect, Schema } from "effect";
import { SettleEnvelope } from "../../src/render/settle.js";
import { run } from "./utils/mounts.js";
import {
	badEntry,
	deadPid,
	hasControl,
	localCommit,
	readRecord,
	settleSandbox,
	writeLock,
	writeRecord,
} from "./utils/settle.js";

const TOKEN = { GH_TOKEN: "placeholder-token" };

describe("okfit bundles settle", () => {
	it.effect("refuses contradictory flags with exit 64 and names the fix", () =>
		Effect.gen(function* () {
			const world = yield* settleSandbox("okfit-settle-");
			const cases: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
				[["--check", "--remote-only"], "--remote-only"],
				[["kb", "--drop", "fix-a", "--check"], "--drop"],
				[["--drop", "fix-a"], "exactly one checkout"],
				[["kb", "--drop", "Fix A"], "'#12'"],
			];
			for (const [args, text] of cases) {
				const result = yield* run(world.sandbox, ["bundles", "settle", ...args]);
				assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stdout}${result.stderr}`);
				assert.include(result.stderr, text);
				assert.strictEqual(result.stdout, "");
			}
		}),
	);

	it.effect("says nothing in flight, exit 0, as a line and as an empty list", () =>
		Effect.gen(function* () {
			const world = yield* settleSandbox("okfit-settle-");
			const human = yield* run(world.sandbox, ["bundles", "settle"]);
			assert.strictEqual(human.exitCode, 0, human.stderr);
			assert.strictEqual(human.stdout, "nothing in flight\n");
			const json = yield* run(world.sandbox, ["bundles", "settle", "--format", "json"]);
			assert.strictEqual(json.exitCode, 0, json.stderr);
			assert.deepStrictEqual(JSON.parse(json.stdout), { schema: "okfit.bundles.settle/1", checkouts: [] });
		}),
	);

	it.effect("a lock naming a running process is busy: exit 0, the lock left alone", () =>
		Effect.gen(function* () {
			const world = yield* settleSandbox("okfit-settle-");
			yield* writeRecord(world, [badEntry()]);
			yield* writeLock(world, process.pid);
			const human = yield* run(world.sandbox, ["bundles", "settle"], TOKEN);
			assert.strictEqual(human.exitCode, 0, `${human.stdout}${human.stderr}`);
			assert.strictEqual(human.stdout, "kb: busy: another okfit run holds this checkout\n");
			const json = yield* run(world.sandbox, ["bundles", "settle", "--format", "json"], TOKEN);
			assert.deepStrictEqual(JSON.parse(json.stdout).checkouts, [{ checkout: "kb", status: "busy" }]);
			assert.isTrue(existsSync(join(world.gitDir, "okfit-settle.lock")));
		}),
	);

	it.effect("a lock naming a process that is not running is taken over at once, and released after", () =>
		Effect.gen(function* () {
			const world = yield* settleSandbox("okfit-settle-");
			yield* writeRecord(world, [badEntry()]);
			yield* writeLock(world, deadPid());
			const json = yield* run(world.sandbox, ["bundles", "settle", "--format", "json"], TOKEN);
			assert.strictEqual(json.exitCode, 1, `${json.stdout}${json.stderr}`);
			const envelope = Schema.decodeUnknownSync(SettleEnvelope)(JSON.parse(json.stdout));
			const row = envelope.checkouts[0];
			assert.strictEqual(row?.status, "settled");
			assert.deepStrictEqual(row?.outcomes?.[0], {
				status: "needs-resolution",
				topic: "fix-a",
				pr: 12,
				reason: REASONS.badEntry,
				paths: [],
				next: "drop",
			});
			assert.isFalse(existsSync(join(world.gitDir, "okfit-settle.lock")), "the taken-over lock was released");
		}),
	);

	// fix-b's update was pushed, and its commit cannot be read, so its checkout move fails on every run.
	for (const [what, beside] of [
		["a commit left behind", "orphan"],
		["an invalid entry", "invalid"],
	] as const) {
		it.effect(`an unfinished update beside ${what}: following the printed drops empties the record`, () =>
			Effect.gen(function* () {
				const world = yield* settleSandbox("okfit-settle-");
				const a = yield* localCommit(world, "fix-a");
				const b = yield* localCommit(world, "fix-b");
				const unfinished = badEntry({
					topic: "fix-b",
					branch: "okf/fix-b",
					pr: 13,
					paths: ["alpha/fix-b.md"],
					pushedCommit: "b".repeat(40),
				});
				const retired = { topic: "fix-b", commit: b };
				yield* beside === "orphan"
					? writeRecord(world, [unfinished], [{ topic: "fix-a", commit: a }, retired])
					: writeRecord(
							world,
							[badEntry({ localCommit: a, pushedCommit: a, paths: ["alpha/fix-a.md"] }), unfinished],
							[retired],
						);
				const first = yield* run(world.sandbox, ["bundles", "settle"], TOKEN);
				const drops = first.stdout.split("\n").filter((line) => line.includes("--drop") && line.startsWith("  next: "));
				assert.deepStrictEqual(
					drops,
					["  next: okfit bundles settle kb --drop fix-a", "  next: okfit bundles settle kb --drop fix-a --drop fix-b"],
					`${first.stdout}${first.stderr}`,
				);
				for (const line of drops) {
					yield* run(world.sandbox, line.replace("  next: okfit ", "").split(" "), TOKEN);
				}
				const { entries, retired: left } = yield* readRecord(world);
				assert.deepStrictEqual([entries, left], [[], []]);
				const after = yield* run(world.sandbox, ["bundles", "settle"], TOKEN);
				assert.strictEqual(after.stdout, "nothing in flight\n", after.stderr);
			}),
		);
	}

	it.effect("a hostile record prints no escape sequence, no forged line and no message in either format", () =>
		Effect.gen(function* () {
			const world = yield* settleSandbox("okfit-settle-");
			const esc = String.fromCharCode(27);
			yield* writeRecord(world, [
				badEntry({
					topic: `fix${esc}[31m\nFORGED: landed`,
					branch: `x${esc}[2J`,
					reason: `r\nFORGED-REASON`,
					paths: ["/etc/passwd"],
				}),
			]);
			const human = yield* run(world.sandbox, ["bundles", "settle"], TOKEN);
			const json = yield* run(world.sandbox, ["bundles", "settle", "--format", "json"], TOKEN);
			for (const result of [human, json]) {
				assert.strictEqual(result.exitCode, 1, `${result.stdout}${result.stderr}`);
				assert.notInclude(result.stdout, esc);
				assert.notInclude(result.stdout, "FORGED");
				assert.notInclude(result.stdout, "/etc/passwd");
			}
			assert.include(human.stdout, "needs-resolution #1");
			for (const line of human.stdout.split("\n")) assert.isFalse(hasControl(line), JSON.stringify(line));
		}),
	);
});
