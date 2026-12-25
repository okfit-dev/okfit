import { AtomicFile } from "@effected/files";
import type { Duration } from "effect";
import { Effect, FileSystem, Option, Path, Result, Schema } from "effect";
import { ProcessOwner } from "../config/owner.js";
import { untrustedLine } from "../render/plainLine.js";
import { CheckoutLockProcess } from "../submit/lock.js";

/**
 * The file name of the profile-code grants inside the application's data directory.
 *
 * @public
 */
export const GRANTS_FILE_NAME = "profile-grants.json";

/**
 * The most bytes of the grants file okfit reads, and the most it writes: a file past it is unusable, so a write that would
 * grow it past is refused instead of leaving a file no run can read.
 *
 * @public
 */
export const MAX_GRANTS_BYTES = 256 * 1024;

/**
 * The most grants (repositories) the file holds.
 *
 * @public
 */
export const MAX_GRANTS = 1024;

/**
 * The most profiles one grant pins.
 *
 * @public
 */
export const MAX_GRANT_PROFILES = 64;

/** The version of the grants file this okfit reads and writes. */
const GRANTS_VERSION = 1;

/** The longest the writer waits for the file's lock. */
const DEFAULT_LOCK_TIMEOUT: Duration.Input = "5 seconds";

/** A path that is absolute and normalised, in the POSIX or the Windows drive form: no `.` or `..` segment, no empty one, no NUL. */
const isNormalAbsolute = (text: string): boolean => {
	if (text.includes("\0")) return false;
	const segments = (rest: string, separator: string): boolean =>
		rest === "" || rest.split(separator).every((part) => part !== "" && part !== "." && part !== "..");
	if (text.startsWith("/")) return segments(text.slice(1), "/");
	return /^[A-Za-z]:\\/u.test(text) && segments(text.slice(3), "\\");
};

/** A path relative to a root, in POSIX form: no leading separator or drive, no backslash, no `.` or `..` or empty segment, no NUL. */
const isRelativePosix = (text: string): boolean =>
	text !== "" &&
	!text.includes("\\") &&
	!text.includes("\0") &&
	!text.startsWith("/") &&
	!/^[A-Za-z]:/u.test(text) &&
	text.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const AbsolutePath = Schema.String.check(
	Schema.makeFilter(isNormalAbsolute, { expected: "an absolute, normalised path" }),
);
const RelativePath = Schema.String.check(
	Schema.makeFilter(isRelativePosix, { expected: "a relative path with / separators and no .. segment" }),
);
const Sha256Hex = Schema.String.check(
	Schema.makeFilter((text) => /^[0-9a-f]{64}$/u.test(text), { expected: "a sha256 digest in lower-case hex" }),
);
const Timestamp = Schema.String.check(
	Schema.makeFilter((text) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(text), {
		expected: "an ISO 8601 UTC timestamp",
	}),
);
const UserId = Schema.Int.check(Schema.makeFilter((n) => n >= 0, { expected: "a user id" }));

/**
 * One profile a grant pins: its manifest and code module (relative to the granted root, `/` separators) and the loader's
 * revision digest, the sha256 of the manifest text and the module text.
 *
 * @public
 */
export const PinnedProfile = Schema.Struct({
	manifest: RelativePath,
	module: RelativePath,
	digest: Sha256Hex,
});
/** @public */
export type PinnedProfile = typeof PinnedProfile.Type;

/**
 * A profile-code grant: the user allowed the profile code of one repository on this machine. `root` is the real path of the
 * working repository's root (or of the working directory when no repository holds it). `mode` `pinned` runs only the pinned
 * digests, `track` runs whatever the path holds. `owner` is the user id recorded by `--foreign-owner` (`null` for none).
 *
 * @public
 */
export const ProfileGrant = Schema.Struct({
	root: AbsolutePath,
	at: Timestamp,
	mode: Schema.Literals(["pinned", "track"]),
	owner: Schema.NullOr(UserId),
	profiles: Schema.Array(PinnedProfile),
});
/** @public */
export type ProfileGrant = typeof ProfileGrant.Type;

/**
 * The grants file: a version and the grants.
 *
 * @public
 */
export const ProfileGrantsFile = Schema.Struct({
	version: Schema.Literal(GRANTS_VERSION),
	grants: Schema.Array(ProfileGrant),
});
/** @public */
export type ProfileGrantsFile = typeof ProfileGrantsFile.Type;

