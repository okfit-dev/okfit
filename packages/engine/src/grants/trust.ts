import { Clock, Effect, FileSystem, Option, Path, Result, Runtime, Schema } from "effect";
import { ownerOf } from "../config/owner.js";
import type { ResolvedProjectConfig } from "../config/resolve.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import { judgeWorkingRepository, judgedConfigFiles } from "../config/workingRepository.js";
import { foreignOwned } from "../profiles/external.js";
import { untrustedLine } from "../render/plainLine.js";
import { FOREIGN_OWNER_HINT, FOREIGN_OWNER_REMEDY, scopeCodeOf } from "./held.js";
import { pinKeyOf } from "./judge.js";
import { GrantOverride, ProfileGrants, profileGrantsFromFile } from "./reference.js";
import type { GrantStoreError, MergedGrant, PinnedProfile, ProfileGrant } from "./store.js";
import { byManifest, mergeGrant, readGrants, recordGrant, removeGrant } from "./store.js";

/**
 * `okfit trust` was refused: `blocked` (the project's config does not allow profile code, or the working repository is not
 * one a grant can name), `owner` (a file is owned by another user and `--foreign-owner` was not given, or by more than one),
 * `not-interactive` (nothing confirmed the grant and `--yes` was not given), `agent` (the run's audience is an agent: only the user
 * grants profile code), `unusable` (the grants file cannot be trusted,
 * exit 3), `store` (the file is locked or could not be written, exit 1) or `limit` (the file's bounds, exit 64). `message` is one
 * plain line that names the command to run when there is one.
 *
 * @public
 */
export class TrustError extends Schema.TaggedError<TrustError>()("TrustError", {
	reason: Schema.Literals(["blocked", "owner", "not-interactive", "agent", "unusable", "store", "limit"]),
	message: Schema.String,
}) {
	override get [Runtime.errorExitCode](): number {
		return this.reason === "unusable" ? 3 : this.reason === "store" ? 1 : 64;
	}
}

/**
 * The refusal a failed grants-file write becomes, keeping its words.
 *
 * @public
 */
export const trustErrorOf = (error: GrantStoreError): TrustError =>
	new TrustError({
		reason: error.reason === "unusable" ? "unusable" : error.reason === "limit" ? "limit" : "store",
		message: untrustedLine(error.message),
	});

/**
 * One piece of code the grant would cover. With `kind` `markdown-rules`, a module of the project's own markdown rules: `name` is
 * its id, `manifest` and `module` are both the module, and `bundle` is empty, since it is the project's. With `kind` `profile`,
 * a profile: the bundle whose config names it, the profile's name, the manifest and module as paths
 * relative to the repository (the pins the grant records, `null` for one outside the repository, which cannot be pinned), the
 * digest of what was read and the sizes of the two files.
 *
 * @public
 */
export interface TrustProfile {
	readonly kind: "profile" | "markdown-rules";
	readonly bundle: string;
	readonly name: string;
	readonly manifest: string;
	readonly module: string;
	readonly pin: { readonly manifest: string; readonly module: string } | null;
	readonly digest: string;
	readonly bytes: number;
}

/**
 * What `okfit trust` would grant here: the repository's root, the profiles it covers, the ones left out and why, the user id of
 * another owner a `--foreign-owner` grant would record (`null` when every file is the user's), and whether the root already
 * holds a grant.
 *
 * @public
 */
export interface TrustPlan {
	readonly root: string;
	readonly profiles: ReadonlyArray<TrustProfile>;
	/** The profiles and the rule modules left out, with why; `bundle` is empty for a rule module, which `because` names. */
	readonly skipped: ReadonlyArray<{ readonly bundle: string; readonly because: string }>;
	readonly owner: number | null;
	/** Profiles an earlier pinned grant of this root pins that this one does not name: kept unchanged (a grant made from a subdirectory drops none). */
	readonly kept: ReadonlyArray<PinnedProfile>;
	/** Set when the root's earlier grant is replaced whole, because its mode or owner differs: why, and the two values in words. */
	readonly replaces: MergedGrant["replaces"];
	/**
	 * The files the plan judged, which `applyTrust` judges again once the grant is written, as a later run will: the config
	 * files the working-repository judgement covers, and every file ownership is checked on (those, each bundle's own config and
	 * each planned profile's manifest and module).
	 */
	readonly judged: { readonly configFiles: ReadonlyArray<string>; readonly ownedFiles: ReadonlyArray<string> };
}

/**
 * What the plan reads: the working repository's resolution with every grant switched off, so nothing was imported, and whether
 * `--foreign-owner` was given.
 *
 * @public
 */
