import { relative, sep } from "node:path";
import { Diagnostic } from "@okfit/core";
import { DateTime, Effect, FileSystem, Option, Path } from "effect";
import { provideConfig } from "../config/layer.js";
import { knowledgeConfigFile } from "../config/projectBundle.js";
import { readConfigFile } from "../config/readConfigFile.js";
import { resolveProjectConfig } from "../config/resolve.js";
import type { BundleEntry } from "../config/set.js";
import { resolveBundleSet } from "../config/set.js";
import { asDeclaredCheckout } from "../provenance/RepositoryGit.js";
import { CHECKOUT_UNSETTLED } from "../settle/unsettled.js";
import { runSync } from "../sync/run.js";
import { diagnosticsOf, runSet } from "../validate/runSet.js";

/**
 * A finding that stops a submit: a core diagnostic or a profile's own, at severity `error`.
 *
 * @public
 */
export type TreeFinding = Diagnostic;

/**
 * What a worktree holds after its generated files are regenerated and every bundle is validated.
 *
 * @remarks
 * Every `bundle` is the bundle's root directory relative to the tree, POSIX (`alpha`, `teams/beta`), the same form
 * `CheckoutEdits.bundles` uses.
 *
 * @public
 */
export interface TreeVerdict {
	/** Touched bundles holding at least one error: a submit must not commit them. */
	readonly blocking: ReadonlyArray<{ readonly bundle: string; readonly diagnostics: ReadonlyArray<TreeFinding> }>;
	/** Untouched bundles holding errors that were there already: the count only, never blocking. */
	readonly notes: ReadonlyArray<{ readonly bundle: string; readonly count: number }>;
	/** Tree-relative POSIX paths of the generated `index.md` and `log.md` files the regeneration wrote, sorted. */
	readonly synced: ReadonlyArray<string>;
}

const posix = (path: string): string => (sep === "/" ? path : path.split(sep).join("/"));

const isError = (d: { readonly severity: string }): boolean => d.severity === "error";

/**
 * Regenerates (`index` and `log` sync) the touched bundles of a worktree, then validates every present bundle.
 *
 * @remarks
 * The worktree is resolved as a standalone knowledge repository: its config (`knowledgeConfigFile`, which names its bundles
 * through `[bundle_set] discover`), with no user or system config and no local overlay. `touched` holds bundle root
 * directories relative to `tree`. A touched bundle's errors (conformance, lint, profile, and its own config's) are
 * `blocking`; an untouched bundle's errors are counted in `notes`, because a submit does not own them. A touched
 * directory that is no present bundle of the edited tree (its config stopped discovering it, or broke) is
 * `blocking` too, with one `bundle-config-invalid` diagnostic, and so are the set's own error findings, under
 * bundle `""`.
 *
 * Fails with `ConfigPathNotFoundError` when the tree has no such config, `ConfigMalformedError` when it does not
 * parse, `BundleSetConfigError` when the set cannot exist, `BundleLoadError`, `GeneratedAtError`,
 * `SyncPlanStaleError` or `BundleReadOnlyError` from the regeneration, and the git and filesystem failures of the
 * validation (`GitHistoryError`, `GitCommandError`, `UnknownRefError`, `ConceptOutsideRepositoryError`,
 * `RepositoryConfigRefusedError`, `PlatformError`).
 *
 * The worktree is another repository's content. This runs no git read of its own; the whole call is sealed with
 * `asDeclaredCheckout` (`provenance/RepositoryGit.ts`), so the reads it reaches (`runSync`'s, the profile derivation's) run under
 * the kit's strict allow-list whatever their entries grant: a tree whose config holds a key outside it fails with
 * `RepositoryConfigRefusedError`, the keys named. The armed test pins that no program the worktree's config names runs
 * here.
 *
 * @public
 */
export const verifyTree = Effect.fn("Submit.verifyTree")(function* (tree: string, touched: ReadonlyArray<string>) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const realTree = yield* fs.realPath(tree);
	const explicit = Option.some(
		yield* knowledgeConfigFile({
			checkout: "",
			dir: tree,
			real: realTree,
			anchors: [{ path: tree, real: realTree }],
			checkouts: [],
			read: readConfigFile,
		}),
	);
	const resolved = yield* resolveProjectConfig({
		pathArg: Option.some(tree),
		explicitConfigPath: explicit,
		cwd: tree,
		noLocal: true,
	}).pipe(provideConfig({ explicitConfigPath: explicit, discoveryCwd: tree }));
	const set = yield* resolveBundleSet(resolved);

	const dirOf = (entry: BundleEntry): string =>
		posix(entry.realRoot === undefined ? relative(tree, entry.root) : relative(realTree, entry.realRoot));
	const present = set.bundles.filter((entry) => entry.state === "present");
	const wanted = new Set(touched);
	const touchedEntries = present.filter((entry) => wanted.has(dirOf(entry)));

	const synced: Array<string> = [];
	for (const entry of touchedEntries) {
		const result = yield* runSync({
			bundleRoot: entry.root,
			config: entry.config,
			modes: new Set(["index", "log"]),
			dryRun: false,
			entry,
		});
		for (const file of [...result.index.written, ...result.log.written]) {
			synced.push(posix(path.join(dirOf(entry), file)));
		}
	}

	const now = yield* DateTime.now;
	// What a checkout has left over is about this machine, not the edited tree: it never blocks a submit.
	const disabledChecks = new Set([CHECKOUT_UNSETTLED]);
	const out = yield* runSet({ set, bundles: present, now, tier: "edit", disabledChecks });

	const blocking: Array<{ bundle: string; diagnostics: ReadonlyArray<TreeFinding> }> = [];
	// A touched directory the edited tree no longer describes as a bundle was never validated: it blocks, so a
	// config that stops discovering it (or breaks) cannot let its edits through.
	const resolvedDirs = new Set(touchedEntries.map(dirOf));
	for (const dir of [...new Set(touched)].sort()) {
		if (resolvedDirs.has(dir)) continue;
		const own = set.bundles.filter((entry) => entry.state !== "present" && dirOf(entry) === dir);
		blocking.push({
			bundle: dir,
			diagnostics: [
				Diagnostic.make({
					file: dir,
					code: "bundle-config-invalid",
					severity: "error",
					message: "not a bundle of the knowledge repository's set after the edit",
				}),
				...own.flatMap((entry) => entry.issues.filter(isError)),
			],
		});
	}
	const setErrors = out.issues.filter(isError);
	if (setErrors.length > 0) blocking.push({ bundle: "", diagnostics: setErrors });
	const notes: Array<{ bundle: string; count: number }> = [];
	for (const run of out.runs) {
		const bundle = dirOf(run.entry);
		const findings: ReadonlyArray<TreeFinding> = Option.match(run.result, {
			onNone: () => diagnosticsOf(run),
			onSome: (result) => [...result.report.conformance, ...result.report.lint, ...result.profileDiagnostics],
		});
		const errors = findings.filter(isError);
		if (errors.length === 0) continue;
		if (touchedEntries.includes(run.entry)) blocking.push({ bundle, diagnostics: errors });
		else notes.push({ bundle, count: errors.length });
	}
	return { blocking, notes, synced: synced.sort() } satisfies TreeVerdict;
}, asDeclaredCheckout);