const decodeFile = Schema.decodeUnknownResult(ProfileGrantsFile, { onExcessProperty: "error" });

/**
 * What reading the grants file found: no file (`Absent`, which is no finding), the grants (`Read`), or a file that cannot be
 * trusted (`Unusable`, with `why` as words that follow the file's name: "is owned by another user", and `fix` as the words
 * that say what to do about that cause: delete a malformed file, but remove the write permission of a directory others can
 * write), which grants nothing.
 *
 * @public
 */
export type GrantRead =
	| { readonly _tag: "Absent" }
	| { readonly _tag: "Read"; readonly file: ProfileGrantsFile }
	| { readonly _tag: "Unusable"; readonly why: string; readonly fix: string };

/**
 * What to do about a file that cannot be trusted: it is the file that is wrong, so it goes.
 *
 * @internal
 */
export const FILE_FIX = "move it aside or delete it";

/**
 * A write to the grants file did not happen: `unusable` (the file cannot be trusted, and is never overwritten), `locked`
 * (another run holds the lock), `limit` (the write would pass a bound) or `write-failed`. `message` is one line of words
 * with no file content in it.
 *
 * @public
 */
export class GrantStoreError extends Schema.TaggedError<GrantStoreError>()("GrantStoreError", {
	reason: Schema.Literals(["unusable", "locked", "limit", "write-failed"]),
	path: Schema.String,
	message: Schema.String,
}) {}

/**
 * The grants a text holds, or the words that say why it is not a grants file. Never echoes the text.
 */
const parseGrants = (text: string): Result.Result<ProfileGrantsFile, string> => {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return Result.fail("is not valid JSON");
	}
	if (typeof json === "object" && json !== null && !Array.isArray(json) && "version" in json) {
		const version = (json as { readonly version: unknown }).version;
		if (typeof version === "number" && version !== GRANTS_VERSION) {
			return Result.fail(`has version ${version}, and this okfit reads version ${GRANTS_VERSION}`);
		}
	}
	const decoded = decodeFile(json);
	if (Result.isFailure(decoded)) return Result.fail("does not match the profile-grants format");
	const file = decoded.success;
	if (file.grants.length > MAX_GRANTS) return Result.fail(`holds more than ${MAX_GRANTS} grants`);
	if (file.grants.some((grant) => grant.profiles.length > MAX_GRANT_PROFILES)) {
		return Result.fail(`pins more than ${MAX_GRANT_PROFILES} profiles in one grant`);
	}
	if (new Set(file.grants.map((grant) => grant.root)).size !== file.grants.length) {
		return Result.fail("lists one root twice");
	}
	return Result.succeed(file);
};

/** The file as it is written: tab-indented JSON and a newline. */
const encodeFile = (file: ProfileGrantsFile): string => `${JSON.stringify(file, null, "\t")}\n`;

const EMPTY: ProfileGrantsFile = { version: GRANTS_VERSION, grants: [] };

/** An unusable file: the file itself is the problem, so the fix is to move it aside or delete it. */
const unusableFile = (why: string): GrantRead => ({ _tag: "Unusable", why, fix: FILE_FIX });

/**
 * What is wrong with the directory that holds the grants file, as an `Unusable` that names the directory in its fix, or
 * `undefined` when it can be trusted: a real directory (not a link), owned by the user, that group and other cannot write. Where
 * the platform has no user id the ownership and mode checks are skipped, as for the file.
 */
const directoryProblem = (
	dir: string,
	uid: number | undefined,
): Effect.Effect<{ readonly why: string; readonly fix: string } | undefined, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const shown = untrustedLine(dir);
		const problem = (why: string, fix: string) => ({ why, fix });
		const parent = yield* Effect.result(fs.lstat(dir));
		if (Result.isFailure(parent)) {
			return problem(
				"has a directory that cannot be inspected",
				`make ${shown} a directory you own, then run the command again`,
			);
		}
		if (parent.success.type === "SymbolicLink") {
			return problem(
				"has a directory that is a link",
				`okfit does not follow a link to its data directory: make ${shown} a real directory you own (or point XDG_DATA_HOME at one)`,
			);
		}
		if (parent.success.type !== "Directory") {
			return problem("has a directory that is not a directory", `replace ${shown} with a directory you own`);
		}
		if (uid !== undefined) {
			if (Option.getOrUndefined(parent.success.uid) !== uid) {
				return problem(
					"has a directory owned by another user",
					`use a data directory you own: ${shown} belongs to someone else (set XDG_DATA_HOME to one of yours)`,
				);
			}
			if ((parent.success.mode & 0o022) !== 0) {
				return problem(
					"has a directory writable by group or other",
					`remove group and other write permission from the directory (chmod go-w ${shown})`,
				);
			}
		}
		return undefined;
	});