export interface TrustInput {
	readonly resolved: ResolvedProjectConfig;
	readonly set: BundleSet;
	readonly foreignOwner: boolean;
	/** The mode the grant would be recorded in. */
	readonly mode: "pinned" | "track";
	/** The grants the file holds now (none when it holds none, or cannot be read): the root's own is merged with, or replaced by, this one. */
	readonly existing: ReadonlyArray<ProfileGrant>;
}

/** What the plan says of a config that is not a project's, which cannot set the switch at all. */
const CODE_UNSET_BECAUSE = "[profiles] allow_code is not set in the project's config";

/** Why a profile that lies outside the repository is left out of a pinned grant. */
const OUTSIDE_REPOSITORY_BECAUSE =
	"the profile lies outside the repository, so it cannot be pinned; only okfit trust --track can grant it";

/** The same for a module of markdown rules. */
const MODULE_OUTSIDE_BECAUSE =
	"the module lies outside the repository, so it cannot be pinned; only okfit trust --track can grant it";

/** Why a bundle's profile did not load, from the refusal its sources carry or the finding on its config; `undefined` when none was named. */
const unloadedBecause = (entry: BundleEntry): string | undefined =>
	entry.profileSources.find((source) => source.refusal !== undefined)?.refusal ??
	entry.issues.find((issue) => issue.code === "profile-unloadable" || issue.code === "profile-contract-unsupported")
		?.message;

/**
 * Plans a grant for the working repository from its resolution under no grants. The project's `allow_code = true` must be in
 * place already: this never turns it on. Imports nothing and writes nothing.
 *
 * @remarks
 * Reads for the okfit CLI's trust flow alone, which refuses an agent's audience before it plans or records a grant (only the
 * user grants profile code). `@internal` with the writers it feeds, `applyTrust` and `recordGrant`.
 *
 * @internal
 */
