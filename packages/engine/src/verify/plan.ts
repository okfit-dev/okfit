import { DateTime, Effect, Predicate, Result, Runtime } from "effect";
import { guardWrite } from "../config/access.js";
import { repositoryTrustFor } from "../config/repositoryTrust.js";
import type { BundleEntry } from "../config/set.js";
import type { BundleReadOnlyError } from "../errors.js";
import { Derivation } from "../provenance/Derivation.js";
import { untrustedLine } from "../render/plainLine.js";
import { loadPickerCandidates, loadStaleCandidates } from "./run.js";
import type { PickerCandidate, VerifySkip } from "./select.js";

/**
 * Why a bundle refuses a verify run, as a closed set. The failures of the loaders map onto it as follows:
 *
 * - `read-only`: the bundle's access is `read` (`BundleReadOnlyError`) and the run is not a dry run.
 * - `no-identity`: the repository gives no usable git identity (`HumanActorUnresolvedError`, or an `okfit.actor` that
 *   is not a usable `human:` actor, `ActorConfigInvalidError`).
 * - `actor-not-allowed`: the identity is not in the bundle's non-empty `[actors].humans`
 *   (`HumanActorNotAllowedError`).
 * - `unreadable`: anything else typed: the bundle failed to load (`BundleRootNotFoundError`, `BundleReadError`,
 *   `BundleDepthExceededError`), git could not be asked (`GitCommandError`, `NotARepositoryError`, `UnknownRefError`,
 *   `RepositoryConfigRefusedError`), or a read failed (`PlatformError`).
 *
 * @public
 */
export type VerifyRefusalReason = "read-only" | "no-identity" | "actor-not-allowed" | "unreadable";

/**
 * One bundle's part of a {@link VerifySetPlan}: either it accepts the user (`Ready`, with who they are there and what
 * they could verify) or it refuses them (`Refused`, with why).
 *
 * @remarks
 * `exitCode` of a refusal is the code the failure exits with when it is raised for a single bundle: the typed failure's
 * `Runtime.errorExitCode`, else `3` (the CLI's fallback for a typed failure that carries none); a `read-only` refusal is
 * `0`, since a declared read-only state is not a failure. `message` is one plain line, cleaned of anything a mounted
 * bundle could have put in it and cut at 500 characters, fit to print as it is. `pending` is how many candidates a
 * `read-only` bundle would have offered; it is absent when the bundle's identity does not resolve or the plan asked for no candidates.
 *
 * @public
 */
export type VerifyBundlePlan =
	| {
			readonly _tag: "Ready";
			readonly entry: BundleEntry;
			readonly by: string;
			readonly candidates: ReadonlyArray<PickerCandidate>;
			readonly leftOut: ReadonlyArray<VerifySkip>;
	  }
	| {
			readonly _tag: "Refused";
			readonly entry: BundleEntry;
			readonly reason: VerifyRefusalReason;
			readonly message: string;
			readonly exitCode: number;
			readonly pending?: number;
	  };

/**
 * What a verify run would do in each bundle of a set, in the order of the entries it was asked about.
 *
 * @public
 */
export interface VerifySetPlan {
	readonly bundles: ReadonlyArray<VerifyBundlePlan>;
}

/**
 * Options for {@link planVerifySet}.
 *
 * @public
 */
export interface PlanVerifySetOptions {
	/** Present entries only, in set order. */
	readonly entries: ReadonlyArray<BundleEntry>;
	/**
	 * `"unverified"` offers what {@link loadPickerCandidates} selects, `"stale"` what {@link loadStaleCandidates}
	 * selects, and `"none"` offers nothing: the plan then only decides `Ready` or `Refused` (a batch makes its own
	 * selection). With `"none"` the bundle is not loaded, so `Ready` does not mean the bundle is readable: the caller
	 * handles the load failure of the writer it runs next, per bundle.
	 */
	readonly candidates: "unverified" | "stale" | "none";
	/** A dry run is never refused for access, as the engine's writers treat it. */
	readonly dryRun: boolean;
	/** The verification time a row's `generated.at` is checked against; absent: `now`. */
	readonly at?: DateTime.Utc;
	/** The clock; absent: read once. */
	readonly now?: DateTime.Utc;
}

/** Every typed failure a bundle's rows can end in, as the loaders declare it. */
type PlanFailure = Effect.Error<ReturnType<typeof rowsOf>>;

/**
 * The code a typed failure exits with: its own `Runtime.errorExitCode` marker, else `3`, the CLI's fallback for a typed
 * failure that carries none.
 *
 * @public
 */
export const failureExitCode = (error: unknown): number => {
	const code = Predicate.hasProperty(error, Runtime.errorExitCode) ? error[Runtime.errorExitCode] : undefined;
	return typeof code === "number" ? code : 3;
};

/** The reason a failure that is about who the user is gives, by tag; `undefined` for any other failure. */
const identityReasonOf = (tag: string): VerifyRefusalReason | undefined => {
	switch (tag) {
		case "HumanActorNotAllowedError":
			return "actor-not-allowed";
		case "HumanActorUnresolvedError":
		case "ActorConfigInvalidError":
			return "no-identity";
		default:
			return undefined;
	}
};

