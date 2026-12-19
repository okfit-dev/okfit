import type { OkfitConfig } from "@okfit/core";

/**
 * Where a registry definition comes from: the layers the config is merged from, lowest first. `defaults` is okfit's own,
 * `profile` the bundle's profile, `project` the committed config file and `local` the untracked overlay beside it.
 *
 * @internal
 */
export type RegistryOrigin = "defaults" | "profile" | "project" | "local";

/**
 * One layer of the merge and the config it contributes (`undefined` for a layer that is absent).
 *
 * @internal
 */
export interface OriginLayer {
	readonly origin: RegistryOrigin;
	readonly config: Pick<OkfitConfig, "types" | "tags" | "concepts"> | undefined;
}

/**
 * The layers that define each concept type and tag, and `[concepts]`, lowest first: the last entry is the layer whose
 * value is in force (the merge lets a later layer add to or replace an earlier one). `types` and `tags` are keyed by
 * name, with no inherited keys.
 *
 * @internal
 */
export interface RegistryOrigins {
	readonly types: Readonly<Record<string, ReadonlyArray<RegistryOrigin>>>;
	readonly tags: Readonly<Record<string, ReadonlyArray<RegistryOrigin>>>;
	readonly concepts: ReadonlyArray<RegistryOrigin>;
}

const definers = (
	layers: ReadonlyArray<OriginLayer>,
	table: "types" | "tags",
): Readonly<Record<string, ReadonlyArray<RegistryOrigin>>> => {
	const found: Record<string, Array<RegistryOrigin>> = Object.create(null);
	for (const { origin, config } of layers) {
		for (const name of Object.keys(config?.[table] ?? {})) {
			found[name] = [...(found[name] ?? []), origin];
		}
	}
	return found;
};

/**
 * Where each type, tag and the `[concepts]` table of the registry come from, from the layers the config was merged out
 * of. Pure: it reads no file and starts no engine, so `okfit context` can answer it over the layers it resolved.
 *
 * @internal
 */
export const originsOf = (layers: ReadonlyArray<OriginLayer>): RegistryOrigins => ({
	types: definers(layers, "types"),
	tags: definers(layers, "tags"),
	concepts: layers.filter(({ config }) => config?.concepts !== undefined).map(({ origin }) => origin),
});
