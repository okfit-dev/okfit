// `declareCheckout`: the whole read, compute, write under a lock file beside the config, over real temp directories.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { CheckoutDeclaration, PluginResolver } from "@okfit/engine";
import {
	CheckoutConfigChangedError,
	CheckoutConfigGoneError,
	CheckoutConfigIoError,
	CheckoutConfigLockedError,
	DeclareCheckoutError,
	declareCheckout,
	localConfigPath,
	validateDeclaration,
} from "@okfit/engine";
import { Deferred, Duration, Effect, Fiber, FileSystem, Layer, Option } from "effect";
import { withDir } from "../utils/git.js";
import { GitAndPlatform, recordingMounts } from "../utils/mountRun.js";
import { resolvedAt } from "../utils/set.js";

const declaration = (name: string, over: Partial<CheckoutDeclaration> = {}): CheckoutDeclaration => ({
	name,
	repo: `acme/${name}`,
	url: Option.none(),
	path: `bundles/${name}`,
	kind: "clone",
	branch: Option.none(),
	bundles: Option.none(),
	sparse: Option.none(),
	access: Option.none(),
	purpose: Option.none(),
	...over,
});

const PROJECT = '[bundle]\npath = "okf"\nprofile = "none"\n';
const FAST = { timeout: Duration.millis(100), interval: Duration.millis(20) } as const;
const readdirSyncSorted = (dir: string) => readdirSync(dir).sort();
const lockOf = (file: string) => `${file}.okfit-lock`;

const provided = <A, E>(
	effect: Effect.Effect<A, E, FileSystem.FileSystem | import("effect").Path.Path | PluginResolver>,
) => effect.pipe(Effect.provide(GitAndPlatform));

describe("declareCheckout: the lock", () => {
	it.live("two fibers racing on one file: never a silent loss", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				for (let round = 0; round < 8; round++) {
					const file = join(dir, `okfit-${String(round)}.toml`);
					yield* Effect.promise(() => writeFile(file, PROJECT));
					const results = yield* provided(
						Effect.all(
							[
								Effect.result(declareCheckout({ file, declaration: declaration("ca") })),
								Effect.result(declareCheckout({ file, declaration: declaration("cb") })),
							],
							{ concurrency: 2 },
						),
					);
					const text = readFileSync(file, "utf8");
					const present = ["ca", "cb"].filter((name) => text.includes(`[checkouts.${name}]`));
					const succeeded = results.map((result, index) =>
						result._tag === "Success" ? ["ca", "cb"][index] : undefined,
					);
					// every success has its table; a failure is the lock error and has none
					for (const [index, result] of results.entries()) {
						const name = ["ca", "cb"][index] as string;
						if (result._tag === "Success")
							assert.include(present, name, `round ${String(round)}: ${name} reported success but is missing`);
						else {
							assert.instanceOf(result.failure, CheckoutConfigLockedError);
							assert.notInclude(present, name);
						}
					}
					assert.isAbove(present.length, 0);
					assert.strictEqual(present.length, succeeded.filter((name) => name !== undefined).length);
					assert.isFalse(existsSync(lockOf(file)), "the lock is released");
				}
			}),
		),
	);

	it.live("a leftover lock: the edit retries, then fails with the hint and touches nothing", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* Effect.promise(() => writeFile(file, PROJECT));
				writeFileSync(lockOf(file), "pid 1\n");
				const error = yield* Effect.flip(
					provided(declareCheckout({ file, declaration: declaration("ca"), lock: FAST })),
				);
				assert.instanceOf(error, CheckoutConfigLockedError);
				assert.include(error.message, "another okfit process is editing");
				assert.include(error.message, lockOf(file));
				assert.include(error.message, "if none is running, delete the lock file");
				assert.strictEqual(readFileSync(file, "utf8"), PROJECT);
				assert.strictEqual(readFileSync(lockOf(file), "utf8"), "pid 1\n", "somebody else's lock is not removed");
			}),
		),
	);

	it.live("the lock exists while the file is read and is gone after success and after a refusal", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* Effect.promise(() => writeFile(file, PROJECT));
				const base = yield* FileSystem.FileSystem;
				let held = false;
				const spy = new Proxy(base, {
					get: (target, key, receiver) => {
						const value = Reflect.get(target, key, receiver);
						if (key !== "readFile" || typeof value !== "function") return value;
						return (...args: Array<unknown>) => {
							if (existsSync(lockOf(file))) held = true;
							return (value as (...a: Array<unknown>) => Effect.Effect<unknown>).apply(target, args);
						};
					},
				});
				yield* declareCheckout({ file, declaration: declaration("ca") }).pipe(
					Effect.provideService(FileSystem.FileSystem, spy),
					Effect.provide(GitAndPlatform),
				);
				assert.isTrue(held, "the lock was in place while the config was read");
				assert.isFalse(existsSync(lockOf(file)));
				// a refusal (the name is taken) also releases it
				const taken = yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca") })));
				assert.instanceOf(taken, DeclareCheckoutError);
				assert.isFalse(existsSync(lockOf(file)));
			}).pipe(Effect.provide(GitAndPlatform)),
		),
	);

	it.live("an interrupted edit leaves no lock behind and no table", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* Effect.promise(() => writeFile(file, PROJECT));
				const base = yield* FileSystem.FileSystem;
				const holding = yield* Deferred.make<void>();
				const spy = new Proxy(base, {
					get: (target, key, receiver) => {
						const value = Reflect.get(target, key, receiver);
						if (key !== "readFile" || typeof value !== "function") return value;
						// The lock is held by the time the config is read: stop here until interrupted.
						return (..._args: Array<unknown>) =>
							Effect.flatMap(Deferred.succeed(holding, undefined), () => Effect.never);
					},
				});
				const fiber = yield* Effect.forkChild(
					declareCheckout({ file, declaration: declaration("ca") }).pipe(
						Effect.provideService(FileSystem.FileSystem, spy),
						Effect.provide(GitAndPlatform),
					),
				);
				yield* Deferred.await(holding);
				assert.isTrue(existsSync(lockOf(file)), "held while working");
				yield* Fiber.interrupt(fiber);
				assert.isFalse(existsSync(lockOf(file)), "the lock is released on interruption");
				assert.strictEqual(readFileSync(file, "utf8"), PROJECT);
			}).pipe(Effect.provide(GitAndPlatform)),
		),
	);
});

