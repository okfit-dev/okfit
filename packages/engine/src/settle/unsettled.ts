import type { Git } from "@effected/git";
import { GitFile } from "@effected/git";
import { TomlDocument } from "@effected/toml";
import type { DiagnosticSeverity } from "@okfit/core";
import { Diagnostic, DiagnosticRange, OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Option, Path, Result } from "effect";
import type { BundleSet, CheckoutEntry, UnsettledCheckouts } from "../config/set.js";
import { refusedConfigKeys } from "../mounts/plumbing.js";
import { plainLine } from "../render/plainLine.js";
import { inCheckout } from "../submit/edits.js";
import type { InFlightFile, RetiredCommit } from "../submit/inflight.js";
import { IN_FLIGHT_FILE, InFlightRecord, shownPr, shownTopic } from "../submit/inflight.js";
import { NOT_CANDIDATE, isTopic, policyOf } from "../submit/policy.js";
import type { SettleNext } from "./outcome.js";
import { settleNext } from "./outcome.js";
import { orphansHeld, splitRetired } from "./trust.js";

/**
 * The code of the finding, and the id it goes by in `EngineOptions.disabledChecks`.
 *
 * @internal
 */
export const CHECKOUT_UNSETTLED = "checkout-unsettled";

const NOTHING: UnsettledCheckouts = { findings: [], records: [] };

/** The most topics one unfinished-move message names. */
const MOST_NAMED = 3;

const settle = (checkout: string): string => `run okfit bundles settle ${checkout}`;
const numberOf = (pr: number): string => (pr === 0 ? "" : ` (#${pr})`);
/** An entry as a line names it: its topic, or `entry <n>` for one whose topic is not a topic. */
const named = (topic: string): string => (topic.startsWith("#") ? `entry ${topic.slice(1)}` : topic);

/**
 * What a pull request that needs a person asks for, in the words of the settle monitor (`plugin/src/settle-monitor/lines.ts`).
 * Dropping an entry is the user's call, so it is never an instruction.
 */
const step = (next: SettleNext, topic: string, checkout: string): string => {
	if (next === "submit") {
		return `resolve it, then run okfit bundles submit ${checkout} --topic ${topic} --title "<text>"`;
	}
	if (next === "drop") {
		const name = topic.startsWith("#") ? `'${topic}'` : topic;
		return `a submit cannot fix it; ${settle(checkout)} to see why, or dropping it is the user's call: okfit bundles settle ${checkout} --drop ${name}`;
	}
	return settle(checkout);
};

/** The one message for a checkout move that did not finish: the entries it was for, as far as the record names them. */
const unfinishedMove = (checkout: string, file: InFlightFile, commits: ReadonlyArray<RetiredCommit>): string => {
	const topics = [...new Set(commits.map(({ topic }) => topic))];
	const moved = file.entries.flatMap((entry, index) =>
		topics.includes(entry.topic) ? [{ name: named(shownTopic(entry, index)), pr: numberOf(shownPr(entry)) }] : [],
	);
	// A commit whose entry is gone is named by its own topic, with no pull request.
	const names = moved.length > 0 ? moved : topics.filter(isTopic).map((name) => ({ name, pr: "" }));
	const [only] = names;
	if (only === undefined) return `an earlier checkout move in ${checkout} is unfinished; ${settle(checkout)}`;
	const more = names.length - MOST_NAMED;
	const subject =
		names.length === 1
			? `${only.name} in ${checkout}${only.pr}`
			: `${names
					.slice(0, MOST_NAMED)
					.map(({ name, pr }) => `${name}${pr}`)
					.join(", ")}${more > 0 ? ` and ${more} more` : ""} in ${checkout}`;
	return `an earlier update's checkout move for ${subject} is unfinished; ${settle(checkout)}`;
};

/** The messages for the entries settle marked for a person, one each. */
const needsPerson = (checkout: string, file: InFlightFile): ReadonlyArray<string> => {
	const marked = file.entries.flatMap((entry, index) => {
		if (entry.state !== "needs-resolution") return [];
		const topic = shownTopic(entry, index);
		const pr = shownPr(entry);
		const reason = Option.getOrElse(entry.reason, () => "");
		return [
			{
				topic,
				pr: numberOf(pr),
				next: settleNext({ _tag: "NeedsResolution", topic, pr, reason, paths: [], check: Option.none() }),
			},
		];
	});
	// With several, one drop alone may be refused: settle prints the commands in the order to run them.
	const manyDrops = marked.filter(({ next }) => next === "drop").length > 1;
	return marked.map(({ topic, pr, next }) => {
		const subject = topic.startsWith("#")
			? `the pull request${pr} for ${named(topic)} in ${checkout}`
			: `the pull request for ${topic} in ${checkout}${pr}`;
		return `${subject} needs your resolution; ${step(next === "drop" && manyDrops ? "settle" : next, topic, checkout)}`;
	});
};

/**
 * The git directory of the checkout at `dir`, read from its `.git` with no git run; none when it has none. A `.git` that
 * is a file (a submodule, a linked worktree) points at it.
 */
const gitDirOf = (dir: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const at = path.join(dir, ".git");
		const info = yield* fs.stat(at).pipe(
			Effect.asSome,
			Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
		);
		if (Option.isNone(info)) return Option.none<string>();
		if (info.value.type === "Directory") return Option.some(at);
		const { gitdir } = yield* Effect.fromResult(GitFile.parseResult(yield* fs.readFileString(at)));
		return Option.some(path.resolve(dir, gitdir));
	});

