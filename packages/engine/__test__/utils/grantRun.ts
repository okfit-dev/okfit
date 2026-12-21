import { join } from "node:path";
import type { Git } from "@effected/git";
import { Effect, Layer, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import type { ProcessOwnerValue } from "../../src/config/owner.js";
import { HostRestriction, ProcessOwner } from "../../src/config/owner.js";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { resolveProjectConfig, resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import type { GrantOverrideValue, ProfileGrantsValue } from "../../src/grants/reference.js";
import { GrantOverride, ProfileGrants } from "../../src/grants/reference.js";
import { testEnv } from "./configEnv.js";
import { ownedByAnother } from "./owner.js";
import { TestPlatform } from "./platform.js";
import { gitAnswering } from "./set.js";

/** What a grants test puts in place of the seams the shared test platforms fill with `grantAll`. */
export interface Seams {
	/** The grants (default: nothing granted, as in production). */
	readonly grants?: ProfileGrantsValue;
	readonly override?: GrantOverrideValue;
	readonly owner?: ProcessOwnerValue;
	/** A host that holds all profile code. */
	readonly host?: string;
	/** Paths the file system reports as owned by another user. */
	readonly foreign?: (path: string) => boolean;
}

/**
 * Puts `seams` closest to `effect`, where they win over the layers the shared test platforms provide, and runs it over the live
 * platform and a `Git` that answers nothing.
 */
export const underSeams = <A, E, R>(
	effect: Effect.Effect<A, E, R>,
	seams: Seams,
	git: Layer.Layer<Git> = gitAnswering(undefined),
) =>
	(seams.grants === undefined ? effect : Effect.provideService(effect, ProfileGrants, seams.grants)).pipe(
		(program) =>
			seams.override === undefined ? program : Effect.provideService(program, GrantOverride, seams.override),
		(program) => (seams.owner === undefined ? program : Effect.provideService(program, ProcessOwner, seams.owner)),
		(program) =>
			seams.host === undefined
				? program
				: Effect.provideService(program, HostRestriction, { reason: () => seams.host }),
		ownedByAnother(seams.foreign ?? (() => false)),
		Effect.provide(Layer.merge(testEnv, git)),
		Effect.provide(TestPlatform),
	) as Effect.Effect<A, E>;

/**
 * The config of the project at `dir` (its `okfit.toml` named explicitly, as `--config` does) and the bundle set it describes,
 * with no grants unless `seams` give some.
 */
export const resolveUnder = (dir: string, seams: Seams = {}) => {
	const explicit = Option.some(join(dir, "okfit.toml"));
	return underSeams(
		Effect.gen(function* () {
			const resolved = yield* resolveProjectConfig({
				pathArg: Option.some(dir),
				explicitConfigPath: explicit,
				cwd: dir,
			}).pipe(Effect.provide(buildConfigLayer({ explicitConfigPath: explicit, discoveryCwd: dir })));
			return { resolved, set: yield* resolveBundleSet(resolved) };
		}),
		seams,
	);
};

/**
 * The config discovery would hand back for `file`, resolved from `cwd` (which need not be the config's directory): for the
 * cases about where a config sits.
 */
export const resolveFound = (cwd: string, found: ProjectConfigFile, seams: Seams = {}) =>
	underSeams(
		Effect.gen(function* () {
			const resolved = yield* resolveProjectConfigFrom(
				{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd },
				Option.some(found),
				Option.none(),
			);
			return { resolved, set: yield* resolveBundleSet(resolved) };
		}),
		seams,
	);
