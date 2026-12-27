import type { GitCommandError, NotARepositoryError, UnknownRefError } from "@effected/git";
import { Git } from "@effected/git";
import { relativeWithin } from "@effected/walker";
import type { Digest, LoadedConcept, RepositoryLocation } from "@okfit/core";
import { Actor, OkfitConfig } from "@okfit/core";
import type { PlatformError } from "effect";
import { DateTime, Duration, Effect, FileSystem, Option, Path, Runtime, Schema } from "effect";
import { Digest as CoreDigest } from "effect/crypto";
import type { BodyProvenance, UncommittedReason } from "./BodyProvenance.js";
import type { ContentUnhashableError } from "./Canonical.js";
import { Canonical } from "./Canonical.js";
import type { GitHistoryError, GitHistoryShape, PathHistoryEntry } from "./GitHistory.js";
import { GitHistory } from "./GitHistory.js";
import { body } from "./internal/body.js";
import type { RepositoryConfigRefusedError } from "./RepositoryGit.js";
import { inBundleRepository } from "./RepositoryGit.js";

/**
 * Who is writing now. Explicit, never read from the environment (P-16).
 *
 * @public
 */
export type Writer = "agent" | "human";

/**
 * git has no identity to derive a `human:` actor from (P-13 step 4).
 * `userName` and `userEmail` are the trimmed `configGet` answers when git had
 * them and absent keys otherwise (decision 53: not `name`/`email`, since every
 * Effect error class carries the class name on its own prototype and a field
 * literally named `name` would shadow `error.name` when present); test for
 * git's answer with `Object.hasOwn(error, "userName")`.
 *
 * @public
 */
export class HumanActorUnresolvedError extends Schema.TaggedError<HumanActorUnresolvedError>()(
	"HumanActorUnresolvedError",
	{
		userName: Schema.optionalKey(Schema.String),
		userEmail: Schema.optionalKey(Schema.String),
	},
) {
	override get message(): string {
		return "git has no user.name or user.email to derive a human actor from; set one or add actors.humans";
	}
}

/**
 * The writer is an agent but `actors.agent` is not configured (P-17); the
 * profile never sets it.
 *
 * @public
 */
export class AgentActorUnconfiguredError extends Schema.TaggedError<AgentActorUnconfiguredError>()(
	"AgentActorUnconfiguredError",
	{},
) {
	override get message(): string {
		return "writer is agent but actors.agent is not configured";
	}
}

/**
 * `git config okfit.actor` is set but is not a `human:<id>` actor without `@`
 * or glob characters. The value stays on the person's machine; okfit never
 * writes it anywhere.
 *
 * @public
 */
export class ActorConfigInvalidError extends Schema.TaggedError<ActorConfigInvalidError>()("ActorConfigInvalidError", {
	value: Schema.String,
}) {
	override get message(): string {
		return `git config okfit.actor is "${this.value}"; it must be a human:<id> actor with no "@" and no * or ? (for example human:ada)`;
	}
}

/**
 * The resolved human is not on a non-empty `[actors].humans` allow-list, so it
 * may not verify or revoke (spec section 8). Exit 64: a refused request.
 *
 * @public
 */
export class HumanActorNotAllowedError extends Schema.TaggedError<HumanActorNotAllowedError>()(
	"HumanActorNotAllowedError",
	{ actor: Schema.String },
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `${this.actor} is not in [actors].humans, so it cannot verify or revoke; set your id with git config --global okfit.actor human:<id> to a listed id, or add ${this.actor} to [actors].humans`;
	}
}

/**
 * The concept file resolves outside the repository (an escaping symlink), or containment in the
 * repository cannot be proved, so no repo-relative path exists to date it by (#351). `root` is the
 * repository's real top level; `file` is the path as given.
 *
 * @public
 */
export class ConceptOutsideRepositoryError extends Schema.TaggedError<ConceptOutsideRepositoryError>()(
	"ConceptOutsideRepositoryError",
	{
		file: Schema.String,
		root: Schema.String,
	},
) {
	override get message(): string {
		return `concept file ${this.file} resolves outside the repository at ${this.root}, so its generated.at cannot be derived from git history`;
	}
}

/**
 * Options for {@link Derivation.generatedAt} (P-39).
 *
 * @public
 */
export interface GeneratedAtOptions {
	/** ABSOLUTE path to the concept file on disk. */
	readonly file: string;
	/** Reserved (P-48): accepted and ignored in phase 1; no key affects the walk. */
	readonly config?: OkfitConfig;
}

