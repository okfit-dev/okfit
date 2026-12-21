import type { Access } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import type { BundleEntry } from "@okfit/engine";
import { Option } from "effect";

/**
 * A `BundleEntry` for the bundle at `root`, for a test that drives a write helper of this package (each of which
 * requires one). `over` replaces any field.
 */
export const entryOf = (root: string, access: Access = "read-write", over: Partial<BundleEntry> = {}): BundleEntry => ({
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