/**
 * What the record of one checkout leaves for a person. Asks git only for a record that names commits of an earlier move
 * and no entry that waits for one: whether the checkout still holds them. A checkout whose git config okfit refuses
 * cannot answer, so it fails.
 */
const messagesOf = (checkout: CheckoutEntry, dir: string, gitDir: string) =>
	Effect.gen(function* () {
		const { name } = checkout;
		const file = yield* (yield* InFlightRecord).read(gitDir);
		const waiting = splitRetired(file, new Set()).unfinished;
		if (waiting.length > 0 || file.carried !== undefined) return [unfinishedMove(name, file, waiting)];
		if (file.retired.length > 0 || file.built.length > 0) {
			if ((yield* refusedConfigKeys(dir).pipe(inCheckout)).length > 0) return yield* Effect.fail("refused" as const);
			const orphans = yield* orphansHeld({ checkout, dir }, file);
			if (orphans.length > 0) return [unfinishedMove(name, file, orphans)];
		}
		return needsPerson(name, file);
	});

/** Where `file` declares the checkout `name`: the key path of its first table or key, or none. */
const placeOf = (text: string, name: string): DiagnosticRange | undefined => {
	const document = TomlDocument.parseResult(text);
	if (Result.isFailure(document)) return undefined;
	const target = ["checkouts", name];
	let table: ReadonlyArray<string> = [];
	for (const expression of document.success.expressions) {
		if (expression._tag === "TomlTrivia") continue;
		const keys = expression.keyPath.map((key) => key.value);
		const full = expression._tag === "TomlKeyValue" ? [...table, ...keys] : keys;
		if (expression._tag !== "TomlKeyValue") table = keys;
		const [first, last] = [expression.keyPath[0], expression.keyPath.at(-1)];
		if (first === undefined || last === undefined || !target.every((key, index) => full[index] === key)) continue;
		return DiagnosticRange.fromOffset(text, first.offset, last.offset + last.length - first.offset);
	}
	return undefined;
};

/** Places the messages of one checkout on the config file that declares it: the project's, or the local one. */
const place = (
	set: BundleSet,
	checkout: CheckoutEntry,
	severity: DiagnosticSeverity,
	messages: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		if (messages.length === 0) return [];
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const source = set.sources.find(({ tier }) => tier === checkout.declaredIn);
		const text = source === undefined ? "" : yield* fs.readFileString(source.path).pipe(Effect.orElseSucceed(() => ""));
		const range = placeOf(text, checkout.name);
		return messages.map((message) =>
			Diagnostic.make({
				file: source === undefined ? "" : path.relative(set.projectRoot, source.path),
				code: CHECKOUT_UNSETTLED,
				severity,
				message: plainLine(message),
				...(range === undefined ? {} : { range }),
			}),
		);
	});

/**
 * `checkout-unsettled`: what the checkouts okfit submits from have left over, read from their in-flight records on this
 * machine. A finding of the set itself, not of any bundle.
 *
 * @remarks
 * Per checkout: one finding for a move that did not finish and nothing more, else one for each pull request that settle
 * marked `needs-resolution`. A pull request that is only open gives none, and a record that cannot be read gives one.
 * Whether a move is unfinished and what an entry asks for next are settle's own answers (`trust.ts`, `settleNext`), and
 * the checkouts are the ones settle looks at (`policyOf`). A message is a fixed phrase around a checkout name, a topic
 * (or an entry's position) and a pull request number: no other text of the record is shown.
 *
 * Nothing is read when no checkout takes submissions or the lint is `off` in the consumer's config. No network, and
 * nothing is written.
 *
 * @internal
 */
export const unsettledOf = (
	set: BundleSet,
): Effect.Effect<UnsettledCheckouts, never, FileSystem.FileSystem | Path.Path | Git> =>
	Effect.gen(function* () {
		const severity = OkfitConfig.severityFor(set.config, CHECKOUT_UNSETTLED);
		if (severity === "off") return NOTHING;
		const candidates = set.checkouts.filter((checkout) =>
			Result.match(policyOf(checkout, set.config), {
				onFailure: ({ code }) => !NOT_CANDIDATE.has(code),
				onSuccess: () => true,
			}),
		);
		if (candidates.length === 0) return NOTHING;
		const path = yield* Path.Path;
		const found = yield* Effect.forEach(candidates, (checkout) =>
			Effect.gen(function* () {
				const dir = checkout.real ?? checkout.path;
				const { name } = checkout;
				const unreadable = `okfit cannot read what is in flight in ${name}, so work may be left there; ${settle(name)} to see why`;
				const gitDir = yield* Effect.option(gitDirOf(dir));
				if (Option.isNone(gitDir))
					return { records: [], findings: yield* place(set, checkout, severity, [unreadable]) };
				if (Option.isNone(gitDir.value)) return NOTHING;
				const at = gitDir.value.value;
				const messages = yield* messagesOf(checkout, dir, at).pipe(Effect.orElseSucceed(() => [unreadable]));
				return {
					records: [path.join(at, IN_FLIGHT_FILE)],
					findings: yield* place(set, checkout, severity, messages),
				};
			}),
		).pipe(Effect.provide(InFlightRecord.layer));
		return {
			findings: found.flatMap(({ findings }) => findings),
			records: found.flatMap(({ records }) => records),
		};
	});
