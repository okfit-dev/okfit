import type { BundleSet, Distribution, JsonFixes, JsonLintFixes, RepositoryRun, SetRunResult } from "@okfit/engine";
import {
	belongsToCodeRepository,
	collect,
	collectSet,
	foldCheckFailures,
	forDiagnostics,
	setEnvelope,
	sort,
} from "@okfit/engine";
import { Effect, Option, Path } from "effect";
import { CLI_VERSION } from "../version.js";
import { scopeSet } from "./bundle-set.js";
import type { RepositoryReport } from "./repository.js";

/**
 * What `validate` and `lint` report about a set run: the findings (narrowed to the positional targets, conformance
 * dropped for `lint`), the exit code over them, and the collected `bundles` array.
 *
 * @remarks
 * Naming a bundle asks about that bundle only, so the findings of the set itself are left out. `diagnostics` is every
 * finding; `inBundles` leaves out those of `outside`, the files outside the bundles, which name no bundle either.
 *
 * @internal
 */
export const reportOf = (options: {
	readonly result: SetRunResult;
	readonly named: boolean;
	readonly targets: ReadonlyArray<string>;
	readonly cwd: string;
	/** `lint` reports the lint and profile tiers only. */
	readonly withoutConformance?: boolean;
	/** What the files outside the bundles gave, already narrowed to the targets; absent when none were linted. */
	readonly outside?: RepositoryRun | undefined;
}) =>
	Effect.gen(function* () {
		const collected = collectSet(
			{ ...options.result, issues: options.named ? [] : options.result.issues },
			yield* Path.Path,
			{
				listed: options.named || options.targets.length > 0,
				reported: (d) => options.withoutConformance !== true || d.source !== "core.conformance",
			},
		);
		const ran = options.result.runs.flatMap((run) =>
			Option.isSome(run.result)
				? [
						{
							name: run.entry.name,
							bundle: run.result.value.bundle,
							elsewhere: belongsToCodeRepository(options.result.projectRoot, run.entry),
						},
					]
				: [],
		);
		const refused = options.result.runs.flatMap(({ entry, result }) =>
			entry.state === "present" && Option.isNone(result) ? [entry] : [],
		);
		// A check that failed on several documents says so once, on the first document the run was asked about: the fold is
		// after the narrowing, so a target that is not the first still shows the failure.
		const scoped = yield* scopeSet(collected.diagnostics, options.targets, ran, options.cwd, refused);
		const inBundles = foldCheckFailures(scoped);
		const { outside: run } = options;
		const outside: RepositoryReport | undefined =
			run === undefined ? undefined : { run, diagnostics: sort(collect([], run.diagnostics, [])) };
		const diagnostics = outside === undefined ? inBundles : sort([...outside.diagnostics, ...inBundles]);
		return { collected, diagnostics, inBundles, outside, code: forDiagnostics(diagnostics) };
	});

/**
 * The JSON envelope of a `validate` or `lint` run. One bundle in the run: its root, profile and OKF version, as for a
 * single-bundle project; several: the project root and nulls.
 *
 * @internal
 */
export const reportEnvelope = (options: {
	readonly set: BundleSet;
	readonly result: SetRunResult;
	readonly report: Effect.Success<ReturnType<typeof reportOf>>;
	readonly distribution: Option.Option<Distribution>;
	readonly target?: string;
	readonly fixes?: JsonFixes;
	readonly lintFixes?: JsonLintFixes;
}) => {
	return setEnvelope({
		okfitVersion: CLI_VERSION,
		producer: "okfit",
		set: options.set,
		result: options.result,
		collected: options.report.collected,
		diagnostics: options.report.diagnostics,
		exitCode: options.report.code,
		// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
		...(options.target === undefined ? {} : { target: options.target }),
		...(options.fixes === undefined ? {} : { fixes: options.fixes }),
		...(options.lintFixes === undefined ? {} : { lintFixes: options.lintFixes }),
		...(options.report.outside === undefined
			? {}
			: {
					outside: {
						files: options.report.outside.run.files.length,
						unread: options.report.outside.run.unread,
					},
				}),
		...(Option.isSome(options.distribution) ? { distribution: options.distribution.value } : {}),
	});
};