/**
 * Everything {@link Derivation.generatedAt} can fail with: profiles' own
 * `GitHistoryError`, the `@effected/git` peer's errors (P-12), the
 * `PlatformError` of `realPath`/`readFileString` on `file`, and
 * {@link ConceptOutsideRepositoryError} when `file` resolves outside the repository (#351).
 *
 * @public
 */
export type GeneratedAtError =
	| GitHistoryError
	| GitCommandError
	| NotARepositoryError
	| UnknownRefError
	| ConceptOutsideRepositoryError
	| RepositoryConfigRefusedError
	| PlatformError.PlatformError;

/**
 * What {@link Derivation.generatedAtWith} reads, so one derivation serves a caller with the raw services
 * ({@link Derivation.generatedAt}) and one that is served git and disk state on demand (the engine's `GitFacts`).
 *
 * @internal
 */
export interface GeneratedAtPorts {
	readonly git: Pick<Git["Service"], "repoRoot" | "show">;
	readonly history: GitHistoryShape;
	/** The concept file's text as it is now, read after the repository root is found. */
	readonly worktree: Effect.Effect<string, PlatformError.PlatformError>;
	/**
	 * Where `file` sits in the repository whose top level is `root`: the real path of `root`, and the repo-relative posix
	 * path when `file` is physically inside it (#351), else `None`.
	 */
	readonly locate: (root: string, file: string) => Effect.Effect<RepositoryLocation, PlatformError.PlatformError>;
}

/**
 * Options for {@link Derivation.generatedBy} (P-16, P-45).
 *
 * @public
 */
export interface GeneratedByOptions {
	readonly writer: Writer;
	/** Any directory inside the repository; every `Git` member takes a cwd and profiles never reads `process.cwd()`. */
	readonly cwd: string;
	/** Merged or raw; only `actors` is read. */
	readonly config: OkfitConfig;
}

/**
 * Everything {@link Derivation.generatedBy} can fail with.
 *
 * @public
 */
export type GeneratedByError =
	| ActorConfigInvalidError
	| AgentActorUnconfiguredError
	| HumanActorUnresolvedError
	| GitCommandError
	| NotARepositoryError
	| UnknownRefError;

/**
 * Everything {@link Derivation.verifier} can fail with.
 *
 * @public
 */
export type VerifierError = GeneratedByError | HumanActorNotAllowedError;

/**
 * Trimmed `user.name` / `user.email` as `Git.configGet` answers them; a key is absent when git has no value.
 *
 * @public
 */
export interface GitIdentity {
	readonly name?: string;
	readonly email?: string;
}

const HUMAN_PREFIX = "human:";
const FALLBACK_STALE_AFTER = Duration.days(90);
const decodeActor = Schema.decodeSync(Actor);

// Issue #19 (body-digest design, supersedes the reverted `BodyProvenance.stamps` approach): a
// lowercase 64-char hex sha256 of the P-6-normalized body, so `core.autocrlf` worktrees and
// trailing-newline churn hash identically and a frontmatter-only edit never changes the digest.
// `digestFull` hashes the text's UTF-8 bytes as given (no EOL or BOM handling here; `body()` has
// already normalised) through core's `Digest` service (`effect/crypto`), so this stays a service
// requirement rather than a hidden Node dependency; `OkfitPlatform` supplies `NodeCrypto.layerDigest`
// at every call site. Core's digest cannot fail with a typed error.
const encoder = new TextEncoder();
const digestHex = (bytes: Uint8Array): Effect.Effect<string, never, CoreDigest.Digest> =>
	CoreDigest.Digest.use((d) => d.digestHex(CoreDigest.sha256, bytes));

const digestFull = (text: string): Effect.Effect<string, never, CoreDigest.Digest> => digestHex(encoder.encode(text));

const digestBytes = (bytes: Uint8Array): Effect.Effect<Digest, never, CoreDigest.Digest> =>
	Effect.map(digestHex(bytes), (hex) => hex.slice(0, 16) as Digest);

const digest = (text: string): Effect.Effect<Digest, never, CoreDigest.Digest> => digestBytes(encoder.encode(text));

const bodyDigest = (source: string): Effect.Effect<Digest, never, CoreDigest.Digest> => digest(body(source));

