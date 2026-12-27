import { dirname, join, resolve, sep } from "node:path";

/** The config at a bundle's root, and the name `read_only_by` gives it (a checkout's name holds no dot). */
const OWN_CONFIG = "okfit.toml";

/** What `read_only_by` says of the bundle a mounted code repository has at home (a checkout's name holds no space). */
const CODE_REPOSITORY = "code repository";

export interface ReadOnlyRoot {
	readonly path: string;
	readonly kind: "checkout" | "bundle";
	readonly name: string;
	readonly where: string;
	/** Set when the project around the session's own, not the session's, mounts this checkout. */
	readonly enclosing?: true;
	/** The bundle is a mounted code repository's own, which nothing writes from another project. */
	readonly repository?: true;
	/** The bundle's own config makes it read-only (`read`), or could not be read (`unread`); `also` is what else does. */
	readonly ceiling?: { readonly state: "read" | "unread"; readonly also: ReadonlyArray<string> };
}

export interface Envelope {
	readonly projectRoot: string;
	readonly cliVersion: string;
	readonly roots: ReadonlyArray<ReadOnlyRoot>;
	readonly configFiles: ReadonlyArray<string>;
	/** The `okfit.toml` at the root of each listed bundle, whether or not it is there; absent in a snapshot written before they were kept. */
	readonly bundleConfigs?: ReadonlyArray<string>;
	/**
	 * Where a bundle can appear that the answer does not list yet: the project root, and each checkout and bundle, there or
	 * not. Empty for a project with its own bundle and nothing else, whose answer no other config can change.
	 */
	readonly mounts?: ReadonlyArray<string>;
	/** The directory of each checkout, there or not. */
	readonly checkoutDirs?: ReadonlyArray<string>;
	/** Set when a config the stamps do not cover could change the answer, so the snapshot expires with time as well. */
	readonly expires?: true;
	/** How many checkouts are managed, present and read-write; absent in a snapshot written before this was counted. */
	readonly writableCheckouts?: number;
}

interface Source {
	readonly path: string;
	readonly tier: string;
}

interface Entry {
	readonly name: string;
	readonly path: string;
	readonly access: string;
	readonly declaredIn: string;
	readonly state: string;
	readonly readOnlyBy: ReadonlyArray<string>;
}

/** A plain object (not an array, not null). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const readSource = (value: unknown): Source | undefined =>
	isRecord(value) && typeof value.path === "string" && typeof value.tier === "string"
		? { path: value.path, tier: value.tier }
		: undefined;

const readEntry = (value: unknown): Entry | undefined =>
	isRecord(value) &&
	typeof value.name === "string" &&
	typeof value.path === "string" &&
	typeof value.access === "string"
		? {
				name: value.name,
				path: value.path,
				access: value.access,
				declaredIn: typeof value.declared_in === "string" ? value.declared_in : "project",
				state: typeof value.state === "string" ? value.state : "",
				readOnlyBy: asArray(value.read_only_by).filter((name) => typeof name === "string"),
			}
		: undefined;

const defined = <T>(value: T | undefined): value is T => value !== undefined;

/** The tiers `declared_in: "project"` merges, in the order the CLI reads them. */
const MERGED_TIERS: ReadonlyArray<string> = ["system", "user", "project"];

const tierList = (tiers: ReadonlyArray<string>): string =>
	tiers.length <= 1 ? (tiers[0] ?? "project") : `${tiers.slice(0, -1).join(", ")} or ${tiers[tiers.length - 1]}`;

/**
 * Where an entry was declared. `declared_in` says `local` or `project`, and `project` covers every merged tier
 * (system, user and project), so the merged sources decide the wording: one file is named by its tier and path,
 * several files of one tier by the tier alone, and files of several tiers by every candidate tier and path.
 */
const whereText = (declaredIn: string, sources: ReadonlyArray<Source>): string => {
	if (declaredIn === "local") {
		const local = sources.filter((source) => source.tier === "local");
		return local.length === 1 && local[0] !== undefined
			? `the local config file (${local[0].path})`
			: "the local config file";
	}
	const merged = sources.filter((source) => source.tier !== "local");
	const tiers = MERGED_TIERS.filter((tier) => merged.some((source) => source.tier === tier));
	const label = `the ${tierList(tiers)} config`;
	if (merged.length === 1 && merged[0] !== undefined) return `${label} (${merged[0].path})`;
	return tiers.length > 1 ? `${label} (${merged.map((source) => source.path).join(", ")})` : label;
};

