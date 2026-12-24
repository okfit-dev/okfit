import type { Document } from "@effected/cli-kit";
import { Doc } from "@effected/cli-kit";
import type { ProfileGrant, TrustPlan } from "@okfit/engine";
import { identifiedRoot, oneLine } from "./text.js";

const fact = (text: string) => Doc.line(text, { wrap: false });

/** The shortest digest prefix a person can compare. */
const SHORT = 12;

/** The line for a bundle whose profile a grant would leave out, or for a rule module (of no bundle), with why. */
const leftOutLine = (each: TrustPlan["skipped"][number]): string =>
	`left out${each.bundle === "" ? "" : ` (bundle ${oneLine(each.bundle)})`}: ${oneLine(each.because)}`;

/** What a grant would cover: a profile with its two files, or a module of markdown rules with its one. */
const coveredLines = (each: TrustPlan["profiles"][number]): ReadonlyArray<string> => {
	const digest = `  digest: ${each.digest.slice(0, SHORT)}${each.pin === null ? " (outside the repository: cannot be pinned)" : ""}`;
	return each.kind === "markdown-rules"
		? [
				`markdown rules "${oneLine(each.name)}" (the project's): ${oneLine(each.bytes.toString())} bytes of code`,
				`  code module: ${oneLine(each.module)}`,
				digest,
			]
		: [
				`profile "${oneLine(each.name)}" (bundle ${oneLine(each.bundle)}): ${oneLine(each.bytes.toString())} bytes of code and manifest`,
				`  manifest: ${oneLine(each.manifest)}`,
				`  code module: ${oneLine(each.module)}`,
				digest,
			];
};

/**
 * The lines that say what a grant would cover: the repository's root, then each profile with its two files, their size and the
 * start of the digest the grant pins. Every path and name is cleaned: they come from a repository's own files.
 */
export const trustPlanLines = (plan: TrustPlan, mode: "pinned" | "track"): ReadonlyArray<string> => [
	`repository: ${identifiedRoot(plan.root)}`,
	...plan.profiles.flatMap(coveredLines),
	...plan.skipped.map(leftOutLine),
	...plan.kept.map(
		(kept) =>
			`kept unchanged from the grant this repository holds: ${oneLine(kept.manifest)} (digest ${kept.digest.slice(0, SHORT)})`,
	),
	...(plan.replaces === null
		? []
		: [
				`replaces the whole grant this repository holds, and keeps none of it: its ${plan.replaces.reason} was ${oneLine(plan.replaces.was)} and is now ${oneLine(plan.replaces.now)}`,
			]),
	...(plan.owner === null ? [] : [`files of another user (uid ${plan.owner}) are accepted for this repository`]),
	mode === "track"
		? `mode: track (covers every profile and rule module under ${oneLine(plan.root)} now and later, whatever its code becomes, and nothing is checked again; okfit context says when a profile changed)`
		: "mode: pinned (the code runs only while the manifest and the entry module read as shown here, and a change to either holds it until you grant again; files the entry module imports are not checked, and a change to one runs without asking)",
];

/** `okfit trust`'s human output after the plan: what happened, and the next step. */
export const humanTrustDoc = (input: {
	readonly action: "recorded" | "unchanged" | "dry-run" | "nothing";
	readonly plan: TrustPlan;
	readonly mode: "pinned" | "track";
	readonly note?: string | undefined;
}): Document => {
	const lines =
		input.action === "nothing"
			? [
					input.plan.skipped.length === 0
						? `no profile or rule module of ${oneLine(input.plan.root)} needs a grant`
						: `nothing can be granted in ${oneLine(input.plan.root)}: what was found there is left out, below`,
					...input.plan.skipped.map(leftOutLine),
				]
			: [
					...trustPlanLines(input.plan, input.mode),
					input.action === "dry-run"
						? "dry run: nothing was written"
						: input.action === "unchanged"
							? "this repository already holds exactly this grant; nothing changed"
							: "granted: this repository's profile code may run on this machine",
					...(input.action === "recorded" ? ["undo it with: okfit untrust"] : []),
				];
	return [...lines, ...(input.note === undefined ? [] : [input.note])].map(fact);
};

/** One grant as `okfit trust --list` prints it. */
const grantLines = (grant: ProfileGrant): ReadonlyArray<string> => [
	`${identifiedRoot(grant.root)}  ${grant.mode}  granted ${oneLine(grant.at)}${grant.owner === null ? "" : `  accepts uid ${grant.owner}`}`,
	...grant.profiles.map((profile) => `  ${oneLine(profile.manifest)}  ${profile.digest.slice(0, SHORT)}`),
];

/** `okfit trust --list`: every grant, or the words for none. */
export const humanGrantsDoc = (grants: ReadonlyArray<ProfileGrant>): Document =>
	(grants.length === 0 ? ["no repository holds a profile-code grant on this machine"] : grants.flatMap(grantLines)).map(
		fact,
	);

/** `okfit untrust`'s human output. */
export const humanUntrustDoc = (input: {
	readonly action: "removed" | "absent" | "pruned";
	readonly roots: ReadonlyArray<string>;
	readonly root: string | null;
}): Document => {
	const lines =
		input.action === "absent"
			? [`${input.root === null ? "no grant" : `no grant for ${identifiedRoot(input.root)}`} to remove`]
			: input.action === "pruned"
				? [
						input.roots.length === 0
							? "no grant names a directory that is gone; nothing removed"
							: `removed ${input.roots.length} ${input.roots.length === 1 ? "grant" : "grants"} for directories that are gone`,
						...input.roots.map((root) => `  ${identifiedRoot(root)}`),
					]
				: [
						input.roots.length === 1 && input.root !== null
							? `removed the grant for ${identifiedRoot(input.root)}; its profile code is held again`
							: `removed ${input.roots.length} ${input.roots.length === 1 ? "grant" : "grants"}; profile code is held again`,
						...(input.roots.length > 1 ? input.roots.map((root) => `  ${identifiedRoot(root)}`) : []),
					];
	return lines.map(fact);
};
