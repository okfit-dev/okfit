import { CliExit } from "@effected/cli-kit";
import { CoreChecks, LintCode } from "@okfit/core";
import type {
	AppliedFixes,
	BundleEntry,
	BundleSet,
	Engine,
	JsonLintFixes,
	RepositoryFiles,
	RevalidateTier,
	SetRunResult,
} from "@okfit/engine";
import { FixWriteError, applyFixes, failureExitCode, fixRepository } from "@okfit/engine";
import type { DateTime } from "effect";
import { Console, Effect, Option, Result } from "effect";
import { oneLine } from "../render/text.js";
import { bundleHeading, printSkipped, targetScopes, writablePresent } from "./bundle-set.js";
import { perBundle } from "./per-bundle.js";
import { failureMessage, reportFailure } from "./report-failure.js";
import { usageError } from "./validate-usage.js";

/** One entry of the envelope's `lint_fixes.bundles`. */
type BundleFixes = JsonLintFixes["bundles"][number];

/** The envelope's `lint_fixes.outside`: the files outside every bundle. */
type RepositoryFixes = NonNullable<JsonLintFixes["outside"]>;

const namespaceOf = (code: string): string | undefined => (code.includes("/") ? code.split("/", 1)[0] : undefined);

/**
 * Refuses a `--code` that names no lint code and no namespace of one: core's, or one the loaded profile of any of
 * `entries` declares.
 *
 * @internal
 */
export const checkCodes = (codes: ReadonlyArray<string>, entries: ReadonlyArray<BundleEntry>) => {
	const known = new Set<string>([
		...LintCode.literals,
		...CoreChecks.markdown.codes,
		...entries.flatMap(({ profile }) =>
			Option.isNone(profile)
				? []
				: Object.keys(profile.value.manifest.codes ?? {}).map((code) => `${profile.value.name}/${code}`),
		),
	]);
	const namespaces = new Set([...known].map(namespaceOf));
	const unknown = codes.filter((code) => !known.has(code) && !namespaces.has(code));
	return unknown.length === 0
		? Effect.void
		: Effect.fail(
				usageError(
					`--code ${unknown.join(", ")}: no lint code or namespace has that name (a code is written as a report prints it, a namespace as "markdown")`,
				),
			);
};

/** The text `--fix` prints for one bundle, or for the files outside them, before the report. Every name in it may come from the bundle, so each is cleaned. */
const printFixes = (fixes: Omit<BundleFixes, "bundle">, dryRun: boolean, heading?: string) =>
	Effect.gen(function* () {
		const files = fixes.applied.length;
		const summary = `${dryRun ? "Would fix" : "Fixed"} ${files} file${files === 1 ? "" : "s"}`;
		yield* Console.log(heading === undefined ? summary : `${heading}: ${summary}`);
		for (const { path, codes } of fixes.applied)
			yield* Console.log(`  ${oneLine(path)}: ${codes.map(oneLine).join(", ")}`);
		for (const { file, reason } of fixes.refused) yield* Console.log(`refused: ${oneLine(file)}: ${oneLine(reason)}`);
		if (fixes.drifts.length > 0) {
			yield* Console.log(`Integrity drifted (re-verify with okfit verify): ${fixes.drifts.map(oneLine).join(", ")}`);
		}
	});

const idle = (bundle: string): BundleFixes => ({ bundle, applied: [], refused: [], drifts: [], settled: true });

const doneIn = (bundle: string, { edits, refused, drifts, settled }: AppliedFixes): BundleFixes => ({
	bundle,
	applied: edits.map(({ path, codes }) => ({ path, codes })),
	refused,
	drifts,
	settled,
});

/**
 * `okfit lint --fix`: applies the safe fixes of what `result` reports, in every writable bundle of the run, and answers
 * what it did for the envelope and whether `result` is `stale`: something was written, or refused because the disk may no
 * longer hold what was planned over, so the caller reports what is there now.
 *
 * @remarks
 * Positional targets narrow the fixes as they narrow the report. A run over one bundle fails as that bundle's fix does;
 * over several, one bundle's failure is reported on stderr, sets the exit code and leaves the others to run, and a
 * read-only one is skipped with a note. A dry run plans read-only bundles too.
 *
 * @internal
 */