const contentDigest = (
	raw: Readonly<Record<string, unknown>>,
	source: string,
): Effect.Effect<Digest, ContentUnhashableError, CoreDigest.Digest> =>
	Effect.flatMap(Effect.fromResult(Canonical.contentInput(raw, source)), digest);

/** The text before the first `@` (the whole value when there is none), or undefined when empty or containing whitespace. */
const localPartOf = (email: string | undefined): string | undefined => {
	if (email === undefined) return undefined;
	const at = email.indexOf("@");
	const local = at === -1 ? email : email.slice(0, at);
	return local.length > 0 && !/\s/.test(local) ? local : undefined;
};

/**
 * `value` without leading and trailing `-`. An index walk rather than
 * `/^-+|-+$/`: the `-+$` alternative backtracks from every position of a
 * long dash run (CodeQL js/polynomial-redos, okfit alert #1), and the input
 * here is a git author name nobody vetted.
 */
const trimDashes = (value: string): string => {
	let start = 0;
	let end = value.length;
	while (start < end && value.charCodeAt(start) === 45) start++;
	while (end > start && value.charCodeAt(end - 1) === 45) end--;
	return value.slice(start, end);
};

/** P-13 step 3: lower-case, runs outside `[a-z0-9._-]` to `-`, leading and trailing `-` trimmed. */
const slugOf = (name: string | undefined): string | undefined => {
	if (name === undefined) return undefined;
	const slug = trimDashes(name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));
	return slug.length > 0 ? slug : undefined;
};

const humanActorId = (identity: GitIdentity, humans: ReadonlyArray<string>): Option.Option<Actor> => {
	const local = localPartOf(identity.email);
	const slug = slugOf(identity.name);
	const candidates = [local, slug]
		.filter((candidate): candidate is string => candidate !== undefined)
		.map((candidate) => candidate.toLowerCase());
	// (1) a configured human whose id matches a candidate case-insensitively; config spelling wins (P-14).
	for (const entry of humans) {
		if (!entry.startsWith(HUMAN_PREFIX) || Actor.isPattern(entry)) continue;
		if (candidates.includes(entry.slice(HUMAN_PREFIX.length).toLowerCase())) return Option.some(decodeActor(entry));
	}
	// (2) the email local part, (3) the name slug, (4) none. Both are whitespace-free and non-empty by construction.
	if (local !== undefined) return Option.some(decodeActor(`${HUMAN_PREFIX}${local}`));
	if (slug !== undefined) return Option.some(decodeActor(`${HUMAN_PREFIX}${slug}`));
	return Option.none();
};

// P-19: DateTime.addDuration takes Duration.Input, which includes Duration itself (EF/Duration.ts:172).
const staleAfter = (from: DateTime.Utc, config: OkfitConfig): DateTime.Utc =>
	DateTime.addDuration(
		from,
		config.lifecycle?.default_stale_after ??
			OkfitConfig.DEFAULTS.lifecycle?.default_stale_after ??
			FALLBACK_STALE_AFTER,
	);

const committed = (entry: PathHistoryEntry, entries: ReadonlyArray<PathHistoryEntry>): BodyProvenance => ({
	_tag: "committed",
	at: entry.authoredAt,
	sha: entry.sha,
	committedAt: entry.committedAt,
	authorName: entry.authorName,
	authorEmail: entry.authorEmail,
	creating: entry === entries[entries.length - 1], // pathLog is newest-first (S-9): the last element is the oldest
});

const uncommitted = (reason: UncommittedReason): BodyProvenance => ({ _tag: "uncommitted", reason });

/**
 * Steps 1 to 6 of {@link Derivation.generatedAt} over `ports`: `root = repoRoot(dir, { ignoreRepositoryEnv: true })`
 * (then as the environment says, so a repository defined only by `GIT_DIR` still resolves), the worktree text, the
 * concept's place in the repository, `show(HEAD)`, the path log, and one `show` per older blob.
 */
const generatedAtWith = (
	ports: GeneratedAtPorts,
	where: { readonly file: string; readonly dir: string },
): Effect.Effect<
	BodyProvenance,
	| GitHistoryError
	| GitCommandError
	| NotARepositoryError
	| UnknownRefError
	| ConceptOutsideRepositoryError
	| PlatformError.PlatformError
