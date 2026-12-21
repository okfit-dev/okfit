import type { Access } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import { Option } from "effect";
import type { BundleEntry, BundleSet } from "../../src/config/set.js";

/**
 * A `BundleEntry` for the bundle at `root`, for a test that only needs what the engine's writers read of one: its
 * access and where it came from. `over` replaces any field.
 */
export const entryOf = (root: string, access: Access, over: Partial<BundleEntry> = {}): BundleEntry => ({
	name: "kb",
	root,
	projectRoot: root,
	config: OkfitConfig.DEFAULTS,
	profile: Option.none(),
	profileName: "default",
	profileProse: new Set<string>(),
	profileSources: [],
	held: undefined,
	grant: null,
	configPath: undefined,
	access,
	state: "present",
	declaredIn: "project",
	checkout: Option.none(),
	purpose: Option.none(),
	references: new Map(),
	issues: [],
	...over,
});

/** A `BundleSet` holding `bundles`, with `own` (a name among them) as the project's own bundle. Only what selection reads is real. */
export const setOf = (bundles: ReadonlyArray<BundleEntry>, own?: string): BundleSet => ({
	projectRoot: "/project",
	repo: Option.none(),
	bundles,
	own: Option.fromNullishOr(bundles.find((b) => b.name === own)),
	checkouts: [],
	config: OkfitConfig.DEFAULTS,
	sources: [],
	issues: [],
});