/**
 * Reads the grants file with every check a file that grants code to a repository must pass: a regular file (a link is
 * refused, never followed), owned by the current user, not writable by group or other, in a directory with the same
 * properties (a data directory that fails them is `Unusable` even when no file is in it), at most {@link MAX_GRANTS_BYTES} bytes, valid UTF-8 JSON that matches the strict format. Never throws and
 * never fails: a file that cannot be trusted is `Unusable` and grants nothing. Takes no lock.
 *
 * @remarks
 * Ownership and mode are judged with the user id a front end provides ({@link ProcessOwner}). A platform that has no user id
 * (Windows, through `processOwnerOf(undefined)`) skips the ownership and mode checks: the limit is written down in the
 * Decision. A consumer that provides no owner at all gets `Unusable`: nothing is shown to be the user's.
 *
 * @public
 */
export const readGrants = (file: string): Effect.Effect<GrantRead, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = path.dirname(file);
		const info = yield* Effect.result(fs.lstat(file));
		const { uid, workingDirectory } = yield* ProcessOwner;
		if (Result.isFailure(info)) {
			if (info.failure.reason._tag !== "NotFound") return unusableFile("cannot be inspected");
			// No file: absent only when a grant could be written here. A data directory that is a link, or that others may
			// write, is unusable whether or not a file is inside it, so the user is not sent to a command that fails.
			const here = yield* Effect.result(fs.lstat(dir));
			if (Result.isFailure(here)) {
				return here.failure.reason._tag === "NotFound"
					? ({ _tag: "Absent" } as const)
					: unusableFile("cannot be inspected");
			}
			const problem = yield* directoryProblem(dir, uid);
			return problem === undefined ? ({ _tag: "Absent" } as const) : ({ _tag: "Unusable", ...problem } as const);
		}
		if (uid === undefined && workingDirectory !== true) {
			return unusableFile("cannot be trusted, because the process owner is not known");
		}
		if (info.success.type === "SymbolicLink") return unusableFile("is a link, which okfit does not follow");
		if (info.success.type !== "File") return unusableFile("is not a regular file");
		const parent = yield* directoryProblem(dir, uid);
		if (parent !== undefined) return { _tag: "Unusable", ...parent } as const;
		if (uid !== undefined) {
			if (Option.getOrUndefined(info.success.uid) !== uid) return unusableFile("is owned by another user");
			if ((info.success.mode & 0o022) !== 0) return unusableFile("is writable by group or other");
		}
		const bytes = yield* Effect.result(AtomicFile.readBytes(file, { maxBytes: MAX_GRANTS_BYTES, confineTo: dir }));
		if (Result.isFailure(bytes)) {
			return unusableFile(
				bytes.failure._tag === "AtomicFileNotRegularError"
					? "is not a regular file"
					: "could not be read, or is a link that okfit does not follow",
			);
		}
		if (bytes.success.truncated) return unusableFile(`is larger than ${MAX_GRANTS_BYTES / 1024} KiB`);
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.success.bytes);
		} catch {
			return unusableFile("is not valid UTF-8");
		}
		const parsed = parseGrants(text);
		return Result.isFailure(parsed) ? unusableFile(parsed.failure) : ({ _tag: "Read", file: parsed.success } as const);
	}).pipe(Effect.orElseSucceed((): GrantRead => unusableFile("cannot be inspected")));

/** What a writer may change: the grants it is handed, and the value its caller learns. */
interface Change<A> {
	readonly grants: ReadonlyArray<ProfileGrant>;
	readonly value: A;
}