> =>
	Effect.gen(function* () {
		const { git, history } = ports;
		const root = yield* git
			.repoRoot(where.dir, { ignoreRepositoryEnv: true })
			.pipe(Effect.catchTag("NotARepositoryError", () => git.repoRoot(where.dir)));
		// Read first so a missing file or dangling link keeps failing with PlatformError NotFound.
		const worktree = body(yield* ports.worktree);
		// #351: containment is proved physically; None (escaping symlink, loop, EACCES) is a typed failure, never a git-path guess.
		const located = yield* ports.locate(root, where.file);
		const realRoot = located.root;
		if (Option.isNone(located.path))
			return yield* new ConceptOutsideRepositoryError({ file: where.file, root: realRoot });
		const rel = located.path.value;
		const head = yield* git.show(realRoot, "HEAD", rel).pipe(
			Effect.map((blob) => ({ unborn: false as const, blob })),
			Effect.catchTag("UnknownRefError", () => Effect.succeed({ unborn: true as const, blob: Option.none<string>() })),
		);
		if (head.unborn) return uncommitted("unborn");
		if (Option.isNone(head.blob)) return uncommitted("untracked");
		if (body(head.blob.value) !== worktree) return uncommitted("dirty");
		const entries = yield* history.pathLog(realRoot, rel);
		const newest = entries[0];
		if (newest === undefined) return uncommitted("unborn");
		// head.blob is already known Option.some here and its body equals worktree; reuse it as the newest entry's body
		// instead of a second git.show (decision 56).
		let current = worktree;
		for (let index = 0; index < entries.length - 1; index += 1) {
			const entry = entries[index];
			const older = entries[index + 1];
			if (entry === undefined || older === undefined) break;
			const olderBlob = yield* git.show(realRoot, older.sha, older.path);
			if (Option.isNone(olderBlob)) return committed(entry, entries); // absent blob counts as "differs" (decision 56)
			const olderBody = body(olderBlob.value);
			if (olderBody !== current) return committed(entry, entries);
			current = olderBody;
		}
		return committed(entries[entries.length - 1] ?? newest, entries);
	});

/**
 * Spec 5.4 derivation rules for the `software-project` profile, package-global
 * (P-38). Pure members take every input as an argument; effectful members
 * require `Git`, `GitHistory` and, for the worktree read, `FileSystem` and
 * `Path` (P-30). Never writes, never reads `generated.by` (P-40).
 *
 * @public
 */
export class Derivation {
	private constructor() {}

	/**
	 * `FrontmatterSource.split(text).body`, then CRLF and lone CR to LF, then trailing whitespace at end of
	 * text removed (P-6). Pure. Applied to both sides of every comparison so `core.autocrlf` worktrees compare clean.
	 */
	static readonly body: (text: string) => string = body;

	/**
	 * Full lowercase 64-char hex sha256 of a string. Tests only.
	 *
	 * @internal
	 */
	static readonly digestFull: (text: string) => Effect.Effect<string, never, CoreDigest.Digest> = digestFull;

	/**
	 * The okfit digest of a string: the first 16 lowercase hex characters of its SHA-256, through
	 * core's platform-agnostic `Digest` service.
	 */
	static readonly digest: (text: string) => Effect.Effect<Digest, never, CoreDigest.Digest> = digest;

	/** {@link Derivation.digest} of bytes, as given: for a file that need not be text. */
	static readonly digestBytes: (bytes: Uint8Array) => Effect.Effect<Digest, never, CoreDigest.Digest> = digestBytes;

	/**
	 * 16-hex digest of `Derivation.body(source)` (issue #19). Same normalization as `body`, so a
	 * frontmatter-only edit or a `core.autocrlf` worktree never changes the digest.
	 */
	static readonly bodyDigest: (source: string) => Effect.Effect<Digest, never, CoreDigest.Digest> = bodyDigest;

	/**
	 * The body digest recorded for a generated concept: `x-okfit-integrity.generated.body`, else the legacy
	 * `generated.body_sha256` cut to its first 16 hex characters. `undefined` when neither is present.
	 * Pure; every "is the stamped body still current" comparison reads through this.
	 */
	static readonly recordedBody: (concept: LoadedConcept) => string | undefined = (concept) =>
		concept.frontmatter.integrity?.generated?.body ?? concept.frontmatter.generated?.body_sha256?.slice(0, 16);

	/**
	 * 16-hex digest of the canonical content input (`Canonical.contentInput`): authored frontmatter
	 * plus the normalised body, insensitive to style, key order and CRLF. Fails with
	 * {@link ContentUnhashableError} when the content cannot be canonicalized (an unpaired surrogate).
	 */
	static readonly contentDigest: (
		raw: Readonly<Record<string, unknown>>,
		source: string,
	) => Effect.Effect<Digest, ContentUnhashableError, CoreDigest.Digest> = contentDigest;