export const planTrust = Effect.fn("ProfileGrants.plan")(function* (input: TrustInput) {
	const { resolved, set } = input;
	const { codeHold } = resolved;
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const root = resolved.grant.root;
	const blocked = (message: string) => new TrustError({ reason: "blocked", message: untrustedLine(message) });
	if (codeHold !== undefined && scopeCodeOf(codeHold) === "disallowed") {
		// A user-level or system config is no project's: what the user has to do is the same as for a project that never set it.
		const why = codeHold.reason === "not-project" ? CODE_UNSET_BECAUSE : codeHold.because;
		return yield* blocked(`profile code is off here, so there is nothing to grant: ${why}`);
	}
	// Only an ownership hold that `--foreign-owner` can lift is the plan's to judge below. Any other hold (the config outside the
	// repository, a `.git` that is a link, an owner that cannot be established) is not lifted by a grant: say so now, in the
	// hold's own words, instead of recording a grant that could never count. A hold the grants alone make is not one of them: a
	// repository with no grant is what the plan is for, and over a grants file that cannot be trusted each bundle is skipped below.
	const byGrantsAlone =
		codeHold?.reason === "ungranted" || (codeHold?.reason === "grants-unreadable" && codeHold.insteadOfOwner !== true);
	if (codeHold?.covers === "project" && !byGrantsAlone && codeHold.remedy !== FOREIGN_OWNER_REMEDY) {
		return yield* blocked(`profile code cannot be granted here: ${codeHold.because}`);
	}

	const profiles: Array<TrustProfile> = [];
	const skipped: Array<{ readonly bundle: string; readonly because: string }> = [];
	// The files the later run's ownership check covers: the project file and its local overlay (the same list the resolver
	// judges), then, below, each bundle's own governing okfit.toml and its profile's files.
	const files = new Set<string>(judgedConfigFiles(resolved.sources));
	let unpinned = 0;
	for (const entry of set.bundles) {
		if (entry.grant === null || entry.held === undefined) {
			// No standing: a built-in or manifest-only profile needs no grant, but a profile that did not load is not that: say so.
			if (Option.isNone(entry.profile)) {
				const why = unloadedBecause(entry);
				if (why !== undefined) skipped.push({ bundle: entry.name, because: `the profile did not load: ${why}` });
			}
			continue;
		}
		if (entry.held.reason !== "ungranted" && entry.held.reason !== "owner") {
			skipped.push({ bundle: entry.name, because: entry.held.because });
			continue;
		}
		for (const source of entry.profileSources) {
			if (source.refusal !== undefined) {
				skipped.push({ bundle: entry.name, because: `the profile did not load: ${source.refusal}` });
				continue;
			}
			if (source.module === undefined) continue;
			const manifest = pinKeyOf(root, source.manifest, path);
			const module = pinKeyOf(root, source.module, path);
			const unpinnable = manifest === undefined || module === undefined;
			// A pinned grant names files relative to the repository: one outside it has no key, so no pinned grant can cover it.
			if (unpinnable && input.mode === "pinned") {
				unpinned += 1;
				skipped.push({ bundle: entry.name, because: OUTSIDE_REPOSITORY_BECAUSE });
				continue;
			}
			const name = entry.profile._tag === "Some" ? entry.profile.value.name : entry.profileName;
			const bytes = yield* Effect.all([fs.stat(source.manifest), fs.stat(source.module)]).pipe(
				Effect.map(([a, b]) => Number(a.size) + Number(b.size)),
				Effect.orElseSucceed(() => 0),
			);
			files.add(source.manifest);
			files.add(source.module);
			// A bundle's own config names its profile: another user's file is not trusted to name code (`readGoverning` judges it).
			if (entry.configPath !== undefined) files.add(entry.configPath);
			profiles.push({
				kind: "profile",
				bundle: entry.name,
				name: untrustedLine(name),
				// Shown relative to the repository, never as an absolute path (a track grant covers it without pinning it).
				manifest: manifest ?? path.relative(root, source.manifest),
				module: module ?? path.relative(root, source.module),
				pin: unpinnable ? null : { manifest, module },
				digest: source.digest,
				bytes,
			});
		}
	}

	// The project's own rule modules, pinned as a profile is: by path and digest of the text that was read, which nothing imported.
	for (const { id, state, held, refusal, source } of set.ruleModules ?? []) {
		const leave = (because: string) =>
			skipped.push({ bundle: "", because: `markdown rules "${untrustedLine(id)}": ${because}` });
		if (state === "unloadable") leave(`the module did not load: ${refusal ?? ""}`);
		if (held === undefined || source === undefined) continue;
		if (held.reason !== "ungranted" && held.reason !== "owner") {
			leave(held.because);
			continue;
		}
		const pin = pinKeyOf(root, source.manifest, path);
		if (pin === undefined && input.mode === "pinned") {
			unpinned += 1;
			leave(MODULE_OUTSIDE_BECAUSE);
			continue;
		}
		const bytes = yield* fs.stat(source.manifest).pipe(
			Effect.map(({ size }) => Number(size)),
			Effect.orElseSucceed(() => 0),
		);
		files.add(source.manifest);
		const shown = pin ?? path.relative(root, source.manifest);
		profiles.push({
			kind: "markdown-rules",
			bundle: "",
			name: untrustedLine(id),
			manifest: shown,
			module: shown,
			pin: pin === undefined ? null : { manifest: pin, module: pin },
			digest: source.digest,
			bytes,
		});
	}

	// Ownership: every file the grant rests on and the repository's own marker must be the user's, or one other user's, named.
	const marker = (yield* fs.exists(path.join(root, ".git"))) ? path.join(root, ".git") : root;
	const others = new Set<number>();
	for (const file of [marker, ...files]) {
		const uid = yield* ownerOf(file);
		if (uid !== undefined && resolved.codeOwner !== undefined && uid !== resolved.codeOwner) others.add(uid);
	}
	if (others.size > 1) {
		return yield* new TrustError({
			reason: "owner",
			message: "the files this grant rests on are owned by more than one other user, so none can be granted",
		});
	}
	const [other] = [...others];
	if (other !== undefined && !input.foreignOwner) {
		return yield* new TrustError({
			reason: "owner",
			message: `the repository or a file of its code is owned by another user (uid ${other})${FOREIGN_OWNER_HINT}`,
		});
	}
	const sortedProfiles = profiles.toSorted(byManifest);
	const merged = mergeGrant(
		input.existing.find((grant) => grant.root === root),
		{ root, mode: input.mode, owner: other ?? null, profiles: pinnedOf(sortedProfiles) },
	);
	// Nothing to pin and nothing earlier kept, though a profile was left out for lying outside the repository: a grant of this
	// kind would record nothing that covers it, so say why instead of reporting one.
	if (unpinned > 0 && sortedProfiles.length === 0 && merged.kept.length === 0) {
		return yield* blocked(
			`${unpinned === 1 ? "the profile lies" : `${unpinned} profiles lie`} outside the repository, so no pinned grant can cover ${unpinned === 1 ? "it" : "them"}; only okfit trust --track can grant ${unpinned === 1 ? "it" : "them"}`,
		);
	}
	return {
		root,
		profiles: sortedProfiles,
		skipped,
		owner: other ?? null,
		kept: merged.kept,
		replaces: merged.replaces,
		judged: { configFiles: judgedConfigFiles(resolved.sources), ownedFiles: [...files] },
	} satisfies TrustPlan;
});