/**
 * The one write path: reads the file as {@link readGrants} does (an unusable file is never touched), creates it with mode
 * 0600 in a directory with mode 0700 when it is absent and `create` says so, and updates it under the lock, atomically,
 * confined to its directory so a link at the file is refused. `change` sees the grants read under the lock.
 */
const modify = <A, R>(
	file: string,
	options: { readonly create: boolean; readonly lockTimeout?: Duration.Input | undefined },
	change: (grants: ReadonlyArray<ProfileGrant>) => Effect.Effect<Change<A>, GrantStoreError, R>,
): Effect.Effect<A, GrantStoreError, R | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = path.dirname(file);
		const fail = (reason: GrantStoreError["reason"], message: string) =>
			new GrantStoreError({ reason, path: file, message });
		const read = yield* readGrants(file);
		if (read._tag === "Unusable") {
			return yield* fail("unusable", `the profile-grants file ${read.why}, so it is not changed: ${read.fix}`);
		}
		if (read._tag === "Absent") {
			if (!options.create) {
				const answer = yield* change([]);
				return answer.value;
			}
			yield* fs.makeDirectory(path.dirname(dir), { recursive: true }).pipe(Effect.ignore);
			yield* fs
				.makeDirectory(dir, { mode: 0o700 })
				.pipe(
					Effect.catch((error) =>
						error.reason._tag === "AlreadyExists" ? Effect.void : Effect.fail(fail("write-failed", error.message)),
					),
				);
			// A directory that already existed was not made by us: judge it as a later read will, so a grant is never written
			// where no run could count it (and the fix names the directory, not the file).
			const { uid, workingDirectory } = yield* ProcessOwner;
			const problem =
				uid === undefined && workingDirectory !== true
					? {
							why: "cannot be trusted, because the process owner is not known",
							fix: "run okfit from a front end that knows which user it is",
						}
					: yield* directoryProblem(dir, uid);
			if (problem !== undefined) {
				return yield* fail(
					"unusable",
					`the profile-grants file ${problem.why}, so nothing was recorded: ${problem.fix}`,
				);
			}
			yield* AtomicFile.create(file, encodeFile(EMPTY), { mode: 0o600, confineTo: dir }).pipe(
				Effect.catchTag("AtomicFileExistsError", () => Effect.void),
				Effect.catchTag("AtomicFileCreateError", (error) => Effect.fail(fail("write-failed", error.message))),
			);
		}
		let value: A | undefined;
		const proc = yield* CheckoutLockProcess;
		const lock = `${file}.lock`;
		// Read, change and write under the kit's lock, which breaks a stale one: a holder that is no longer running, or one older
		// than the stale age, loses it. A crashed run must never leave the grants file (and `okfit untrust`) locked.
		const update = Effect.gen(function* () {
			const { text } = yield* AtomicFile.readText(file, { confineTo: dir });
			const current = parseGrants(text);
			if (Result.isFailure(current)) {
				return yield* fail("unusable", `the profile-grants file ${current.failure}, so it is not changed`);
			}
			const answer = yield* change(current.success.grants);
			value = answer.value;
			const next = encodeFile({ version: GRANTS_VERSION, grants: answer.grants });
			if (new TextEncoder().encode(next).length > MAX_GRANTS_BYTES) {
				return yield* fail(
					"limit",
					`the profile-grants file would pass ${MAX_GRANTS_BYTES / 1024} KiB, so nothing was recorded: run \`okfit untrust --prune\``,
				);
			}
			yield* AtomicFile.write(file, next, { confineTo: dir });
		});
		yield* AtomicFile.withLock(lock, update, {
			confineTo: dir,
			owner: { pid: proc.pid, isAlive: proc.isRunning },
			timeout: options.lockTimeout ?? DEFAULT_LOCK_TIMEOUT,
		}).pipe(
			Effect.catchTag("AtomicFileLockBusyError", (error) =>
				Effect.fail(
					fail(
						"locked",
						`another okfit holds the profile-grants lock ${error.lock}; try again, or, if no other okfit is running, remove ${error.lock}`,
					),
				),
			),
			Effect.catchTag("AtomicFileLockConflictError", () =>
				Effect.fail(
					fail(
						"locked",
						`the profile-grants lock path ${lock} is held by something that is not a lock file: remove it`,
					),
				),
			),
			Effect.catchTag("AtomicFileLockError", (error) => Effect.fail(fail("write-failed", error.message))),
			Effect.catchTag("AtomicFileReadError", (error) => Effect.fail(fail("write-failed", error.message))),
			Effect.catchTag("AtomicFileWriteError", (error) => Effect.fail(fail("write-failed", error.message))),
		);
		return value as A;
	});

