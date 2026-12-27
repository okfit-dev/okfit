import type { LoadedBundle } from "@okfit/core";
import { OkfVersion } from "@okfit/core";
import type { Path } from "effect";
import { Option } from "effect";
import { absenceOf } from "../config/absence.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import { belongsToCodeRepository } from "../config/set.js";
import { secretsReport } from "../secrets/describe.js";
import { whyNotValidated } from "../validate/refusedCheckout.js";
import type { SetRunResult } from "../validate/runSet.js";
import { diagnosticsOf } from "../validate/runSet.js";
import type { Distribution } from "./distribution.js";
import { foldCheckFailures } from "./failures.js";
import type { JsonBundle, JsonEnvelope, JsonFixes, JsonLintFixes, JsonRepository, JsonUncounted } from "./json.js";
import { json } from "./json.js";
import type { RenderedDiagnostic } from "./sort.js";
import { collect, sort } from "./sort.js";

/**
 * What a JSON envelope needs from a run over a bundle set.
 *
 * @public
 */
export interface CollectedSet {
	/** Every finding of the run, each naming its bundle (none for a finding of the set itself), in `sort` order. */
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
	/** One entry per bundle of the run, in the order of the run. */
	readonly bundles: ReadonlyArray<JsonBundle>;
	/** The concepts of every bundle that ran; `0` for one that is not mounted or invalid. */
	readonly concepts: number;
}

/**
 * The `bundles` entry of one bundle: its name, path under `projectRoot` (relative by `path`'s platform rules, joined
 * with `/` on every platform), access, state and declaration, and what is known of it once loaded. `loaded` is `undefined` for a bundle that was not loaded (`not-mounted` or `invalid`), which
 * reports `concepts: 0` and `null` for `okf_version` and `profile`.
 *
 * @public
 */
export const describeBundle = (
	path: Path.Path,
	projectRoot: string,
	entry: BundleEntry,
	loaded: LoadedBundle | undefined,
): JsonBundle => {
	const relative = path.relative(projectRoot, entry.root);
	const reason = absenceOf(entry);
	return {
		name: entry.name,
		path: relative === "" ? "." : relative.split(path.sep).join("/"),
		access: entry.access,
		state: entry.state,
		declared_in: entry.declaredIn,
		concepts: loaded === undefined ? 0 : loaded.concepts.size,
		okf_version: loaded === undefined ? null : Option.getOrNull(OkfVersion.declared(loaded)),
		profile: loaded === undefined ? null : Option.match(entry.profile, { onNone: () => null, onSome: (p) => p.name }),
		...(reason === undefined ? {} : { reason }),
	};
};

/**
 * {@link describeBundle} for a listing, which says why a present bundle it could not read counts no concepts.
 *
 * @public
 */
export const describeListed = (...args: Parameters<typeof describeBundle>): JsonBundle => {
	const [, , entry, loaded] = args;
	const row = describeBundle(...args);
	return entry.state === "present" && loaded === undefined ? { ...row, reason: "it could not be read" } : row;
};

/** What of a run {@link collectSet} reports. @public */
export interface CollectSetOptions {
	/**
	 * The run was asked about its bundles by name, or by a file of theirs, so a mounted code repository's findings are
	 * reported like any other's. Left out, they are counted in the bundle's `uncounted` and nowhere else.
	 */
	readonly listed?: boolean;
	/** The findings the caller reports at all (`okfit lint` leaves conformance out); every one by default. */
	readonly reported?: (diagnostic: RenderedDiagnostic) => boolean;
}

/** The findings of one bundle by severity, a failed check once, as the report on that bundle alone counts them. */
const uncountedOf = (found: ReadonlyArray<RenderedDiagnostic>): JsonUncounted => {
	const counts = { errors: 0, warnings: 0, info: 0 };
	let migration = 0;
	for (const { severity, source } of foldCheckFailures(sort(found))) {
		if (source === "migrate") migration++;
		else counts[severity === "error" ? "errors" : severity === "warning" ? "warnings" : "info"]++;
	}
	return migration === 0 ? counts : { ...counts, migration_findings: migration };
};

/**
 * Turns a set run into the pieces of the JSON envelope: the flat, sorted findings with each bundle named, the `bundles`
 * array and the concept total.
 *
 * @remarks
 * A bundle named in the run stamps every finding it has, even when it is the only one, so a consumer never branches on
 * the count. The set's own findings (`SetRunResult.issues`) belong to no bundle and carry no `bundle`. A bundle that
 * is `not-mounted` or `invalid` is listed with `concepts: 0` and `null` for `okf_version` and `profile`; an invalid one
 * still reports its own config finding. The findings of a mounted code repository's own bundle that is present are that
 * repository's to fix: unless the run was asked about it (`listed`) they are only counted, in its `uncounted`. The exit code is `forDiagnostics` over `diagnostics`, the worst across bundles.
 *
 * @public
 */
