import { ConfigMerge } from "@effected/config-file";
import type { ShapeDeclaration } from "../Shape.js";

/**
 * The layers of the config merge `shape` by one rule: `false` switches a type's shape off, and a table that follows
 * `false` starts from nothing. That rule has to hold under any grouping of the layers, because the resolver merges the
 * project file and the local file before it applies the profile. A plain deep merge cannot hold it: `merge(false,
 * table)` is the table, and the profile merged under it later would come back.
 *
 * So `merge(false, table)` gives the table marked as a reset. A marked table replaces whatever is merged under it and
 * stays marked through later tables, which is what makes `shape` associative across layers. The mark is a
 * non-enumerable symbol on the table: it is in no key, no JSON, no encoded file and no schema, and it is read only
 * here. Everything that copies a table into a plain object (a decode, a spread) drops it, which is right: a mark only
 * matters between two merges.
 */
const RESET = Symbol.for("@okfit/core/shape-reset");

const isReset = (value: unknown): boolean => typeof value === "object" && value !== null && Object.hasOwn(value, RESET);

const reset = <A extends object>(table: A): A => {
	const copy = { ...table };
	Object.defineProperty(copy, RESET, { value: true });
	return copy;
};

/** One type's shape across two layers: `base` then `override`. Associative, with `undefined` as its identity. */
export const mergeShape = (
	base: ShapeDeclaration | undefined,
	override: ShapeDeclaration | undefined,
): ShapeDeclaration | undefined => {
	if (override === undefined) return base;
	if (override === false || isReset(override)) return override;
	if (base === undefined) return override;
	if (base === false) return reset(override);
	const merged = ConfigMerge.deep(
		base as Record<string, unknown>,
		override as Record<string, unknown>,
	) as ShapeDeclaration;
	return isReset(base) ? reset(merged as object) : merged;
};

interface TypesOf {
	readonly types?: Readonly<Record<string, { readonly shape?: ShapeDeclaration | undefined }>> | undefined;
}

/**
 * `merged`, the deep merge of `base` and `override`, with each type's `shape` merged by {@link mergeShape} instead.
 * Nothing is mutated: a type whose shape is involved is copied.
 */
export const withMergedShapes = <A extends TypesOf>(base: A, override: A, merged: A): A => {
	const names = new Set([...Object.keys(base.types ?? {}), ...Object.keys(override.types ?? {})]);
	let types = merged.types;
	for (const name of names) {
		const lower = base.types?.[name]?.shape;
		const upper = override.types?.[name]?.shape;
		if (lower === undefined && upper === undefined) continue;
		const shape = mergeShape(lower, upper);
		types = { ...types, [name]: { ...types?.[name], ...(shape === undefined ? {} : { shape }) } };
	}
	return types === merged.types ? merged : { ...merged, types };
};