/** Whether two grants say the same thing, apart from when they were made. */
const sameGrant = (a: ProfileGrant, b: ProfileGrant): boolean =>
	a.mode === b.mode &&
	a.owner === b.owner &&
	a.profiles.length === b.profiles.length &&
	a.profiles.every((profile, index) => {
		const other = b.profiles[index];
		return (
			other !== undefined &&
			profile.manifest === other.manifest &&
			profile.module === other.module &&
			profile.digest === other.digest
		);
	});

/** Orders profiles by manifest path. */
export const byManifest = (a: { readonly manifest: string }, b: { readonly manifest: string }): number =>
	a.manifest < b.manifest ? -1 : a.manifest > b.manifest ? 1 : 0;

/**
 * What recording `incoming` over the root's `existing` grant makes: `grant` (what is written), `kept` (the profiles of an earlier
 * pinned grant that the new one does not name, left as they were) and `replaces` (set when the earlier grant is replaced whole
 * because its mode or its owner differs: why, and the two values in words).
 *
 * @public
 */
export interface MergedGrant<Grant extends Omit<ProfileGrant, "at"> = ProfileGrant> {
	readonly grant: Grant;
	readonly kept: ReadonlyArray<PinnedProfile>;
	readonly replaces: { readonly reason: "mode" | "owner"; readonly was: string; readonly now: string } | null;
}

const ownerWords = (owner: number | null): string => (owner === null ? "none" : `uid ${owner}`);

/**
 * Merges a grant into the one the root already holds. A pinned grant over a pinned grant of the same owner is merged by manifest
 * path: the profiles the new grant names replace the earlier entries, every other earlier entry is kept unchanged (a grant made
 * from a subdirectory must not drop what the root's other profiles were pinned at). A grant whose mode or owner differs replaces
 * the earlier one whole, and says so. Profiles are sorted by manifest.
 *
 * @internal
 */
export const mergeGrant = <Grant extends Omit<ProfileGrant, "at">>(
	existing: ProfileGrant | undefined,
	incoming: Grant,
): MergedGrant<Grant> => {
	const sorted = (grant: Grant, profiles: ReadonlyArray<PinnedProfile>): Grant => ({
		...grant,
		profiles: profiles.toSorted(byManifest),
	});
	if (existing === undefined) return { grant: sorted(incoming, incoming.profiles), kept: [], replaces: null };
	if (existing.mode !== incoming.mode) {
		return {
			grant: sorted(incoming, incoming.profiles),
			kept: [],
			replaces: { reason: "mode", was: existing.mode, now: incoming.mode },
		};
	}
	if (existing.owner !== incoming.owner) {
		return {
			grant: sorted(incoming, incoming.profiles),
			kept: [],
			replaces: { reason: "owner", was: ownerWords(existing.owner), now: ownerWords(incoming.owner) },
		};
	}
	if (incoming.mode === "track") return { grant: sorted(incoming, incoming.profiles), kept: [], replaces: null };
	const named = new Set(incoming.profiles.map((profile) => profile.manifest));
	const kept = existing.profiles.filter((profile) => !named.has(profile.manifest));
	return { grant: sorted(incoming, [...incoming.profiles, ...kept]), kept: kept.toSorted(byManifest), replaces: null };
};

/**
 * Records `grant` over the grant of the same root, merged as `mergeGrant` says: `unchanged` when the root already holds a
 * grant that says the same (the first time is kept), else `recorded`. The profiles are stored sorted by manifest. Refused with
 * reason `limit` past {@link MAX_GRANTS}, {@link MAX_GRANT_PROFILES} or {@link MAX_GRANTS_BYTES}, `unusable` when the file cannot
 * be trusted (never overwritten), `locked` when another writer holds the lock past `lockTimeout` (five seconds by default).
 *
 * @remarks
 * Writes what lets profile code run on this machine, for the okfit CLI alone: its trust command refuses an agent's audience
 * before it calls this (only the user grants profile code), and nothing here checks who asks. It is `@internal`, and the
 * package's build strips it from the published declarations, so no embedder is offered a grant without that refusal.
 *
 * @internal
 */