describe("declareCheckout: a file changed under the edit is never overwritten", () => {
	it.live("a config rewritten by someone else while the edit runs is reported and kept as they left it", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* Effect.promise(() => writeFile(file, PROJECT));
				const error = yield* Effect.flip(
					provided(
						declareCheckout({
							file,
							declaration: declaration("ca"),
							// Runs under the lock, after the read and before the rename: another editor saves the file.
							check: Effect.sync(() => writeFileSync(file, `${PROJECT}# theirs\n`)),
						}),
					),
				);
				assert.instanceOf(error, CheckoutConfigChangedError);
				assert.include(error.message, "changed");
				assert.strictEqual(readFileSync(file, "utf8"), `${PROJECT}# theirs\n`);
				assert.isFalse(existsSync(lockOf(file)));
			}),
		),
	);

	it.live("a file that appeared since it was found absent is not overwritten", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.local.toml");
				const error = yield* Effect.flip(
					provided(
						declareCheckout({
							file,
							declaration: declaration("ca"),
							check: Effect.sync(() => writeFileSync(file, "# new\n")),
						}),
					),
				);
				assert.instanceOf(error, CheckoutConfigChangedError);
				assert.strictEqual(readFileSync(file, "utf8"), "# new\n");
			}),
		),
	);

	it.live("a link that appears at the file under the edit is refused, and nothing lands behind it", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.local.toml");
				const outside = join(dir, "outside.toml");
				const error = yield* Effect.flip(
					provided(
						declareCheckout({
							file,
							declaration: declaration("ca"),
							check: Effect.sync(() => symlinkSync(outside, file)),
						}),
					),
				);
				// Either the confined write refuses the link or the changed-bytes check sees it first: never a write through it.
				assert.isTrue(error instanceof DeclareCheckoutError || error instanceof CheckoutConfigChangedError);
				assert.isFalse(existsSync(outside), "nothing was written through the link");
			}),
		),
	);
});

