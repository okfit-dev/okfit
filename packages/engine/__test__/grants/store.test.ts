import { chmod, mkdir, readFile, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect } from "effect";
import type { ProfileGrant } from "../../src/grants/store.js";
import {
	GRANTS_FILE_NAME,
	MAX_GRANTS,
	MAX_GRANTS_BYTES,
	MAX_GRANT_PROFILES,
	mergeGrant,
	pruneGrants,
	readGrants,
	recordGrant,
	removeAllGrants,
	removeGrant,
} from "../../src/grants/store.js";
import { CheckoutLockProcess } from "../../src/submit/lock.js";
import { withDir } from "../utils/git.js";
import { entryNamed, ownedByAnother } from "../utils/owner.js";
import { TestPlatform } from "../utils/platform.js";

const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);

const grantFor = (root: string, overrides: Partial<ProfileGrant> = {}): ProfileGrant => ({
	root,
	at: "2026-12-20T22:00:00Z",
	mode: "pinned",
	owner: null,
	profiles: [{ manifest: "profiles/x/okfit-profile.toml", module: "profiles/x/checks.js", digest: DIGEST }],
	...overrides,
});

const fileText = (grants: ReadonlyArray<unknown>, version: unknown = 1): string =>
	`${JSON.stringify({ version, grants })}\n`;

/** A data directory (mode 0700) with the grants file `text` in it (mode 0600), and the file's path. */
const withFile = <A, E, R>(text: string | undefined, body: (file: string, dir: string) => Effect.Effect<A, E, R>) =>
	withDir("okfit-grants-", (base) =>
		Effect.gen(function* () {
			const dir = join(base, "okfit");
			const file = join(dir, GRANTS_FILE_NAME);
			yield* Effect.promise(async () => {
				await mkdir(dir, { mode: 0o700 });
				await chmod(dir, 0o700);
				if (text !== undefined) {
					await writeFile(file, text, { mode: 0o600 });
					await chmod(file, 0o600);
				}
			});
			return yield* body(file, dir);
		}),
	);

const unusable = (file: string) =>
	Effect.gen(function* () {
		const read = yield* readGrants(file);
		if (read._tag !== "Unusable") return yield* Effect.die(`expected Unusable, got ${read._tag}`);
		return read.why;
	});

