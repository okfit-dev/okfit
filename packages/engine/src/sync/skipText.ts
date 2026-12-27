import { INTEGRITY_KEY } from "@okfit/core";
import { ProfileKeys } from "@okfit/profiles";
import type { SkipReason, SyncSkip } from "./run.js";

/** One sentence per reason; `again` is what a caller does to sync again. */
const REASON_SENTENCE: Readonly<Record<SkipReason, (again: string) => string>> = {
	untracked: (again) => `not tracked by git; add the file to git and commit it, then ${again}`,
	dirty: (again) => `has uncommitted changes; commit the change, then ${again}`,
	unborn: () => "the repository has no commits yet",
	"generated-missing": () =>
		"has no generated block and actors.agent is not configured; set generated.by by hand or configure actors.agent",
	"generated-unsupported": () => "generated.at is a shape sync cannot edit; edit it by hand",
	"integrity-unsupported": () => `${INTEGRITY_KEY} is a shape sync cannot edit; edit it by hand`,
	"renders-unsupported": () => `${ProfileKeys.renders} is a shape sync cannot edit (flow style); edit it by hand`,
	"log-unparseable": () => "log.md could not be parsed; see okfit validate",
	"index-unparseable": (again) =>
		`could not be read (its frontmatter does not close or does not parse); fix it by hand (see okfit validate), then ${again}`,
	"legacy-key-conflict": (again) =>
		`carries both the old and the new spelling of an okfit key; keep the new one, move any value you need into it, delete the old one, then ${again}`,
	"legacy-key-unsupported": () =>
		"has an old okfit key that sync cannot rename in place (flow style, an alias or a `<<` merge in the old block, a duplicate or an explicit `?` key); rename it by hand to the new spelling",
	"symlink-escape": () => "is a symbolic link that leaves the bundle, so it is not read or written",
	symlinked: () =>
		"is, or sits under, a symbolic link that stays inside the bundle, so it is not read or written; sync never writes through a link, so sync the file it points to",
	"changed-during-read": (again) => `changed while it was read, so it was not rewritten; ${again}`,
	"verified-after-now": () =>
		"has a verification that a re-stamp would make current; a human must correct generated.at or that verification",
};

/**
 * Why sync did not stamp a file, as one sentence without the file's name.
 *
 * @param again - what the reader does to sync again, as an instruction that ends the sentence
 *
 * @public
 */
export const syncSkipText = (skip: SyncSkip, again = "run okfit sync again"): string =>
	skip.reason === "verified-after-now" && skip.generatedAt !== undefined && skip.verifiedAt !== undefined
		? `generated.at ${skip.generatedAt} is later than now, but re-stamping it would make the verification dated ${skip.verifiedAt} count without a re-verification; a human must correct generated.at or that verification`
		: REASON_SENTENCE[skip.reason](again);