describe("declareCheckout: what goes wrong is said in words", () => {
	const messageOf = (error: unknown): string => (error as { readonly message: string }).message;
	const clean = (text: string, dir: string) => {
		assert.notInclude(text, "PlatformError");
		assert.notInclude(text, ".effected-");
		assert.notInclude(text, ".tmp");
		assert.notInclude(text, "FileSystem.");
		assert.notInclude(text, "AtomicFile");
		assert.notInclude(text, "\n");
		void dir;
	};

	it.live("a read-only config file: CheckoutConfigIoError, cannot write, no raw platform text", () =>
		withDir("okfit-io-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* Effect.promise(() => writeFile(file, PROJECT));
				chmodSync(file, 0o444);
				const error = yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca") })));
				assert.instanceOf(error, CheckoutConfigIoError);
				assert.include(messageOf(error), `cannot write ${file}`);
				assert.include(messageOf(error), "permission denied");
				clean(messageOf(error), dir);
				assert.strictEqual(readFileSync(file, "utf8"), PROJECT);
				assert.isFalse(existsSync(lockOf(file)));
				chmodSync(file, 0o644);
			}),
		),
	);

	it.live("an unwritable directory: cannot write, nothing left behind", () =>
		withDir("okfit-io-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => mkdir(join(dir, "ro")));
				const file = join(dir, "ro", "okfit.toml");
				writeFileSync(file, PROJECT);
				chmodSync(join(dir, "ro"), 0o555);
				const error = yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca") })));
				chmodSync(join(dir, "ro"), 0o755);
				assert.instanceOf(error, CheckoutConfigIoError);
				assert.include(messageOf(error), "cannot write");
				clean(messageOf(error), dir);
				assert.deepStrictEqual(readdirSyncSorted(join(dir, "ro")), ["okfit.toml"]);
			}),
		),
	);

	it.live("an unreadable config file: cannot read", () =>
		withDir("okfit-io-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				writeFileSync(file, PROJECT);
				chmodSync(file, 0o000);
				const error = yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca") })));
				chmodSync(file, 0o644);
				assert.instanceOf(error, CheckoutConfigIoError);
				assert.include(messageOf(error), `cannot read ${file}`);
				clean(messageOf(error), dir);
			}),
		),
	);

	it.live("a directory where the config should be: cannot read, in words", () =>
		withDir("okfit-io-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* Effect.promise(() => mkdir(file));
				const error = yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca") })));
				assert.instanceOf(error, CheckoutConfigIoError);
				assert.include(messageOf(error), `cannot read ${file}`);
				clean(messageOf(error), dir);
			}),
		),
	);

	it.live(
		"a config file that is a symbolic link: refused (config-link) with the pointer to the real file, nothing written",
		() =>
			withDir("okfit-io-", (dir) =>
				Effect.gen(function* () {
					yield* Effect.promise(async () => {
						await mkdir(join(dir, "elsewhere"));
						await mkdir(join(dir, "project"));
						await writeFile(join(dir, "elsewhere", "real.toml"), PROJECT);
						await symlink(join(dir, "elsewhere", "real.toml"), join(dir, "project", "okfit.toml"));
					});
					const file = join(dir, "project", "okfit.toml");
					const error = yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca") })));
					assert.instanceOf(error, DeclareCheckoutError);
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "config-link");
					assert.include(
						messageOf(error),
						`${file} is a symbolic link; okfit does not write through links: edit the file it points to, or pass --config <that file>`,
					);
					clean(messageOf(error), dir);
					assert.strictEqual(readFileSync(join(dir, "elsewhere", "real.toml"), "utf8"), PROJECT);
					assert.isFalse(existsSync(lockOf(file)));
				}),
			),
	);
});