interface Enclosing {
	/** Every checkout the project around this one mounts read-only; none when this one is configured on its own. */
	readonly roots: ReadonlyArray<ReadOnlyRoot>;
	readonly sources: ReadonlyArray<string>;
}

const readMounted = (value: unknown): ReadOnlyRoot | undefined =>
	isRecord(value) &&
	typeof value.name === "string" &&
	typeof value.path === "string" &&
	typeof value.config === "string"
		? { path: value.path, kind: "checkout", name: value.name, where: value.config, enclosing: true }
		: undefined;

/** The envelope's `enclosing_checkout`: what the project that mounts this project's repository mounts read-only. */
const readEnclosing = (value: unknown): Enclosing | undefined =>
	isRecord(value)
		? {
				roots: value.own_config === true ? [] : asArray(value.read_only).map(readMounted).filter(defined),
				sources: asArray(value.sources).filter((source) => typeof source === "string"),
			}
		: undefined;

/** Whether `path` is `root` or lies beneath it, by path segments. */
export const isInside = (path: string, root: string): boolean =>
	path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/** `undefined` when the value is not a context envelope (no string `project_root`). */
export const readEnvelope = (value: unknown): Envelope | undefined => {
	if (!isRecord(value) || typeof value.project_root !== "string") return undefined;
	const projectRoot = value.project_root;
	const sources = asArray(value.config_sources).map(readSource).filter(defined);

	const roots: Array<ReadOnlyRoot> = [];
	const readCheckoutPaths: Array<string> = [];
	for (const checkout of asArray(value.checkouts).map(readEntry).filter(defined)) {
		if (checkout.access !== "read") continue;
		const path = resolve(projectRoot, checkout.path);
		readCheckoutPaths.push(path);
		roots.push({ path, kind: "checkout", name: checkout.name, where: whereText(checkout.declaredIn, sources) });
	}
	const held: Array<ReadOnlyRoot> = [];
	const bundleConfigs: Array<string> = [];
	for (const bundle of asArray(value.bundles).map(readEntry).filter(defined)) {
		const path = resolve(projectRoot, bundle.path);
		// A bundle's own config can make it read-only, so a change to that file is a change to the answer.
		bundleConfigs.push(join(path, OWN_CONFIG));
		if (bundle.access !== "read") continue;
		const where = whereText(bundle.declaredIn, sources);
		if (bundle.readOnlyBy.includes(OWN_CONFIG)) {
			const also = bundle.readOnlyBy
				.filter((name) => name !== OWN_CONFIG && name !== CODE_REPOSITORY)
				.map((name) => (name.startsWith("[") ? name : `checkout "${name}"`));
			held.push({
				path,
				kind: "bundle",
				name: bundle.name,
				where,
				ceiling: { state: bundle.state === "invalid" ? "unread" : "read", also },
			});
			continue;
		}
		if (bundle.readOnlyBy.includes(CODE_REPOSITORY)) {
			held.push({ path, kind: "bundle", name: bundle.name, where, repository: true });
			continue;
		}
		if (readCheckoutPaths.some((root) => isInside(path, root))) continue;
		roots.push({ path, kind: "bundle", name: bundle.name, where });
	}
	// First, so that a refusal names the reason the project cannot lift, though a read-only checkout holds the bundle too.
	roots.unshift(...held);

	// A checkout with no config of its own is only a part of the project that mounts it, so that project's `access` holds. One
	// with a config is a project people open to work on, and is not held.
	const ownConfig = sources.some((source) => source.tier === "project" || source.tier === "local");
	const enclosing = ownConfig ? undefined : readEnclosing(value.enclosing_checkout);
	roots.push(...(enclosing?.roots ?? []));

	const checkoutDirs = asArray(value.checkouts)
		.map(readEntry)
		.filter(defined)
		.map(({ path }) => resolve(projectRoot, path));
	const alone = checkoutDirs.length === 0 && bundleConfigs.length <= 1 && typeof value.bundle_root === "string";

	const writableCheckouts = asArray(value.checkouts).filter(
		(entry) => isRecord(entry) && entry.access === "read-write" && entry.managed === true && entry.state === "present",
	).length;

	return {
		projectRoot,
		writableCheckouts,
		cliVersion: typeof value.cli_version === "string" ? value.cli_version : "",
		roots,
		configFiles: [...sources.map((source) => source.path), ...(enclosing?.sources ?? [])],
		bundleConfigs,
		checkoutDirs,
		mounts: alone ? [] : [projectRoot, ...checkoutDirs, ...bundleConfigs.map((file) => dirname(file))],
		// Without a config of its own, one that appears in any directory above can change the answer.
		...(ownConfig ? {} : { expires: true }),
	};
};
