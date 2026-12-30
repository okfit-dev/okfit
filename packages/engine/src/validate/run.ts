import type { Diagnostic, LoadedBundle, OkfitConfig, ValidationReport } from "@okfit/core";
import type { DateTime } from "effect";
import { Context, Effect, Option, Path } from "effect";
import type { EngineServices } from "../engine/Engine.js";
import { makeGivenEngine } from "../engine/Engine.js";
import { singleBundleFolder } from "../engine/given.js";
import type { MigrationFinding } from "../migrate/findings.js";
import type { Composition, LoadedProfile } from "../plugins/compose.js";
import type { ConceptSignal } from "../provenance/Trust.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import type { ReferenceContext } from "./references.js";

/**
 * K-47's ambient clock. `bin.ts` resolves `OKFIT_NOW` (or the wall clock)
 * exactly once and provides it with `Effect.provideService(Now, value)`
 * around the whole command tree; `commands/validate.ts` and
 * `commands/init.ts` each read it with `const now = yield* Now;` before
 * building {@link RunOptions} or a scaffold's `today`. Public, because the
 * CLI's published signatures name it. `Context.Tag` does not exist on
 * the Effect v4 line; the v4 shape is
 * `Context.Service<Self, Shape>()(id)`, the same form core and profiles use
 * for their own services (`PROFILES/GitHistory.ts:140`) — source wins over
 * the contract's literal snippet here (K-62).
 *
 * @public
 */
export class Now extends Context.Service<Now, DateTime.Utc>()("@okfit/engine/Now") {}

/** @public */
export interface RunOptions {
	/** Absolute bundle root; `Bundle.load` never reads cwd (D-8). */
	readonly root: string;
	/**
	 * Absolute project root. A repository `resource` is checked only inside it; a path leaving it, by `..` or
	 * a symlink, is never read, stat'ed or passed to git. Callers pass the resolved project root, never the bundle root.
	 */
	readonly projectRoot: string;
	/** Already merged `DEFAULTS < profile < file` by the caller (D-28). */
	readonly config: OkfitConfig;
	/** The resolved profile, when the resolver found one. */
	readonly profile: Option.Option<LoadedProfile>;
	/** What the profile and the plugins give together (`shippedComposition` for a config that declares none). Omit for the profile alone. */
	readonly composition?: Composition;
	/** `OKFIT_NOW` or `DateTime.now`, from `bin.ts` (K-47); enables the `stale` rule (D-34). */
	readonly now: DateTime.Utc;
	/** The config file the run read, named in messages about it (`config-okf-version-stale`); omit when none was found (`undefined` is the same as absent). */
	readonly configPath?: string | undefined;
	/**
	 * How much of the validation is owed. `full` (the default) runs every check; `edit` is the edit-time run
	 * (`--skip-provenance`, the PostToolUse hook): no check that needs git runs and no git command is made, so the
	 * git-derived tier of `generated-at-drift` and the untracked-resource lint are left out, while the recorded
	 * body-digest comparison (a hash over text already in memory) still reports.
	 */
	readonly tier?: RevalidateTier;
	/**
	 * The ids of the checks to leave out for this run (`untracked`, ...), whatever the tier: a disabled check is not run
	 * and reports nothing.
	 *
	 * @internal
	 */
	readonly disabledChecks?: ReadonlySet<string>;
	/**
	 * An OKF version to read the bundle against (`validate --target`): when set, `RunResult.migration` lists what
	 * reads differently under it. It adds findings and changes none of the conformance, lint or profile output.
	 */
	readonly target?: string;
	/**
	 * What this bundle's named references (`<name>:<path>`) resolve against. Absent means nothing is resolved: a value of
	 * that shape is left alone, except a Publication's render source under a name `config` does not declare, which is
	 * `reference-undeclared`.
	 */
	readonly references?: ReferenceContext;
	/**
	 * The name this bundle goes by, recorded on the `Validate.run` span (`okfit.bundle.name`). `runSet` passes the entry's
	 * name; absent, the span carries the config's `[bundle].name`, or no name when it declares none.
	 */
	readonly bundleName?: string;
}

/** @public */
export interface RunResult {
	readonly bundle: LoadedBundle;
	readonly report: ValidationReport;
	/**
	 * The findings of the checks a profile owns: those whose code is `<namespace>/<name>` (report source `profile`). They are
	 * not in `report.lint`. `[]` when `profile` is `None`.
	 */
	readonly profileDiagnostics: ReadonlyArray<Diagnostic>;
	/** The trust signal of every concept, keyed by concept id; computed once per run by `Trust.signals`. */
	readonly signals: ReadonlyMap<string, ConceptSignal>;
	/** What reads differently under `RunOptions.target`; `[]` without a target. Never counted in an exit code (R50). */
	readonly migration: ReadonlyArray<MigrationFinding>;
	/**
	 * Sorted ids of the concepts that still use okfit's old frontmatter key names (`okfit sync` renames them).
	 * Always the whole bundle, even when a caller narrows the report to some targets, because sync renames across
	 * the whole bundle. Advisory: not a finding and not part of any JSON contract.
	 */
	readonly legacyKeys: ReadonlyArray<string>;
}

/**
 * Validates one bundle: one batch on a fresh engine, at `options.tier` (default `full`).
 *
 * @remarks
 * The engine reads the bundle itself, runs its checks and the part of the validation that is not a check yet, and the
 * result is what its last step published. A bundle that fails to load, or a refusal in the repository, fails the run.
 * What the caller's own `Git` trust (`repositoryTrustFor`) is around this call is what the engine's reads run under.
 *
 * @public
 */
export const run = (options: RunOptions): Effect.Effect<RunResult, RevalidateError, EngineServices> =>
	Effect.scoped(
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const engine = yield* makeGivenEngine(
				options.disabledChecks === undefined ? {} : { disabledChecks: options.disabledChecks },
			);
			const root = path.resolve(options.root);
			const folder = singleBundleFolder({
				root,
				// A project root of nothing stays nothing: resolved, it would be the working directory, and every cited file would
				// be judged against wherever the process happens to run.
				projectRoot: options.projectRoot === "" ? "" : path.resolve(options.projectRoot),
				config: options.config,
				profile: options.profile,
				composition: options.composition,
				configPath: options.configPath,
				name: options.bundleName,
				references: options.references,
			});
			const outcome = yield* engine.dispatch({
				changes: [{ _tag: "FolderAdded", folder }],
				now: options.now,
				tier: options.tier ?? "full",
				validate: [root],
				...(options.target === undefined ? {} : { target: options.target }),
			});
			const validated = outcome.bundles.get(root);
			if (validated?._tag === "Failed") return yield* Effect.fail(validated.error);
			const result = Option.getOrUndefined(yield* engine.result(root));
			// A bundle in no declared checkout is never refused, and a step that did not fail published its result.
			if (result === undefined) return yield* Effect.die(new Error("the engine gave no run for the bundle"));
			return result;
		}),
	);