describe("declareCheckout: a link the consumer holds above the config is followed", () => {
	it.live("the table lands in the real file behind a symlinked directory and nothing else changes", () =>
		withDir("okfit-link-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "real"));
					await writeFile(join(dir, "real", "okfit.toml"), PROJECT);
					await writeFile(join(dir, "real", "other.txt"), "x");
				});
				symlinkSync(join(dir, "real"), join(dir, "linked"));
				yield* provided(declareCheckout({ file: join(dir, "linked", "okfit.toml"), declaration: declaration("ca") }));
				const text = readFileSync(join(dir, "real", "okfit.toml"), "utf8");
				assert.isTrue(text.startsWith(PROJECT));
				assert.include(text, "[checkouts.ca]");
				assert.deepStrictEqual(readdirSyncSorted(join(dir, "real")), ["okfit.toml", "other.txt"]);
				assert.strictEqual(readFileSync(join(dir, "real", "other.txt"), "utf8"), "x");
				assert.isTrue(existsSync(join(dir, "linked")));
			}),
		),
	);
});

describe("declareCheckout: one lock per project, validation under it", () => {
	const world = Layer.mergeAll(recordingMounts().layer, GitAndPlatform);

	it.live(
		"the same name added to the project file and to the local file at once: exactly one wins, the other is name-exists",
		() =>
			withDir("okfit-lock-", (dir) =>
				Effect.gen(function* () {
					for (let round = 0; round < 8; round++) {
						const root = join(dir, `r${String(round)}`);
						yield* Effect.promise(() => mkdir(root));
						const file = join(root, "okfit.toml");
						writeFileSync(file, PROJECT);
						const attempt = (local: boolean) => {
							const target = local ? localConfigPath(file) : file;
							return Effect.result(
								declareCheckout({
									file: target,
									lockFile: file,
									declaration: declaration("dup"),
									check: Effect.flatMap(resolvedAt(root), (resolved) =>
										validateDeclaration({ resolved, declaration: declaration("dup"), local }),
									),
								}),
							);
						};
						const [project, local] = yield* Effect.all([attempt(false), attempt(true)], { concurrency: 2 }).pipe(
							Effect.provide(world),
						);
						const wins = [project, local].filter((result) => result._tag === "Success").length;
						assert.strictEqual(wins, 1, `round ${String(round)}: ${String(wins)} succeeded`);
						const loser = [project, local].find((result) => result._tag === "Failure");
						if (loser?._tag === "Failure") {
							assert.instanceOf(loser.failure, DeclareCheckoutError);
							if (loser.failure instanceof DeclareCheckoutError) assert.strictEqual(loser.failure.code, "name-exists");
						}
						const both = [file, localConfigPath(file)].filter(
							(candidate) => existsSync(candidate) && readFileSync(candidate, "utf8").includes("[checkouts.dup]"),
						);
						assert.strictEqual(both.length, 1, `round ${String(round)}: the name is in ${String(both.length)} files`);
						assert.isFalse(existsSync(lockOf(file)));
						assert.isFalse(existsSync(lockOf(localConfigPath(file))));
					}
				}),
			),
	);

	it.live("a refusal under the lock leaves the lock gone and both files byte-identical", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				writeFileSync(file, `${PROJECT}\n[checkouts.dup]\nrepo = "o/d"\npath = "d"\nkind = "clone"\n`);
				const before = readFileSync(file, "utf8");
				const error = yield* Effect.flip(
					declareCheckout({
						file: localConfigPath(file),
						lockFile: file,
						declaration: declaration("dup"),
						check: Effect.flatMap(resolvedAt(dir), (resolved) =>
							validateDeclaration({ resolved, declaration: declaration("dup"), local: true }),
						),
					}).pipe(Effect.provide(world)),
				);
				assert.instanceOf(error, DeclareCheckoutError);
				assert.strictEqual(readFileSync(file, "utf8"), before);
				assert.isFalse(existsSync(localConfigPath(file)));
				assert.isFalse(existsSync(lockOf(file)));
			}),
		),
	);
});