/** Maps a loader failure onto its refusal reason by tag: anything that is not about the identity is `unreadable`. */
const reasonOf = (error: PlanFailure): VerifyRefusalReason => identityReasonOf(error._tag) ?? "unreadable";

/** The failures of loading a bundle (`Bundle.load`): the bundle could not be read. */
const LOAD_FAILURE_TAGS: ReadonlySet<string> = new Set([
	"BundleRootNotFoundError",
	"BundleReadError",
	"BundleDepthExceededError",
]);

/**
 * The reason a failure of a bundle's writer carries in the verify batch envelope, where the plan (which did not load the
 * bundle) accepted the bundle first: the plan's own classification of a failure about the identity, `unreadable` for a
 * failure of loading the bundle, and `failed` for anything else, a write that failed.
 *
 * @public
 */
export const writerFailureReason = (error: unknown): VerifyRefusalReason | "failed" => {
	const tag = Predicate.hasProperty(error, "_tag") && typeof error._tag === "string" ? error._tag : undefined;
	if (tag === undefined) return "failed";
	return identityReasonOf(tag) ?? (LOAD_FAILURE_TAGS.has(tag) ? "unreadable" : "failed");
};

const messageOf = (error: PlanFailure | BundleReadOnlyError): string => untrustedLine(error.message);

/** The rows a bundle offers, or just who the user is there when no candidates were asked for. */
const rowsOf = (options: PlanVerifySetOptions, entry: BundleEntry, now: DateTime.Utc) => {
	if (options.candidates === "none") {
		return Derivation.verifier({ cwd: entry.projectRoot, config: entry.config }).pipe(
			Effect.map((by) => ({
				by,
				candidates: [] as ReadonlyArray<PickerCandidate>,
				leftOut: [] as ReadonlyArray<VerifySkip>,
			})),
		);
	}
	const input = {
		bundleRoot: entry.root,
		projectRoot: entry.projectRoot,
		config: entry.config,
		entry,
		now,
		...(options.at === undefined ? {} : { at: options.at }),
	};
	return options.candidates === "stale" ? loadStaleCandidates(input) : loadPickerCandidates(input);
};

const refused = (
	entry: BundleEntry,
	reason: VerifyRefusalReason,
	error: PlanFailure | BundleReadOnlyError,
	exitCode: number,
	pending?: number,
): VerifyBundlePlan => ({
	_tag: "Refused",
	entry,
	reason,
	message: messageOf(error),
	exitCode,
	...(pending === undefined ? {} : { pending }),
});

const planBundle = Effect.fn("Verify.planBundle")(function* (
	options: PlanVerifySetOptions,
	entry: BundleEntry,
	now: DateTime.Utc,
) {
	const rows = yield* Effect.result(rowsOf(options, entry, now).pipe(repositoryTrustFor(entry)));
	const readOnly = yield* Effect.result(guardWrite(entry, options.dryRun));
	if (Result.isFailure(readOnly)) {
		// The count is a courtesy: when the identity does not resolve it is left out.
		const pending =
			options.candidates !== "none" && Result.isSuccess(rows) ? rows.success.candidates.length : undefined;
		return refused(entry, "read-only", readOnly.failure, 0, pending);
	}
	if (Result.isFailure(rows))
		return refused(entry, reasonOf(rows.failure), rows.failure, failureExitCode(rows.failure));
	const ready: VerifyBundlePlan = { _tag: "Ready", entry, ...rows.success };
	return ready;
});

/**
 * Plans a verify run over the bundles of a set: for each bundle, who the user is there and whether the bundle accepts
 * them, plus the concepts they could verify. Reads only; nothing is written, and nothing is asked before a bundle is
 * known to accept the user, so a front end can refuse a bundle before it draws anything.
 *
 * @remarks
 * Each bundle's verifying identity is read from that bundle's own repository's git config (`okfit.actor`, else
 * `user.name` and `user.email`), by a plain value read that the checkout trust rules ({@link repositoryTrustFor}) do
 * not gate: only someone who can write that checkout's local git config can set it, and cloned content cannot. The
 * plan still runs each bundle inside its trust scope, so a read that opts into `inBundleRepository` runs under the
 * bundle's own trust. A typed failure of one bundle is that bundle's `Refused` entry and never stops the others (see
 * {@link VerifyRefusalReason} for the mapping); a defect still dies. Bundles are planned in sequence. With
 * `candidates: "none"` only the identity is resolved: the bundle is not loaded, so an unreadable bundle surfaces in the
 * writer that loads it.
 *
 * @public
 */
export const planVerifySet = Effect.fn("Verify.planVerifySet")(function* (options: PlanVerifySetOptions) {
	const now = options.now ?? (yield* DateTime.now);
	const bundles: Array<VerifyBundlePlan> = [];
	for (const entry of options.entries) bundles.push(yield* planBundle(options, entry, now));
	return { bundles } satisfies VerifySetPlan;
});