describe("readGrants", { timeout: 60_000 }, () => {
	it.effect("an absent file is Absent", () =>
		withFile(undefined, (file) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* readGrants(file), { _tag: "Absent" });
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("an absent data directory is Absent too", () =>
		withDir("okfit-grants-", (base) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* readGrants(join(base, "okfit", GRANTS_FILE_NAME)), { _tag: "Absent" });
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a valid file is Read, decoded whole", () =>
		withFile(
			fileText([grantFor("/work/repo"), grantFor("/work/other", { mode: "track", owner: 0, profiles: [] })]),
			(file) =>
				Effect.gen(function* () {
					const read = yield* readGrants(file);
					assert.strictEqual(read._tag, "Read");
					if (read._tag !== "Read") return;
					assert.deepStrictEqual(
						read.file.grants.map((g) => [g.root, g.mode, g.owner, g.profiles.length]),
						[
							["/work/repo", "pinned", null, 1],
							["/work/other", "track", 0, 0],
						],
					);
				}),
		).pipe(Effect.provide(TestPlatform)),
	);

	const refused = (name: string, text: string, includes: string) =>
		it.effect(`is Unusable: ${name}`, () =>
			withFile(text, (file) =>
				Effect.gen(function* () {
					assert.include(yield* unusable(file), includes);
				}),
			).pipe(Effect.provide(TestPlatform)),
		);

	refused("not JSON", "{ not json", "not valid JSON");
	refused("an excess key at the top", `${JSON.stringify({ version: 1, grants: [], extra: 1 })}\n`, "grants format");
	refused("an excess key in a grant", fileText([{ ...grantFor("/work/repo"), extra: true }]), "grants format");
	refused("version 2", fileText([], 2), "version");
	refused("a relative root", fileText([grantFor("work/repo")]), "grants format");
	refused("a root with a dot segment", fileText([grantFor("/work/../repo")]), "grants format");
	refused(
		"a manifest with ..",
		fileText([
			grantFor("/work/repo", { profiles: [{ manifest: "../x/okfit-profile.toml", module: "m.js", digest: DIGEST }] }),
		]),
		"grants format",
	);
	refused(
		"an absolute module",
		fileText([
			grantFor("/work/repo", { profiles: [{ manifest: "a/okfit-profile.toml", module: "/m.js", digest: DIGEST }] }),
		]),
		"grants format",
	);
	refused(
		"a backslash in a manifest path",
		fileText([
			grantFor("/work/repo", { profiles: [{ manifest: "a\\okfit-profile.toml", module: "m.js", digest: DIGEST }] }),
		]),
		"grants format",
	);
	refused(
		"a digest that is not sha256 hex",
		fileText([grantFor("/work/repo", { profiles: [{ manifest: "a/m.toml", module: "m.js", digest: "zz" }] })]),
		"grants format",
	);
	refused("a mode that is neither", fileText([{ ...grantFor("/work/repo"), mode: "any" }]), "grants format");
	refused("one root twice", fileText([grantFor("/work/repo"), grantFor("/work/repo")]), "twice");
	refused(
		"more grants than the limit",
		fileText(Array.from({ length: MAX_GRANTS + 1 }, (_, index) => grantFor(`/work/r${index}`, { profiles: [] }))),
		`${MAX_GRANTS}`,
	);
	refused(
		"more profiles in a grant than the limit",
		fileText([
			grantFor("/work/repo", {
				profiles: Array.from({ length: MAX_GRANT_PROFILES + 1 }, (_, index) => ({
					manifest: `p${index}/okfit-profile.toml`,
					module: `p${index}/m.js`,
					digest: DIGEST,
				})),
			}),
		]),
		`${MAX_GRANT_PROFILES}`,
	);
	refused("larger than the byte cap", `${fileText([])}${" ".repeat(MAX_GRANTS_BYTES)}`, "larger than");

	it.effect("is Unusable: a link at the file", () =>
		withFile(undefined, (file, dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await writeFile(join(dir, "elsewhere.json"), fileText([]), { mode: 0o600 });
					await symlink(join(dir, "elsewhere.json"), file);
				});
				assert.include(yield* unusable(file), "link");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect(
		"is Unusable: the data directory is a link, even to a directory the user owns, and a write refuses too",
		() =>
			withDir("okfit-grants-", (base) =>
				Effect.gen(function* () {
					const real = join(base, "real");
					const linked = join(base, "okfit");
					const file = join(linked, GRANTS_FILE_NAME);
					yield* Effect.promise(async () => {
						await mkdir(real, { mode: 0o700 });
						await chmod(real, 0o700);
						await writeFile(join(real, GRANTS_FILE_NAME), fileText([grantFor("/work/a")]), { mode: 0o600 });
						await symlink(real, linked);
					});
					const read = yield* readGrants(file);
					assert.strictEqual(read._tag, "Unusable");
					if (read._tag === "Unusable") assert.include(read.fix, "real directory");
					const error = yield* Effect.flip(recordGrant(file, grantFor("/work/b")));
					assert.strictEqual(error.reason, "unusable");
				}),
			).pipe(Effect.provide(TestPlatform)),
	);

	it.effect(
		"is Unusable: the data directory is a link and holds no grants file (not Absent: the grant command would refuse too)",
		() =>
			withDir("okfit-grants-", (base) =>
				Effect.gen(function* () {
					const real = join(base, "real");
					const linked = join(base, "okfit");
					const file = join(linked, GRANTS_FILE_NAME);
					yield* Effect.promise(async () => {
						await mkdir(real, { mode: 0o700 });
						await chmod(real, 0o700);
						await symlink(real, linked);
					});
					const read = yield* readGrants(file);
					assert.strictEqual(read._tag, "Unusable");
					if (read._tag === "Unusable") {
						assert.include(read.why, "link");
						assert.include(read.fix, "real directory");
					}
					const error = yield* Effect.flip(recordGrant(file, grantFor("/work/b")));
					assert.strictEqual(error.reason, "unusable");
				}),
			).pipe(Effect.provide(TestPlatform)),
	);

	it.effect.skipIf(process.platform === "win32")(
		"is Unusable: a world-writable data directory with no grants file in it",
		() =>
			withFile(undefined, (file, dir) =>
				Effect.gen(function* () {
					yield* Effect.promise(() => chmod(dir, 0o777));
					const why = yield* unusable(file);
					assert.include(why, "directory");
					assert.include(why, "writable by");
				}),
			).pipe(Effect.provide(TestPlatform)),
	);

	it.effect(
		"is Absent when the data directory is a real directory of the user and holds no file, or does not exist",
		() =>
			Effect.gen(function* () {
				yield* withFile(undefined, (file) =>
					Effect.gen(function* () {
						assert.strictEqual((yield* readGrants(file))._tag, "Absent");
					}),
				);
				yield* withDir("okfit-grants-", (base) =>
					Effect.gen(function* () {
						assert.strictEqual((yield* readGrants(join(base, "okfit", GRANTS_FILE_NAME)))._tag, "Absent");
					}),
				);
			}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("is Unusable: the file is a directory", () =>
		withFile(undefined, (file) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => mkdir(file));
				assert.include(yield* unusable(file), "regular file");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("is Unusable: owned by another user", () =>
		withFile(fileText([]), (file) =>
			Effect.gen(function* () {
				const why = yield* ownedByAnother(entryNamed(GRANTS_FILE_NAME))(unusable(file));
				assert.include(why, "owned by another user");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("is Unusable: its directory is owned by another user", () =>
		withFile(fileText([]), (file, dir) =>
			Effect.gen(function* () {
				const why = yield* ownedByAnother((path) => path === dir)(unusable(file));
				assert.include(why, "directory");
				assert.include(why, "owned by another user");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect.skipIf(process.platform === "win32")("is Unusable: a group-writable file", () =>
		withFile(fileText([]), (file) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => chmod(file, 0o664));
				const why = yield* unusable(file);
				assert.include(why, "writable by");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect.skipIf(process.platform === "win32")("is Unusable: a world-writable directory (0777)", () =>
		withFile(fileText([]), (file, dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => chmod(dir, 0o777));
				const why = yield* unusable(file);
				assert.include(why, "directory");
				assert.include(why, "writable by");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});

describe("recordGrant", { timeout: 60_000 }, () => {
	it.effect.skipIf(process.platform === "win32")("creates the file with mode 0600 in a directory with mode 0700", () =>
		withDir("okfit-grants-", (base) =>
			Effect.gen(function* () {
				const dir = join(base, "okfit");
				const file = join(dir, GRANTS_FILE_NAME);
				assert.strictEqual(yield* recordGrant(file, grantFor("/work/repo")), "recorded");
				const modes = yield* Effect.promise(async () => [
					(await stat(dir)).mode & 0o777,
					(await stat(file)).mode & 0o777,
				]);
				assert.deepStrictEqual(modes, [0o700, 0o600]);
				const read = yield* readGrants(file);
				assert.strictEqual(read._tag, "Read");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("recording the same grant again is unchanged and keeps the first time", () =>
		withFile(undefined, (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* recordGrant(file, grantFor("/work/repo")), "recorded");
				const before = yield* Effect.promise(() => readFile(file, "utf8"));
				assert.strictEqual(
					yield* recordGrant(file, grantFor("/work/repo", { at: "2027-01-01T00:00:00Z" })),
					"unchanged",
				);
				assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), before);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a changed digest replaces the grant of that root and keeps every other grant", () =>
		withFile(fileText([grantFor("/work/a"), grantFor("/work/b")]), (file) =>
			Effect.gen(function* () {
				const changed = grantFor("/work/a", {
					profiles: [
						{ manifest: "profiles/x/okfit-profile.toml", module: "profiles/x/checks.js", digest: OTHER_DIGEST },
					],
				});
				assert.strictEqual(yield* recordGrant(file, changed), "recorded");
				const read = yield* readGrants(file);
				assert.strictEqual(read._tag, "Read");
				if (read._tag !== "Read") return;
				assert.deepStrictEqual(
					read.file.grants.map((g) => [g.root, g.profiles[0]?.digest]),
					[
						["/work/a", OTHER_DIGEST],
						["/work/b", DIGEST],
					],
				);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	const pin = (name: string, digest = DIGEST) => ({
		manifest: `profiles/${name}/okfit-profile.toml`,
		module: `profiles/${name}/checks.js`,
		digest,
	});

	it.effect(
		"a pinned grant on a root that holds a pinned grant keeps the profiles it does not name and replaces the ones it does",
		() =>
			withFile(fileText([grantFor("/work/a", { profiles: [pin("x"), pin("y")] })]), (file) =>
				Effect.gen(function* () {
					const next = grantFor("/work/a", { profiles: [pin("y", OTHER_DIGEST), pin("z")] });
					assert.strictEqual(yield* recordGrant(file, next), "recorded");
					const read = yield* readGrants(file);
					if (read._tag !== "Read") return yield* Effect.die("expected Read");
					assert.deepStrictEqual(
						read.file.grants[0]?.profiles.map((p) => [p.manifest, p.digest]),
						[
							[pin("x").manifest, DIGEST],
							[pin("y").manifest, OTHER_DIGEST],
							[pin("z").manifest, DIGEST],
						],
					);
				}),
			).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a change of mode, or of owner, replaces the whole grant and keeps nothing", () =>
		withFile(fileText([grantFor("/work/a", { profiles: [pin("x")] })]), (file) =>
			Effect.gen(function* () {
				assert.strictEqual(
					yield* recordGrant(file, grantFor("/work/a", { owner: 7, profiles: [pin("y")] })),
					"recorded",
				);
				const read = yield* readGrants(file);
				if (read._tag !== "Read") return yield* Effect.die("expected Read");
				assert.deepStrictEqual(
					read.file.grants[0]?.profiles.map((p) => p.manifest),
					[pin("y").manifest],
				);
				assert.strictEqual(
					yield* recordGrant(file, grantFor("/work/a", { owner: 7, mode: "track", profiles: [pin("z")] })),
					"recorded",
				);
				const again = yield* readGrants(file);
				if (again._tag !== "Read") return yield* Effect.die("expected Read");
				assert.deepStrictEqual(
					again.file.grants[0]?.profiles.map((p) => p.manifest),
					[pin("z").manifest],
				);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("mergeGrant names what is kept and why a grant is replaced whole", () =>
		Effect.sync(() => {
			const existing = grantFor("/work/a", { profiles: [pin("x"), pin("y")] });
			const merged = mergeGrant(existing, grantFor("/work/a", { profiles: [pin("y", OTHER_DIGEST)] }));
			assert.deepStrictEqual(
				merged.kept.map((p) => p.manifest),
				[pin("x").manifest],
			);
			assert.isNull(merged.replaces);
			assert.deepStrictEqual(mergeGrant(existing, grantFor("/work/a", { mode: "track" })).replaces, {
				reason: "mode",
				was: "pinned",
				now: "track",
			});
			assert.deepStrictEqual(mergeGrant(existing, grantFor("/work/a", { owner: 3 })).replaces, {
				reason: "owner",
				was: "none",
				now: "uid 3",
			});
			assert.deepStrictEqual(mergeGrant(undefined, existing).kept, []);
		}),
	);

	it.effect("a mode change is recorded, not unchanged", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* recordGrant(file, grantFor("/work/a", { mode: "track" })), "recorded");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("refuses the 1025th grant with reason limit and writes nothing", () =>
		withFile(
			fileText(Array.from({ length: MAX_GRANTS }, (_, index) => grantFor(`/work/r${index}`, { profiles: [] }))),
			(file) =>
				Effect.gen(function* () {
					const before = yield* Effect.promise(() => readFile(file, "utf8"));
					const error = yield* Effect.flip(recordGrant(file, grantFor("/work/new")));
					assert.strictEqual(error.reason, "limit");
					assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), before);
				}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("never overwrites a malformed file: reason unusable, bytes untouched", () =>
		withFile("{ not json", (file) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(recordGrant(file, grantFor("/work/repo")));
				assert.strictEqual(error.reason, "unusable");
				assert.include(error.message, "not valid JSON");
				assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), "{ not json");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect.skipIf(process.platform === "win32")(
		"an existing data directory that others can write is refused before the write, with the directory's own remedy",
		() =>
			withFile(undefined, (file, dir) =>
				Effect.gen(function* () {
					yield* Effect.promise(() => chmod(dir, 0o775));
					const error = yield* Effect.flip(recordGrant(file, grantFor("/work/repo")));
					assert.strictEqual(error.reason, "unusable");
					assert.include(error.message, "directory");
					assert.include(error.message, "writable by group or other");
					assert.include(error.message, `chmod go-w ${dir}`);
					assert.notInclude(error.message, "delete");
					assert.isFalse(
						yield* Effect.promise(() =>
							stat(file).then(
								() => true,
								() => false,
							),
						),
					);
				}),
			).pipe(Effect.provide(TestPlatform)),
	);

	it.effect.skipIf(process.platform === "win32")(
		"a file in a directory that others can write is refused, the remedy naming the directory and not the file",
		() =>
			withFile(fileText([]), (file, dir) =>
				Effect.gen(function* () {
					yield* Effect.promise(() => chmod(dir, 0o775));
					const error = yield* Effect.flip(recordGrant(file, grantFor("/work/repo")));
					assert.strictEqual(error.reason, "unusable");
					assert.include(error.message, `chmod go-w ${dir}`);
					assert.notInclude(error.message, "delete");
					const read = yield* readGrants(file);
					assert.strictEqual(read._tag, "Unusable");
					if (read._tag === "Unusable") assert.include(read.fix, `chmod go-w ${dir}`);
				}),
			).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a malformed file's remedy is still to move it aside or delete it", () =>
		withFile("{ not json", (file) =>
			Effect.gen(function* () {
				const read = yield* readGrants(file);
				assert.strictEqual(read._tag, "Unusable");
				if (read._tag === "Unusable") assert.include(read.fix, "delete it");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.live("a held lock fails with reason locked and names the lock", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(`${file}.lock`, ""));
				const error = yield* Effect.flip(recordGrant(file, grantFor("/work/b"), { lockTimeout: Duration.millis(60) }));
				assert.strictEqual(error.reason, "locked");
				assert.include(error.message, `${GRANTS_FILE_NAME}.lock`);
				const read = yield* readGrants(file);
				assert.strictEqual(read._tag === "Read" ? read.file.grants.length : -1, 1);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect.skipIf(process.platform === "win32")("an update keeps the file's mode 0600", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* recordGrant(file, grantFor("/work/b")), "recorded");
				assert.strictEqual((yield* Effect.promise(() => stat(file))).mode & 0o777, 0o600);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.live("a lock older than the stale age is taken over, so a crashed run never locks untrust out", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				const old = new Date(Date.now() - 60 * 60 * 1000);
				yield* Effect.promise(async () => {
					await writeFile(`${file}.lock`, "");
					await utimes(`${file}.lock`, old, old);
				});
				assert.strictEqual(yield* removeGrant(file, "/work/a"), "removed");
				const gone = yield* Effect.promise(() =>
					stat(`${file}.lock`).then(
						() => false,
						() => true,
					),
				);
				assert.isTrue(gone);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.live("a lock whose recorded holder is no longer running is taken over at once", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(`${file}.lock`, JSON.stringify({ pid: 4242, at: Date.now() })));
				assert.strictEqual(yield* removeGrant(file, "/work/a"), "removed");
			}).pipe(Effect.provideService(CheckoutLockProcess, { pid: 1, isRunning: () => false })),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.live("a lock that is held and fresh fails with the lock's path and the exact remedy", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(`${file}.lock`, ""));
				const error = yield* Effect.flip(removeGrant(file, "/work/a", { lockTimeout: Duration.millis(60) }));
				assert.strictEqual(error.reason, "locked");
				assert.include(error.message, `remove ${file}.lock`);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.live("two concurrent writers both land and the lock is released", () =>
		withFile(undefined, (file) =>
			Effect.gen(function* () {
				yield* Effect.all([recordGrant(file, grantFor("/work/a")), recordGrant(file, grantFor("/work/b"))], {
					concurrency: 2,
				});
				const read = yield* readGrants(file);
				assert.strictEqual(read._tag, "Read");
				if (read._tag !== "Read") return;
				assert.deepStrictEqual(read.file.grants.map((g) => g.root).toSorted(), ["/work/a", "/work/b"]);
				const lock = yield* Effect.promise(() =>
					stat(`${file}.lock`).then(
						() => true,
						() => false,
					),
				);
				assert.isFalse(lock);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});

describe("removeGrant, pruneGrants and removeAllGrants", { timeout: 60_000 }, () => {
	it.effect("removing a root that has no grant is absent and writes nothing", () =>
		withFile(fileText([grantFor("/work/a")]), (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* removeGrant(file, "/work/none"), "absent");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("removing against no file at all is absent and creates no file", () =>
		withFile(undefined, (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* removeGrant(file, "/work/a"), "absent");
				assert.deepStrictEqual(yield* readGrants(file), { _tag: "Absent" });
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("removes the grant of that root and keeps the others", () =>
		withFile(fileText([grantFor("/work/a"), grantFor("/work/b")]), (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* removeGrant(file, "/work/a"), "removed");
				const read = yield* readGrants(file);
				assert.deepStrictEqual(read._tag === "Read" ? read.file.grants.map((g) => g.root) : [], ["/work/b"]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("never rewrites a malformed file", () =>
		withFile("{ not json", (file) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(removeGrant(file, "/work/a"));
				assert.strictEqual(error.reason, "unusable");
				assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), "{ not json");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("prune drops the grants whose root the predicate calls gone, and says which", () =>
		withFile(fileText([grantFor("/work/a"), grantFor("/work/gone"), grantFor("/work/c")]), (file) =>
			Effect.gen(function* () {
				const dropped = yield* pruneGrants(file, (root) => Effect.succeed(root !== "/work/gone"));
				assert.deepStrictEqual(dropped, ["/work/gone"]);
				const read = yield* readGrants(file);
				assert.deepStrictEqual(read._tag === "Read" ? read.file.grants.map((g) => g.root) : [], ["/work/a", "/work/c"]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("remove all empties the file and says how many went", () =>
		withFile(fileText([grantFor("/work/a"), grantFor("/work/b")]), (file) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* removeAllGrants(file), 2);
				const read = yield* readGrants(file);
				assert.deepStrictEqual(read._tag === "Read" ? read.file.grants : ["not read"], []);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});
