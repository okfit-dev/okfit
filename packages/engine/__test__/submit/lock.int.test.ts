/**
 * @module-tag int
 */

import { mkdir, readFile, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { Path } from "effect";
import { Effect, Fiber, FileSystem, PlatformError, Ref } from "effect";
import { TestClock } from "effect/testing";
import { CheckoutLockProcess, withCheckoutLock } from "../../src/submit/index.js";
import { withDir } from "../utils/git.js";

const LOCK = "okfit-settle.lock";
const exists = (file: string) =>
	Effect.promise(() =>
		stat(file).then(
			() => true,
			() => false,
		),
	);
const provide = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
	effect.pipe(Effect.provide(NodeServices.layer));
const running = (alive: boolean, pid = 4242) =>
	Effect.provideService(CheckoutLockProcess, { pid, isRunning: () => alive });
const tagOf = (error: unknown) => (error as { _tag: string })._tag;

describe("withCheckoutLock", () => {
	it.effect("holds the lock inside the effect and removes it after success", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const inside = yield* withCheckoutLock(
						dir,
						Effect.promise(
							async () => JSON.parse(await readFile(join(dir, LOCK), "utf8")) as { pid: number; at: number },
						),
					).pipe(running(true, 77));
					assert.strictEqual(inside.pid, 77);
					assert.strictEqual(typeof inside.at, "number");
					assert.isFalse(yield* exists(join(dir, LOCK)));
				}),
			),
		),
	);

	it.effect("removes the lock after a failure", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const error = yield* withCheckoutLock(dir, Effect.fail("boom")).pipe(Effect.flip);
					assert.strictEqual(error, "boom");
					assert.isFalse(yield* exists(join(dir, LOCK)));
				}),
			),
		),
	);

	it.live("removes the lock after interruption", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const fiber = yield* Effect.forkChild(withCheckoutLock(dir, Effect.never));
					for (let i = 0; i < 200 && !(yield* exists(join(dir, LOCK))); i += 1) yield* Effect.sleep("5 millis");
					assert.isTrue(yield* exists(join(dir, LOCK)));
					yield* Fiber.interrupt(fiber);
					assert.isFalse(yield* exists(join(dir, LOCK)));
				}),
			),
		),
	);

	it.effect("a second holder fails CheckoutBusy and leaves the first lock in place", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const error = yield* withCheckoutLock(
						dir,
						Effect.gen(function* () {
							const second = yield* withCheckoutLock(dir, Effect.void).pipe(Effect.flip);
							assert.isTrue(yield* exists(join(dir, LOCK)));
							return second;
						}),
					).pipe(running(true));
					assert.strictEqual(tagOf(error), "CheckoutBusy");
					assert.isFalse(yield* exists(join(dir, LOCK)));
				}),
			),
		),
	);

	it.effect("takes over a { pid, at } lock of a dead process at once, though its file is fresh", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* TestClock.setTime(1_000_000);
					yield* Effect.promise(() => writeFile(join(dir, LOCK), JSON.stringify({ pid: 999, at: 1_000_000 })));
					assert.strictEqual(yield* withCheckoutLock(dir, Effect.succeed("ran")).pipe(running(false)), "ran");
				}),
			),
		),
	);

	it.effect("records its host, and never takes the fresh lock of another host for a dead process's", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* TestClock.setTime(1_000_000);
					const here = Effect.provideService(CheckoutLockProcess, {
						pid: 4242,
						host: "here",
						isRunning: () => false,
					});
					const inside = Effect.promise(async () => JSON.parse(await readFile(join(dir, LOCK), "utf8")).host);
					assert.strictEqual(yield* withCheckoutLock(dir, inside).pipe(here), "here");
					const write = (host: string) =>
						Effect.promise(() => writeFile(join(dir, LOCK), JSON.stringify({ pid: 999, host, at: 1_000_000 })));
					yield* write("a-container");
					assert.strictEqual(tagOf(yield* withCheckoutLock(dir, Effect.void).pipe(here, Effect.flip)), "CheckoutBusy");
					yield* write("here");
					assert.strictEqual(yield* withCheckoutLock(dir, Effect.succeed("ran")).pipe(here), "ran", "control");
				}),
			),
		),
	);

	it.effect(
		"ages a { pid, at } lock from its `at`, not its fresh file: past 15 minutes taken, younger one of a live process refused",
		() =>
			withDir("okfit-lock-", (dir) =>
				provide(
					Effect.gen(function* () {
						yield* TestClock.setTime(20 * 60 * 1000);
						const write = (at: number) =>
							Effect.promise(() => writeFile(join(dir, LOCK), JSON.stringify({ pid: 999, at })));
						yield* write(10 * 60 * 1000);
						const busy = yield* withCheckoutLock(dir, Effect.void).pipe(running(true), Effect.flip);
						assert.strictEqual(tagOf(busy), "CheckoutBusy");
						yield* write(4 * 60 * 1000);
						assert.strictEqual(yield* withCheckoutLock(dir, Effect.succeed("ran")).pipe(running(true)), "ran");
					}),
				),
			),
	);

	it.effect("a live holder keeps the lock past 15 minutes, and releases it after", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* TestClock.setTime(1_000_000);
					const heldSince = Effect.promise(
						async () => (JSON.parse(await readFile(join(dir, LOCK), "utf8")) as { at: number }).at,
					);
					const second = yield* withCheckoutLock(
						dir,
						Effect.gen(function* () {
							for (let minutes = 5; minutes <= 20; minutes += 5) {
								yield* TestClock.adjust("5 minutes");
								// The refresh writes a real file, so it is waited for in real time; a lock never refreshed ends the wait.
								for (let i = 0; i < 100 && (yield* heldSince) < 1_000_000 + minutes * 60_000; i += 1)
									yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)));
							}
							return yield* withCheckoutLock(dir, Effect.void).pipe(Effect.result);
						}),
					).pipe(running(true));
					assert.strictEqual(second._tag === "Failure" ? tagOf(second.failure) : "taken over", "CheckoutBusy");
					assert.isFalse(yield* exists(join(dir, LOCK)));
				}),
			),
		),
	);

	it.effect("takes over a lock dated more than 60 seconds ahead of now; one within 60 seconds is live", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* TestClock.setTime(20 * 60 * 1000);
					const write = (at: number) =>
						Effect.promise(() => writeFile(join(dir, LOCK), JSON.stringify({ pid: 999, at })));
					yield* write(20 * 60 * 1000 + 30 * 1000);
					const busy = yield* withCheckoutLock(dir, Effect.void).pipe(running(true), Effect.flip);
					assert.strictEqual(tagOf(busy), "CheckoutBusy");
					yield* write(20 * 60 * 1000 + 365 * 24 * 60 * 60 * 1000);
					assert.strictEqual(yield* withCheckoutLock(dir, Effect.succeed("ran")).pipe(running(true)), "ran");
					assert.isFalse(yield* exists(join(dir, LOCK)), "released after the takeover");
				}),
			),
		),
	);

	it.live("an unparsable lock file whose mtime is more than 60 seconds ahead is stale", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const lock = join(dir, LOCK);
					yield* Effect.promise(() => writeFile(lock, "not json"));
					const ahead = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
					yield* Effect.promise(() => utimes(lock, ahead, ahead));
					assert.strictEqual(yield* withCheckoutLock(dir, Effect.succeed("ran")).pipe(running(true)), "ran");
				}),
			),
		),
	);

	it.effect("refuses a lock file that is a symbolic link, and never writes through it", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const gitDir = join(dir, "git");
					const outside = join(dir, "outside");
					yield* Effect.promise(async () => {
						await mkdir(gitDir);
						await writeFile(outside, "keep");
						await symlink(outside, join(gitDir, LOCK));
					});
					const error = yield* withCheckoutLock(gitDir, Effect.void).pipe(Effect.flip);
					assert.strictEqual(tagOf(error), "InFlightRecordError");
					assert.strictEqual(yield* Effect.promise(() => readFile(outside, "utf8")), "keep");
				}),
			),
		),
	);

	it.live("two concurrent takers of one stale lock never both hold it", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					for (let round = 0; round < 10; round += 1) {
						yield* Effect.promise(() => writeFile(join(dir, LOCK), JSON.stringify({ pid: 999, at: 0 })));
						const active = yield* Ref.make(0);
						const peak = yield* Ref.make(0);
						const body = Effect.gen(function* () {
							const now = yield* Ref.updateAndGet(active, (n) => n + 1);
							yield* Ref.update(peak, (p) => Math.max(p, now));
							yield* Effect.sleep("40 millis");
							yield* Ref.update(active, (n) => n - 1);
						});
						const results = yield* Effect.all(
							Array.from({ length: 8 }, () => withCheckoutLock(dir, body).pipe(running(true), Effect.result)),
							{ concurrency: "unbounded" },
						);
						assert.isAtLeast(results.filter((r) => r._tag === "Success").length, 1);
						assert.strictEqual(yield* Ref.get(peak), 1);
						assert.isFalse(yield* exists(join(dir, LOCK)));
					}
				}),
			),
		),
	);

	it.effect("a release leaves a lock that another holder took over", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* withCheckoutLock(
						dir,
						Effect.promise(() => writeFile(join(dir, LOCK), JSON.stringify({ pid: 5, at: 1, token: "the-taker" }))),
					).pipe(running(true));
					const left = yield* Effect.promise(() => readFile(join(dir, LOCK), "utf8"));
					assert.include(left, "the-taker");
				}),
			),
		),
	);

	it.live("an unparsable lock file is judged by its age", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const lock = join(dir, LOCK);
					yield* Effect.promise(() => writeFile(lock, "not json"));
					const busy = yield* withCheckoutLock(dir, Effect.void).pipe(running(false), Effect.flip);
					assert.strictEqual(tagOf(busy), "CheckoutBusy");
					const old = new Date(Date.now() - 20 * 60 * 1000);
					yield* Effect.promise(() => utimes(lock, old, old));
					assert.strictEqual(yield* withCheckoutLock(dir, Effect.succeed("ran")).pipe(running(true)), "ran");
				}),
			),
		),
	);

	it.effect("a git directory that is missing fails typed, creating nothing", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const error = yield* withCheckoutLock(join(dir, "absent"), Effect.void).pipe(Effect.flip);
					assert.strictEqual(tagOf(error), "InFlightRecordError");
					assert.isFalse(yield* exists(join(dir, "absent")));
				}),
			),
		),
	);

	it.effect("a rival that replaces the stale lock before the claim has its lock put back, never deleted", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* TestClock.setTime(20 * 60 * 1000);
					const lock = join(dir, LOCK);
					const live = JSON.stringify({ pid: 5, at: 20 * 60 * 1000, token: "rival" });
					yield* Effect.promise(() => writeFile(lock, JSON.stringify({ pid: 5, at: 0, token: "old" })));
					const real = yield* FileSystem.FileSystem;
					// The rival finishes its takeover in the instant between this run's last check and its rename.
					const rival: FileSystem.FileSystem = {
						...real,
						rename: (from, to) =>
							Effect.promise(() => writeFile(lock, live)).pipe(Effect.andThen(real.rename(from, to))),
					};
					const error = yield* withCheckoutLock(dir, Effect.void).pipe(
						Effect.provideService(FileSystem.FileSystem, rival),
						running(true),
						Effect.flip,
					);
					assert.strictEqual(tagOf(error), "CheckoutBusy");
					assert.strictEqual(yield* Effect.promise(() => readFile(lock, "utf8")), live);
				}),
			),
		),
	);

	it.effect("a second taker that arrives during a takeover is busy, and exactly one holder results", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					yield* TestClock.setTime(20 * 60 * 1000);
					const lock = join(dir, LOCK);
					yield* Effect.promise(() => writeFile(lock, JSON.stringify({ pid: 5, at: 0, token: "old" })));
					const real = yield* FileSystem.FileSystem;
					const second = yield* Ref.make<string>("never ran");
					// The second taker runs from inside the first one's takeover, right as it claims the stale lock.
					const interleaved: FileSystem.FileSystem = {
						...real,
						rename: (from, to) =>
							withCheckoutLock(dir, Effect.void).pipe(
								running(true),
								Effect.provide(NodeServices.layer),
								Effect.match({ onFailure: tagOf, onSuccess: () => "held" }),
								Effect.flatMap((outcome) => Ref.set(second, outcome)),
								Effect.andThen(real.rename(from, to)),
							),
					};
					const held = yield* withCheckoutLock(dir, Effect.succeed("first")).pipe(
						Effect.provideService(FileSystem.FileSystem, interleaved),
						running(true),
					);
					assert.strictEqual(held, "first");
					assert.strictEqual(yield* Ref.get(second), "CheckoutBusy");
					assert.isFalse(yield* exists(lock));
				}),
			),
		),
	);

	it.effect("a failure to open the lock never removes a rival's lock", () =>
		withDir("okfit-lock-", (dir) =>
			provide(
				Effect.gen(function* () {
					const lock = join(dir, LOCK);
					const rival = JSON.stringify({ pid: 5, at: 0, token: "rival" });
					yield* Effect.promise(() => writeFile(lock, rival));
					const real = yield* FileSystem.FileSystem;
					const failing: FileSystem.FileSystem = {
						...real,
						open: () =>
							Effect.fail(
								PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "open" }),
							),
					};
					const error = yield* withCheckoutLock(dir, Effect.void).pipe(
						Effect.provideService(FileSystem.FileSystem, failing),
						running(true),
						Effect.flip,
					);
					assert.strictEqual(tagOf(error), "InFlightRecordError");
					assert.strictEqual(yield* Effect.promise(() => readFile(lock, "utf8")), rival);
				}),
			),
		),
	);
});