export const collectSet = (result: SetRunResult, path: Path.Path, options: CollectSetOptions = {}): CollectedSet => {
	const reported = options.reported ?? (() => true);
	const diagnostics: Array<RenderedDiagnostic> = collect([], result.issues, []).filter(reported);
	// One by one: a bundle can have more findings than one call takes arguments.
	const add = (found: ReadonlyArray<RenderedDiagnostic>): void => {
		for (const diagnostic of found) if (reported(diagnostic)) diagnostics.push(diagnostic);
	};
	const bundles: Array<JsonBundle> = [];
	let concepts = 0;
	for (const run of result.runs) {
		const { entry } = run;
		const left = belongsToCodeRepository(result.projectRoot, entry) && options.listed !== true;
		if (Option.isSome(run.result)) {
			const ran = run.result.value;
			const found = collect(ran.report.conformance, ran.report.lint, ran.profileDiagnostics, ran.migration, entry.name);
			if (!left) add(found);
			concepts += ran.bundle.concepts.size;
			const secrets = Option.getOrUndefined(run.secrets ?? Option.none());
			bundles.push({
				...describeBundle(path, result.projectRoot, entry, ran.bundle),
				...(left ? { uncounted: uncountedOf(found.filter(reported)) } : {}),
				...(secrets === undefined ? {} : { secrets: secretsReport(path, result.projectRoot, secrets) }),
			});
		} else {
			const issues = diagnosticsOf(run);
			const found = collect([], issues, [], [], entry.name);
			const why = left && entry.state === "present" ? whyNotValidated(entry.name, issues) : undefined;
			// One that could not be read at all is that repository's to repair; one placed wrong is still the project's finding.
			if (why === undefined) add(found);
			bundles.push({
				...describeBundle(path, result.projectRoot, entry, undefined),
				...(why === undefined ? {} : { reason: why, uncounted: uncountedOf(found) }),
			});
		}
	}
	return { diagnostics: sort(diagnostics), bundles, concepts };
};

/**
 * The JSON envelope of a run over a bundle set, built from the run, its {@link collectSet} pieces and the findings the
 * caller settled on (`diagnostics`, which may be narrowed from `collected.diagnostics`, and the `exitCode` over them).
 *
 * @remarks
 * One bundle in the run: its root, profile and OKF version, as for a single-bundle project; several (or none): the
 * project root and nulls. `okfitVersion` and `producer` name the front end that built the report.
 *
 * @public
 */
export const setEnvelope = (input: {
	readonly okfitVersion: string;
	readonly producer: string;
	readonly set: BundleSet;
	readonly result: SetRunResult;
	readonly collected: CollectedSet;
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
	readonly exitCode: 0 | 1 | 2;
	readonly target?: string;
	readonly fixes?: JsonFixes;
	/** What `lint --fix` did; omitted from the envelope when absent. */
	readonly lintFixes?: JsonLintFixes;
	/** The files outside every bundle the run covered; omitted from the envelope when absent. */
	readonly outside?: JsonRepository;
	readonly distribution?: Distribution;
}): JsonEnvelope => {
	const { set, result, collected } = input;
	const sole = result.runs.length === 1 ? result.runs[0] : undefined;
	const soleResult = sole === undefined ? undefined : Option.getOrUndefined(sole.result);
	return json({
		okfitVersion: input.okfitVersion,
		producer: input.producer,
		okfVersion: soleResult === undefined ? null : Option.getOrNull(OkfVersion.declared(soleResult.bundle)),
		root: sole === undefined ? set.projectRoot : sole.entry.root,
		profile:
			soleResult === undefined || sole === undefined
				? null
				: Option.match(sole.entry.profile, { onNone: () => null, onSome: (p) => p.name }),
		exitCode: input.exitCode,
		concepts: collected.concepts,
		diagnostics: input.diagnostics,
		bundles: collected.bundles,
		configSources: set.sources,
		// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
		...(input.target === undefined ? {} : { target: input.target }),
		...(input.fixes === undefined ? {} : { fixes: input.fixes }),
		...(input.lintFixes === undefined ? {} : { lintFixes: input.lintFixes }),
		...(input.outside === undefined ? {} : { outside: input.outside }),
		...(input.distribution === undefined ? {} : { distribution: input.distribution }),
	});
};

/**
 * The findings of the set itself (a checkout whose bundles could not be resolved, a tracked local config), which belong
 * to no bundle. Naming one bundle asks about that bundle only, so a `named` run has none.
 *
 * @public
 */
export const setLevelFindings = (set: BundleSet, named: boolean): ReadonlyArray<RenderedDiagnostic> =>
	named ? [] : collect([], set.issues, []);
