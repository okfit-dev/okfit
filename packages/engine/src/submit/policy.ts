import { GlobPattern, GlobPatternOptions } from "@effected/glob";
import type { OkfitConfig } from "@okfit/core";
import { Option, Result, Schema } from "effect";
import type { CheckoutEntry } from "../config/set.js";

/**
 * Why a submit is refused before anything runs.
 *
 * @public
 */
export const SubmitRefusalCode = Schema.Literals([
	"read-only",
	"unmanaged",
	"not-present",
	"invalid",
	"no-contribute",
	"invalid-contribute",
	"untrusted-config",
	"signing-not-set-up",
	"no-token",
	"rules-mismatch",
	"origin-mismatch",
	"mid-operation",
	"invalid-topic",
	"not-github",
	"needs-approval",
	"local-remote",
	"checkout-moved",
	// Since `okfit bundles settle`: submit settles its checkout first, under the checkout's lock.
	"busy",
	"unsettled",
	"unresolved-conflict",
	// The update of a pull request settle marked needs-resolution, refused at the lease.
	"foreign-commit",
	"in-merge-queue",
	"pull-request-not-open",
	// The update would take a part of the pull request's change out of it.
	"change-incomplete",
]);

/**
 * The reason a submit is refused, as a value: the checkout and a stable code.
 *
 * @public
 */
export class SubmitRefusal extends Schema.TaggedError<SubmitRefusal>()("SubmitRefusal", {
	checkout: Schema.String,
	code: SubmitRefusalCode,
	message: Schema.String,
}) {}

/**
 * How a change reaches a knowledge repository: its `[contribute]` table with the defaults filled in and the
 * consumer's `[submit]` signing choice folded in.
 *
 * @public
 */
export interface SubmitPolicy {
	readonly flow: "pull-request" | "push";
	readonly branchPattern: string;
	readonly merge: "auto-squash" | "squash" | "none";
	/** Sign the commits: the repository requires it, or the consumer asked for it. */
	readonly sign: boolean;
	/** The repository itself requires signed commits (`signed = true`). */
	readonly repoRequiresSign: boolean;
	readonly needsApproval: ReadonlyArray<string>;
}

const DOTS = GlobPatternOptions.make({ dot: true });

const refuse = (checkout: CheckoutEntry, code: typeof SubmitRefusalCode.Type, message: string) =>
	Result.fail(new SubmitRefusal({ checkout: checkout.name, code, message }));

/**
 * The submit policy of a checkout, or the first of its own gates it fails: invalid, not present, unmanaged,
 * read-only (by its access, or as a code repository), then no `[contribute]` table.
 *
 * @public
 */
export const policyOf = (
	checkout: CheckoutEntry,
	consumer: OkfitConfig,
): Result.Result<SubmitPolicy, SubmitRefusal> => {
	if (checkout.state === "invalid") {
		return refuse(checkout, "invalid", `checkout ${checkout.name} is invalid: its path leaves another checkout`);
	}
	if (checkout.state === "not-mounted") {
		return refuse(checkout, "not-present", `checkout ${checkout.name} is not mounted`);
	}
	if (!checkout.managed) return refuse(checkout, "unmanaged", `checkout ${checkout.name} is not managed by okfit`);
	if (checkout.access === "read") return refuse(checkout, "read-only", `checkout ${checkout.name} is read-only`);
	if (checkout.codeRepository === true) {
		return refuse(
			checkout,
			"read-only",
			`checkout ${checkout.name} is a code repository, whose bundle is read-only wherever it is mounted; make the change in that repository`,
		);
	}
	if (Option.isNone(checkout.contribute)) {
		return refuse(checkout, "no-contribute", `checkout ${checkout.name} declares no [contribute] table`);
	}
	const contribute = checkout.contribute.value;
	const branchPattern = contribute.branch ?? "okf/{topic}";
	if (branchPattern.split("{topic}").length !== 2) {
		return refuse(
			checkout,
			"invalid-contribute",
			`checkout ${checkout.name}: [contribute] branch ${JSON.stringify(branchPattern)} must contain {topic} exactly once`,
		);
	}
	const needsApproval = contribute.needs_approval ?? [];
	for (const glob of needsApproval) {
		if (Result.isFailure(GlobPattern.compileResult(glob, DOTS))) {
			return refuse(
				checkout,
				"invalid-contribute",
				`checkout ${checkout.name}: [contribute] needs_approval glob ${JSON.stringify(glob.length > 80 ? `${glob.slice(0, 80)}...` : glob)} does not compile`,
			);
		}
	}
	const repoRequiresSign = contribute.signed === true;
	return Result.succeed({
		flow: contribute.flow ?? "pull-request",
		branchPattern,
		merge: contribute.merge ?? "auto-squash",
		sign: repoRequiresSign || consumer.submit?.sign === true,
		repoRequiresSign,
		needsApproval,
	});
};

/**
 * The local branch a writable checkout sits on after a submit: `origin/<followed>` plus one local commit per
 * in-flight pull request.
 *
 * @internal
 */
export const LOCAL_BRANCH = "okf/local";

/**
 * Policy refusals that only say "not a candidate": skipped, not refused, when no checkout is named.
 *
 * @internal
 */
export const NOT_CANDIDATE: ReadonlySet<string> = new Set<string>(["invalid", "not-present", "unmanaged", "read-only"]);

/**
 * A topic: lowercase words joined by single hyphens, at most 60 characters.
 *
 * @public
 */
export const isTopic = (text: string): boolean => text.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);

/**
 * The branch for a topic: the pattern with `{topic}` replaced, suffixed `-2`, `-3`, ... until it is not in `taken`.
 *
 * @public
 */
export const branchFor = (pattern: string, topic: string, taken: ReadonlySet<string>): string => {
	const base = pattern.split("{topic}").join(topic);
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base}-${n}`;
		if (!taken.has(candidate)) return candidate;
	}
};

/**
 * The paths that match some `needs_approval` glob, in input order. `policyOf` has already refused a glob that does
 * not compile; if one still fails to compile here it matches every path, so the gate fails closed.
 *
 * @public
 */
export const matchesNeedsApproval = (
	paths: ReadonlyArray<string>,
	globs: ReadonlyArray<string>,
): ReadonlyArray<string> => {
	const matchers = globs.map((glob) => {
		const result = GlobPattern.compileResult(glob, DOTS);
		return Result.isSuccess(result) ? (path: string) => result.success.matches(path) : () => true;
	});
	return paths.filter((path) => matchers.some((matches) => matches(path)));
};