export const fixLint = (input: {
	readonly engine: Engine;
	readonly set: BundleSet;
	readonly result: SetRunResult;
	readonly targets: ReadonlyArray<string>;
	readonly codes: ReadonlyArray<string>;
	readonly dryRun: boolean;
	readonly cwd: string;
	readonly now: DateTime.Utc;
	readonly tier: RevalidateTier;
	/** Print what was done as text; `false` for JSON, whose envelope carries it. */
	readonly text: boolean;
}) =>
	Effect.gen(function* () {
		const { set, dryRun, targets, text } = input;
		const present = input.result.runs.filter((run) => run.entry.state === "present");
		const loaded = present.flatMap(({ entry, result }) =>
			Option.isSome(result) ? [{ entry, name: entry.name, bundle: result.value.bundle }] : [],
		);
		const scopes = targets.length === 0 ? undefined : yield* targetScopes(targets, loaded, input.cwd);
		const inScope = loaded.map(({ entry }) => entry).filter(({ name }) => scopes === undefined || scopes.has(name));
		const fix = (entry: BundleEntry) => {
			const files = scopes?.get(entry.name);
			return Effect.map(
				applyFixes({
					engine: input.engine,
					entry,
					now: input.now,
					tier: input.tier,
					dryRun,
					// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
					...(files === undefined ? {} : { files }),
					...(input.codes.length === 0 ? {} : { codes: input.codes }),
				}),
				(applied) => doneIn(entry.name, applied),
			);
		};
		const answer = (bundles: ReadonlyArray<BundleFixes>) => ({
			fixes: { dry_run: dryRun, bundles } satisfies JsonLintFixes,
			stale:
				!dryRun &&
				bundles.some(
					({ applied, refused, failed }) => applied.length > 0 || refused.length > 0 || failed !== undefined,
				),
		});

		// The form follows the bundles the run acts on, not how many loaded: one that did not load is still one of the run.
		const [only] = inScope;
		if (present.length === 1 && only !== undefined) {
			const done = yield* fix(only);
			if (text) yield* printFixes(done, dryRun);
			return answer([done]);
		}

		// A dry run writes nothing, so it plans a read-only bundle too (the engine's guard allows it).
		const { writable, skipped } = dryRun ? { writable: inScope, skipped: [] } : writablePresent(inScope);
		if (scopes !== undefined && inScope.length > 0 && writable.length === 0) {
			return yield* usageError(
				`--fix cannot write ${skipped.map((entry) => entry.name).join(", ")}: the bundle(s) that hold the target(s) are read-only (--dry-run shows the plan)`,
			);
		}
		yield* printSkipped(skipped);
		const outcomes = yield* perBundle({
			set,
			entries: writable,
			// The heading rides on the summary line, so perBundle prints none.
			grouped: false,
			run: fix,
			print: (entry, done) => (text ? printFixes(done, dryRun, bundleHeading(set, entry)) : Effect.void),
			onFailure: (entry, error) => reportFailure(error, bundleHeading(set, entry)),
		});
		const failed = (bundle: string, message: string, exit_code: number, written: ReadonlyArray<string> = []) => ({
			...idle(bundle),
			failed: { message, exit_code, written },
		});
		return answer(
			present.flatMap(({ entry, result }): ReadonlyArray<BundleFixes> => {
				const { name } = entry;
				const outcome = outcomes.find((one) => one.entry.name === name)?.result;
				if (outcome !== undefined) {
					if (Result.isSuccess(outcome)) return [outcome.success];
					const error = outcome.failure;
					const written = error instanceof FixWriteError ? error.written : [];
					return [failed(name, failureMessage(error), failureExitCode(error), written)];
				}
				if (skipped.includes(entry)) return [{ ...idle(name), skipped: "read-only" }];
				// A present bundle that did not load failed with the finding the report carries for it; with positional targets it
				// holds none of them and is not covered.
				return Option.isNone(result) && scopes === undefined
					? [failed(name, oneLine(entry.issues.at(-1)?.message ?? "the bundle could not be loaded"), 2)]
					: [];
			}),
		);
	});

/**
 * `okfit lint --fix` over the files outside every bundle that the run covers: applies the safe fixes of what is found in
 * them and answers what it did for the envelope.
 *
 * @remarks
 * The bundles are written by then, so a write that fails is reported on stderr, sets the exit code and leaves the run to
 * report what is there, as one bundle's failure does among several.
 *
 * @internal
 */
export const fixOutside = (input: {
	readonly set: BundleSet;
	readonly listed: RepositoryFiles;
	readonly codes: ReadonlyArray<string>;
	readonly dryRun: boolean;
	/** Print what was done as text; `false` for JSON, whose envelope carries it. */
	readonly text: boolean;
}) =>
	Effect.gen(function* () {
		const { set, listed, codes, dryRun } = input;
		const heading = "files outside the bundles";
		const outcome = yield* Effect.result(
			fixRepository({
				set,
				listed,
				dryRun,
				// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
				...(codes.length === 0 ? {} : { codes }),
			}),
		);
		if (Result.isFailure(outcome)) {
			const error = outcome.failure;
			const exit_code = yield* reportFailure(error, heading);
			yield* CliExit.set(exit_code);
			return {
				applied: [],
				refused: [],
				settled: true,
				failed: { message: failureMessage(error), exit_code, written: error.written },
			} satisfies RepositoryFixes;
		}
		const { edits, refused, settled } = outcome.success;
		const done: RepositoryFixes = {
			applied: edits.map(({ path, codes: fixed }) => ({ path, codes: fixed })),
			refused,
			settled,
		};
		if (input.text) yield* printFixes({ ...done, drifts: [] }, dryRun, heading);
		return done;
	});
