import type { OkfitConfig } from "@okfit/core";
import { Option } from "effect";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { Composition, LoadedProfile } from "../plugins/compose.js";
import type { SecretsPolicy } from "../secrets/policy.js";
import type { ReferenceContext } from "../validate/references.js";
import type { FolderInput, GivenFolder } from "./events.js";
import { projectFolder } from "./projectFolder.js";

/**
 * A folder whose set is already resolved: the engine validates over `given` and reads no config for it.
 *
 * @internal
 */
export const givenFolder = (folder: string, given: GivenFolder): FolderInput => ({
	...projectFolder(folder),
	given,
});

/**
 * One bundle validated by itself, from the config and profile the caller holds in memory.
 *
 * @internal
 */
export interface GivenBundle {
	/** Absolute bundle root; it is also the folder's key. */
	readonly root: string;
	/** Absolute project root; `""` for a bundle that sits in no project. */
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	/** What its profile and plugins give together. Absent, the profile is all there is. */
	readonly composition?: Composition | undefined;
	readonly configPath?: string | undefined;
	/** The name the bundle's run is recorded under; absent, the one its config declares. */
	readonly name?: string | undefined;
	/** Which repository the bundle sits in (`BundleEntry.checkout`). Omit to read under the caller's own git trust. */
	readonly checkout?: Option.Option<string> | undefined;
	readonly secretsPolicy?: SecretsPolicy | undefined;
	/** What the bundle's references resolve against. Absent, nothing is resolved. */
	readonly references?: ReferenceContext | undefined;
}

/**
 * The folder that holds `bundle` alone: a set of one present entry with no config sources and no findings of its own, so
 * the engine's set step has nothing to ask git.
 *
 * @internal
 */
export const singleBundleFolder = (bundle: GivenBundle): FolderInput => {
	const entry: BundleEntry = {
		name: bundle.name ?? "",
		root: bundle.root,
		projectRoot: bundle.projectRoot,
		config: bundle.config,
		profile: bundle.profile,
		...(bundle.composition === undefined ? {} : { composition: bundle.composition }),
		profileName: "",
		profileProse: new Set<string>(),
		moduleSources: [],
		configPath: bundle.configPath,
		access: "read-write",
		state: "present",
		declaredIn: "project",
		checkout: bundle.checkout ?? Option.none(),
		...(bundle.secretsPolicy === undefined ? {} : { secretsPolicy: bundle.secretsPolicy }),
		purpose: Option.none(),
		references: new Map(),
		issues: [],
	};
	const set: BundleSet = {
		projectRoot: bundle.projectRoot,
		repo: Option.none(),
		bundles: [entry],
		own: Option.some(entry),
		checkouts: [],
		config: bundle.config,
		sources: [],
		issues: [],
	};
	return givenFolder(bundle.root, {
		set,
		...(bundle.references === undefined ? {} : { contexts: new Map([[bundle.root, bundle.references]]) }),
		...(bundle.checkout === undefined ? { trust: "caller" as const } : {}),
	});
};