export const recordGrant = Effect.fn("ProfileGrants.record")(function* (
	file: string,
	grant: ProfileGrant,
	options: { readonly lockTimeout?: Duration.Input } = {},
) {
	return yield* modify(file, { create: true, lockTimeout: options.lockTimeout }, (grants) =>
		Effect.gen(function* () {
			const fail = (message: string) => new GrantStoreError({ reason: "limit", path: file, message });
			const existing = grants.find((each) => each.root === grant.root);
			const { grant: sorted } = mergeGrant(existing, grant);
			if (sorted.profiles.length > MAX_GRANT_PROFILES) {
				return yield* fail(
					`a grant pins at most ${MAX_GRANT_PROFILES} profiles; this one has ${sorted.profiles.length}`,
				);
			}
			if (existing !== undefined && sameGrant(existing, sorted)) {
				return { grants, value: "unchanged" as const };
			}
			if (existing === undefined && grants.length >= MAX_GRANTS) {
				return yield* fail(`the file holds ${MAX_GRANTS} grants already: run \`okfit untrust --prune\``);
			}
			return {
				grants:
					existing === undefined
						? [...grants, sorted]
						: grants.map((each) => (each.root === sorted.root ? sorted : each)),
				value: "recorded" as const,
			};
		}),
	);
});

/**
 * Removes the grant of `root`: `removed`, or `absent` when it holds none (or there is no file; none is created). An
 * unusable file is never rewritten.
 *
 * @remarks
 * Writes what lets profile code run on this machine, for the okfit CLI alone: its trust command refuses an agent's audience
 * before it calls this (only the user grants profile code), and nothing here checks who asks. It is `@internal`, and the
 * package's build strips it from the published declarations, so no embedder is offered a grant without that refusal.
 *
 * @internal
 */
export const removeGrant = Effect.fn("ProfileGrants.remove")(function* (
	file: string,
	root: string,
	options: { readonly lockTimeout?: Duration.Input } = {},
) {
	return yield* modify(file, { create: false, lockTimeout: options.lockTimeout }, (grants) =>
		Effect.succeed({
			grants: grants.filter((each) => each.root !== root),
			value: grants.some((each) => each.root === root) ? ("removed" as const) : ("absent" as const),
		}),
	);
});

/**
 * Removes every grant for which `keep` answers `false`, and answers their roots (in file order). An unusable file is never
 * rewritten; no file is none removed.
 *
 * @remarks
 * Writes what lets profile code run on this machine, for the okfit CLI alone: its trust command refuses an agent's audience
 * before it calls this (only the user grants profile code), and nothing here checks who asks. It is `@internal`, and the
 * package's build strips it from the published declarations, so no embedder is offered a grant without that refusal.
 *
 * @internal
 */
export const pruneGrants = Effect.fn("ProfileGrants.prune")(function* (
	file: string,
	keep: (root: string) => Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path>,
	options: { readonly lockTimeout?: Duration.Input } = {},
) {
	return yield* modify(file, { create: false, lockTimeout: options.lockTimeout }, (grants) =>
		Effect.gen(function* () {
			const kept: Array<ProfileGrant> = [];
			const dropped: Array<string> = [];
			for (const grant of grants) {
				if (yield* keep(grant.root)) kept.push(grant);
				else dropped.push(grant.root);
			}
			return { grants: kept, value: dropped as ReadonlyArray<string> };
		}),
	);
});

/**
 * Removes every grant, and answers how many went. An unusable file is never rewritten; no file is none removed.
 *
 * @remarks
 * Writes what lets profile code run on this machine, for the okfit CLI alone: its trust command refuses an agent's audience
 * before it calls this (only the user grants profile code), and nothing here checks who asks. It is `@internal`, and the
 * package's build strips it from the published declarations, so no embedder is offered a grant without that refusal.
 *
 * @internal
 */
export const removeAllGrants = Effect.fn("ProfileGrants.removeAll")(function* (
	file: string,
	options: { readonly lockTimeout?: Duration.Input } = {},
) {
	return yield* modify(file, { create: false, lockTimeout: options.lockTimeout }, (grants) =>
		Effect.succeed({ grants: [], value: grants.length }),
	);
});