	/**
	 * Spec 5.4 rule 2 as P-2 (DERIVE option C). Steps:
	 *  1. `root = Git.repoRoot(dirname(file), { ignoreRepositoryEnv: true })`: the option drops the
	 *     repository-pointing variables (`GIT_DIR` and kin), so a linked worktree's hook environment cannot shrink
	 *     the root to the file's directory (okfit #315). On `NotARepositoryError` it retries with that
	 *     environment honoured, so a repository defined only by `GIT_DIR`/`GIT_WORK_TREE` still resolves; a file
	 *     outside any repository surfaces `NotARepositoryError`. Submodules and worktrees work because both are asked from the file's directory (P-39).
	 *  2. `realPath` the root (rev-parse is symlink-resolved); `worktree = body(readFileString(file))`, read first so a missing
	 *     file is a `PlatformError`; then the repo-relative posix path via `relativeWithin(realRoot, file, { missing: "refuse" })`,
	 *     where `None` (escaping symlink, containment unprovable) fails {@link ConceptOutsideRepositoryError} (#351).
	 *  4. `Git.show(realRoot, "HEAD", rel)`: `UnknownRefError` is `uncommitted { unborn }` (P-11), `Option.none`
	 *     is `uncommitted { untracked }` (P-47), a body differing from `worktree` is `uncommitted { dirty }` (P-9).
	 *     The comparison is against HEAD's blob, never the newest log entry (P-46).
	 *  5. `entries = GitHistory.pathLog(realRoot, rel)` newest first (P-5, P-46); `[]` is `uncommitted { unborn }`.
	 *  6. One `Git.show` per older blob (P-8), newest first: the first entry whose body differs from the next
	 *     older entry's body wins, else the oldest entry (the creating commit). "Previous" is the previous entry
	 *     of the simplified `--follow` history, not the true parent (P-7). The newest entry's body is never
	 *     re-fetched: `head.blob`, already confirmed equal to `worktree` by step 4, is reused (decision 56).
	 *     `Option.none` for an older entry counts as "differs", never a defect (decision 56).
	 * `config` is reserved and ignored (P-48). Never writes, never reads `by` (P-40).
	 *
	 * Every git spawn here, `GitHistory.pathLog`'s included, runs under {@link inBundleRepository}, discovery read once
	 * for the whole derivation: the kit's strict allow-list unless the caller granted {@link asConsumerRepository}, its
	 * pin form then. No program the repository's own config names runs, and a refused config fails with
	 * {@link RepositoryConfigRefusedError} (key names redacted, never values).
	 */
	static readonly generatedAt: (
		options: GeneratedAtOptions,
	) => Effect.Effect<BodyProvenance, GeneratedAtError, Git | GitHistory | FileSystem.FileSystem | Path.Path> =
		Effect.fn("Derivation.generatedAt")(function* (options: GeneratedAtOptions) {
			const git = yield* Git;
			const history = yield* GitHistory;
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			return yield* generatedAtWith(
				{
					git,
					history,
					worktree: fs.readFileString(options.file),
					locate: (root, file) =>
						Effect.gen(function* () {
							const realRoot = yield* fs.realPath(root);
							const inside = yield* relativeWithin(realRoot, file, { missing: "refuse" });
							return { root: realRoot, path: inside };
						}).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path)),
				},
				{ file: options.file, dir: path.dirname(options.file) },
			);
		}, inBundleRepository);

	/**
	 * {@link Derivation.generatedAt} over the ports it reads, for a caller that does not hold the raw `Git`, `GitHistory`
	 * and file system (the engine's check, served `GitFacts`). The same steps and the same failures; it runs no trust
	 * scope of its own, so the caller's ports answer under the one it is in.
	 *
	 * @internal
	 */
	static readonly generatedAtWith: (
		ports: GeneratedAtPorts,
		where: { readonly file: string; readonly dir: string },
	) => Effect.Effect<
		BodyProvenance,
		| GitHistoryError
		| GitCommandError
		| NotARepositoryError
		| UnknownRefError
		| ConceptOutsideRepositoryError
		| PlatformError.PlatformError
	> = generatedAtWith;

	/**
	 * P-13 / P-14, pure. Candidates: the email local part (returned as written, lower-cased only for matching)
	 * and the `user.name` slug. Order, first hit wins: (1) a literal `human:` entry of `humans` (glob entries,
	 * those with `*` or `?`, are skipped) whose id equals a candidate case-insensitively, returned verbatim; (2) `human:<local>`; (3) `human:<slug>`; (4) none.
	 * The result is branded through core's `Actor` codec and always passes it.
	 */
	static readonly humanActorId: (identity: GitIdentity, humans: ReadonlyArray<string>) => Option.Option<Actor> =
		humanActorId;

	/**
	 * Spec 5.4 rule 1 (P-16, P-45). `"agent"`: `config.actors.agent`, else {@link AgentActorUnconfiguredError}
	 * (P-17). `"human"`: first `Git.configGet(cwd, "okfit.actor")`, which wins when set and must be a
	 * `human:<id>` with no `@` or glob ({@link ActorConfigInvalidError} otherwise), returned in the spelling of an exact `[actors].humans` entry that equals it case-insensitively (P-14); else `Git.configGet(cwd, "user.name")` and `Git.configGet(cwd, "user.email")` in merged
	 * scope (P-15) through {@link Derivation.humanActorId}; none is {@link HumanActorUnresolvedError}.
	 * Answers only "who is writing now" (P-40).
	 */
	static readonly generatedBy: (options: GeneratedByOptions) => Effect.Effect<Actor, GeneratedByError, Git> = Effect.fn(
		"Derivation.generatedBy",
	)(function* (options: GeneratedByOptions) {
		if (options.writer === "agent") {
			const agent = options.config.actors?.agent;
			if (agent === undefined) return yield* new AgentActorUnconfiguredError({});
			return agent;
		}
		const git = yield* Git;
		const chosen = Option.getOrUndefined(yield* git.configGet(options.cwd, "okfit.actor"));
		if (chosen !== undefined) {
			const valid =
				Schema.is(Actor)(chosen) && Actor.isHuman(chosen) && !chosen.includes("@") && !Actor.isPattern(chosen);
			if (!valid) return yield* new ActorConfigInvalidError({ value: chosen });
			// P-14: an exact `[actors].humans` entry equal case-insensitively wins, so exact comparisons downstream line up.
			const lower = chosen.toLowerCase();
			const spelled = (options.config.actors?.humans ?? []).find(
				(entry) => !Actor.isPattern(entry) && entry.toLowerCase() === lower,
			);
			return spelled === undefined ? chosen : decodeActor(spelled);
		}
		const name = Option.getOrUndefined(yield* git.configGet(options.cwd, "user.name"));
		const email = Option.getOrUndefined(yield* git.configGet(options.cwd, "user.email"));
		const identity: GitIdentity = {
			...(name === undefined ? {} : { name }),
			...(email === undefined ? {} : { email }),
		};
		const resolved = humanActorId(identity, options.config.actors?.humans ?? []);
		if (Option.isNone(resolved))
			return yield* new HumanActorUnresolvedError({
				...(identity.name === undefined ? {} : { userName: identity.name }),
				...(identity.email === undefined ? {} : { userEmail: identity.email }),
			});
		return resolved.value;
	});

	/**
	 * The human allowed to verify now: {@link Derivation.generatedBy} for a human
	 * writer, then the `[actors].humans` allow-list (`Actor.allowed`): empty or
	 * absent allows anyone, otherwise the actor must match an entry or this fails
	 * {@link HumanActorNotAllowedError}. `okfit verify`, `--revoke` and the LSP
	 * verify actions all resolve through this.
	 */
	static readonly verifier: (options: {
		readonly cwd: string;
		readonly config: OkfitConfig;
	}) => Effect.Effect<Actor, VerifierError, Git> = Effect.fn("Derivation.verifier")(function* (options: {
		readonly cwd: string;
		readonly config: OkfitConfig;
	}) {
		const actor = yield* Derivation.generatedBy({ writer: "human", cwd: options.cwd, config: options.config });
		if (!Actor.allowed(actor, options.config.actors?.humans ?? []))
			return yield* new HumanActorNotAllowedError({ actor });
		return actor;
	});

	/**
	 * P-19, pure: `from` plus `config.lifecycle.default_stale_after`, falling back to `OkfitConfig.DEFAULTS`'
	 * 90 days. `from` is the caller's: `generated.at` when committed, else its own `now`.
	 */
	static readonly staleAfter: (from: DateTime.Utc, config: OkfitConfig) => DateTime.Utc = staleAfter;
}