describe("declareCheckout: a project config that is gone is never created", () => {
	it.live(
		"an absent project file: exit-1 error for it and for a local edit under its lock, nothing created, no lock",
		() =>
			withDir("okfit-lock-", (dir) =>
				Effect.gen(function* () {
					const file = join(dir, "okfit.toml");
					const error = yield* Effect.flip(
						provided(declareCheckout({ file, declaration: declaration("ca"), mayCreate: false })),
					);
					assert.instanceOf(error, CheckoutConfigGoneError);
					assert.strictEqual(error.message, `${file} no longer exists; nothing was written`);
					assert.isFalse(existsSync(file));
					assert.isFalse(existsSync(lockOf(file)));
					const local = join(dir, "okfit.local.toml");
					// the local file is edited under the project config's lock, and the project config is gone too: no edit
					const localError = yield* Effect.flip(
						provided(declareCheckout({ file: local, lockFile: file, declaration: declaration("ca"), mayCreate: true })),
					);
					assert.instanceOf(localError, CheckoutConfigGoneError);
					assert.strictEqual(localError.message, `${file} no longer exists; nothing was written`);
					assert.isFalse(existsSync(local));
					assert.isFalse(existsSync(file));
					assert.isFalse(existsSync(lockOf(file)));
					// control: with the project config there, the local file is created
					writeFileSync(file, "");
					yield* provided(
						declareCheckout({ file: local, lockFile: file, declaration: declaration("ca"), mayCreate: true }),
					);
					assert.include(readFileSync(local, "utf8"), "[checkouts.ca]");
				}),
			),
	);
});

describe("declareCheckout: a leftover lock says which file to delete", () => {
	const held = (dir: string, content: string | undefined) =>
		Effect.gen(function* () {
			const file = join(dir, "okfit.toml");
			writeFileSync(file, PROJECT);
			if (content !== undefined) writeFileSync(lockOf(file), content);
			return {
				file,
				error: yield* Effect.flip(provided(declareCheckout({ file, declaration: declaration("ca"), lock: FAST }))),
			};
		});

	it.live("whatever the lock holds (even escape sequences or a huge file): the same sentence, nothing echoed", () =>
		withDir("okfit-lock-", (dir) =>
			Effect.gen(function* () {
				for (const content of [
					"\u001b[31mhello\u001b[0m",
					"x".repeat(100_000),
					"4242 2026-01-01T00:00:00.000Z\n",
					"\u0000\u0001\u0002",
				]) {
					const { file, error } = yield* held(dir, content);
					assert.instanceOf(error, CheckoutConfigLockedError);
					assert.strictEqual(
						error.message,
						`another okfit process is editing ${file} (lock ${lockOf(file)}); if none is running, delete the lock file`,
					);
					rmSync(lockOf(file));
				}
			}),
		),
	);

	it.live(
		"a directory or a link in the lock's place: the kit's exclusive create fails on it, so it reads as a held lock",
		() =>
			withDir("okfit-lock-", (dir) =>
				Effect.gen(function* () {
					const file = join(dir, "okfit.toml");
					writeFileSync(file, PROJECT);
					mkdirSync(lockOf(file));
					const asDirectory = yield* Effect.flip(
						provided(declareCheckout({ file, declaration: declaration("ca"), lock: FAST })),
					);
					assert.instanceOf(asDirectory, CheckoutConfigLockedError);
					assert.strictEqual(
						asDirectory.message,
						`another okfit process is editing ${file} (lock ${lockOf(file)}); if none is running, delete the lock file`,
					);
					assert.isTrue(existsSync(lockOf(file)), "the directory is not removed");
					rmSync(lockOf(file), { recursive: true });
					writeFileSync(join(dir, "elsewhere"), "x");
					symlinkSync(join(dir, "elsewhere"), lockOf(file));
					const asLink = yield* Effect.flip(
						provided(declareCheckout({ file, declaration: declaration("ca"), lock: FAST })),
					);
					assert.instanceOf(asLink, CheckoutConfigLockedError);
					assert.strictEqual(readFileSync(join(dir, "elsewhere"), "utf8"), "x");
					assert.strictEqual(readFileSync(file, "utf8"), PROJECT);
				}),
			),
	);
});
