import { resolve, sep } from "node:path";

export interface ReadOnlyRoot {
	readonly path: string;
	readonly kind: "checkout" | "bundle";
	readonly name: string;
	readonly where: string;
	/** Set when the project around the session's own, not the session's, mounts this checkout. */
	readonly enclosing?: true;
}

export interface Envelope {
	readonly projectRoot: string;
	readonly cliVersion: string;
	readonly roots: ReadonlyArray<ReadOnlyRoot>;
	readonly configFiles: ReadonlyArray<string>;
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
	for (const bundle of asArray(value.bundles).map(readEntry).filter(defined)) {
		if (bundle.access !== "read") continue;
		const path = resolve(projectRoot, bundle.path);
		if (readCheckoutPaths.some((root) => isInside(path, root))) continue;
		roots.push({ path, kind: "bundle", name: bundle.name, where: whereText(bundle.declaredIn, sources) });
	}

	// A checkout with no config of its own is only a part of the project that mounts it, so that project's `access` holds. One
	// with a config is a project people open to work on, and is not held.
	const ownConfig = sources.some((source) => source.tier === "project" || source.tier === "local");
	const enclosing = ownConfig ? undefined : readEnclosing(value.enclosing_checkout);
	roots.push(...(enclosing?.roots ?? []));

	const writableCheckouts = asArray(value.checkouts).filter(
		(entry) => isRecord(entry) && entry.access === "read-write" && entry.managed === true && entry.state === "present",
	).length;

	return {
		projectRoot,
		writableCheckouts,
		cliVersion: typeof value.cli_version === "string" ? value.cli_version : "",
		roots,
		configFiles: [...sources.map((source) => source.path), ...(enclosing?.sources ?? [])],
		// Without a config of its own, one that appears in any directory above can change the answer.
		...(ownConfig ? {} : { expires: true }),
	};
};