/** The profiles a grant pins: only a profile that can be pinned (it lies inside the repository) is in it. */
const pinnedOf = (profiles: ReadonlyArray<TrustProfile>): ReadonlyArray<PinnedProfile> =>
	profiles.flatMap((profile) =>
		profile.pin === null
			? []
			: [{ manifest: profile.pin.manifest, module: profile.pin.module, digest: profile.digest }],
	);

/** The grant a plan's profiles make, made `at` the given time. */
const grantOf = (
	root: string,
	at: string,
	mode: "pinned" | "track",
	owner: number | null,
	profiles: ReadonlyArray<TrustProfile>,
): ProfileGrant => ({ root, at, mode, owner, profiles: pinnedOf(profiles) });

/**
 * Records `plan` in the grants file `file` (`mode` `track` follows edits to the profile; `pinned` covers only the digests
 * read): `recorded`, or `unchanged` when the root already held exactly this grant. A profile that lies outside the repository
 * cannot be pinned and is left out of a pinned grant.
 *
 * @remarks
 * Writes what lets profile code run on this machine, for the okfit CLI alone: its trust command refuses an agent's audience
 * before it calls this (only the user grants profile code), and nothing here checks who asks. It is `@internal`, and the
 * package's build strips it from the published declarations, so no embedder is offered a grant without that refusal.
 *
 * @internal
 */
export const applyTrust = Effect.fn("ProfileGrants.apply")(function* (
	file: string,
	plan: TrustPlan,
	mode: "pinned" | "track",
) {
	const millis = yield* Clock.currentTimeMillis;
	const grant = grantOf(plan.root, new Date(millis).toISOString(), mode, plan.owner, plan.profiles);
	// What the root held before, to put back if the grant turns out not to lift what it was meant to.
	const before = yield* readGrants(file).pipe(
		Effect.map((read) =>
			read._tag === "Read" ? read.file.grants.find((each) => each.root === grant.root) : undefined,
		),
	);
	const outcome = yield* recordGrant(file, grant).pipe(Effect.mapError(trustErrorOf));
	// Read it back as a later run will (the same lookup, and not the front end's override, which would count it anyway): a grant
	// that would not count is not reported as made.
	const counted = yield* profileGrantsFromFile(file).lookup(grant.root);
	if (counted.state === "unreadable") {
		return yield* new TrustError({
			reason: "unusable",
			message: untrustedLine(
				`the grant was written but would not count: the profile-code grants file ${counted.file ?? file} ${counted.why ?? "cannot be read"}; ${counted.fix ?? "repair it"}, then run okfit trust again`,
			),
		});
	}
	const covered = grant.profiles.every((profile) => counted.covers.get(profile.manifest) === profile.digest);
	if ((counted.state !== "granted" && counted.state !== "track") || (mode === "pinned" && !covered)) {
		return yield* new TrustError({
			reason: "unusable",
			message: untrustedLine(
				"the grant was written but would not count: a later run finds no grant for this repository's root; remove it with okfit untrust and report this",
			),
		});
	}
	// Judge the repository again as a later run will, under the grant just written and without the front end's override (which
	// would count it anyway): the read-back above only looks at what the grant pins, so a hold the grant was meant to lift (a file
	// another user owns, a config outside the repository) that it does not lift would otherwise be reported as made.
	const stillHeld = yield* heldAfterGrant(file, plan);
	if (stillHeld !== undefined) {
		const undone =
			outcome === "recorded"
				? yield* removeGrant(file, grant.root).pipe(
						Effect.andThen(before === undefined ? Effect.void : recordGrant(file, before)),
						Effect.result,
					)
				: undefined;
		const left =
			undone !== undefined && Result.isFailure(undone)
				? "; it could not be taken back, so remove it with okfit untrust"
				: "; nothing was recorded";
		return yield* new TrustError({
			reason: "blocked",
			message: untrustedLine(`the grant would not let this repository's profile code run: ${stillHeld}${left}`),
		});
	}
	return { outcome, grant } as const;
});

/** Why profile code would still be held under the grant recorded in `file`, judged as a later run judges it; `undefined` when it would run. */
const heldAfterGrant = (file: string, plan: TrustPlan) =>
	Effect.gen(function* () {
		const judged = yield* judgeWorkingRepository(plan.root, plan.judged.configFiles).pipe(
			Effect.provideService(ProfileGrants, profileGrantsFromFile(file)),
			Effect.provideService(GrantOverride, { roots: undefined, source: "OKFIT_TRUSTED_ROOTS" }),
		);
		if (judged.held !== undefined) return judged.held;
		const foreign = yield* foreignOwned(
			judged.owner,
			plan.judged.ownedFiles.map((each) => ["a file the grant rests on", each] as const),
			judged.grant,
		);
		return foreign?.because;
	});
