import { readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Deadline } from "./deadline.js";
import { noDeadline } from "./deadline.js";
import type { ReadOnlyRoot } from "./roots.js";
import { isInside } from "./roots.js";

/** The real path of `path`, or `undefined` when it does not exist. */
export type RealPath = (path: string) => string | undefined;

export const nodeRealPath: RealPath = (path) => {
	try {
		return realpathSync.native(path);
	} catch {
		return undefined;
	}
};

/** The target of the symbolic link at `path`, or `undefined` when `path` is not a link or does not exist. */
export type ReadLink = (path: string) => string | undefined;

export const nodeReadLink: ReadLink = (path) => {
	try {
		return readlinkSync(path);
	} catch {
		return undefined;
	}
};

/** How many dangling links one target may pass through before it is given up on (a loop never resolves). */
const MAX_LINK_HOPS = 16;

/**
 * The real path of the deepest existing ancestor of `absolute`, with the unresolved remainder appended. A
 * component that does not exist but is a dangling symbolic link is replaced by its target, so a write through it
 * is judged where it would land. Gives up and returns `absolute` after `hops` links.
 */
const realWithRemainder = (
	absolute: string,
	real: RealPath,
	readLink: ReadLink,
	hops: number,
	check: Deadline,
): string => {
	let current = absolute;
	// The unresolved pieces, deepest last once reversed: joined once, so the walk is linear in the path's length.
	const pieces: Array<string> = [];
	const withRest = (base: string): string => (pieces.length === 0 ? base : join(base, ...pieces.reverse()));
	for (;;) {
		check();
		const resolved = real(current);
		if (resolved !== undefined) return withRest(resolved);
		const link = readLink(current);
		if (link !== undefined) {
			if (hops <= 0) return absolute;
			return withRest(realWithRemainder(resolve(dirname(current), link), real, readLink, hops - 1, check));
		}
		const parent = dirname(current);
		if (parent === current) return absolute;
		pieces.push(relative(parent, current));
		current = parent;
	}
};

/** A resolved path longer than this many bytes is not checked: the guard denies it. */
export const MAX_PATH_BYTES = 4096;

/** Whether a target, resolved against its directory, is too long to check. */
export const tooLong = (target: string, cwd: string): boolean =>
	Buffer.byteLength(isAbsolute(target) ? target : join(cwd, target)) > MAX_PATH_BYTES;

/** Where a target is: its absolute path as written, and the real path of its deepest existing ancestor plus the rest. */
export const placesOf = (
	target: string,
	cwd: string,
	real: RealPath,
	readLink: ReadLink = nodeReadLink,
	check: Deadline = noDeadline,
): ReadonlyArray<string> => {
	const written = resolve(isAbsolute(target) ? target : join(cwd, target));
	return [written, realWithRemainder(written, real, readLink, MAX_LINK_HOPS, check)];
};

/**
 * The root a target falls under, or `undefined`. A target matches when its absolute path as written, or its real
 * path (the real path of its deepest existing ancestor plus the remainder), is the root's path or real path, or
 * lies beneath one of them. A root that does not exist matches nothing. `check` runs on every step of the walk.
 */
export const rootOf = (
	target: string,
	cwd: string,
	roots: ReadonlyArray<ReadOnlyRoot>,
	real: RealPath,
	readLink: ReadLink = nodeReadLink,
	check: Deadline = noDeadline,
): ReadOnlyRoot | undefined => {
	const candidates = placesOf(target, cwd, real, readLink, check);
	for (const root of roots) {
		const realRoot = real(root.path);
		if (realRoot === undefined) continue;
		const bases = [resolve(root.path), realRoot];
		if (candidates.some((candidate) => bases.some((base) => isInside(candidate, base)))) return root;
	}
	return undefined;
};

/**
 * What a glob word could match: the literal directory before its first glob segment, and either one pattern per
 * segment from there (each matching one path component) or `"open"` when the rest cannot be read segment by
 * segment (a brace that holds a `/`, a sequence, a glob in the fallback scan), which matches anything below.
 */
export type GlobMatch = ReadonlyArray<RegExp> | "open";

/**
 * The root a glob target could reach, or `undefined`: its literal directory lies inside the root, or the root lies
 * below that directory and the patterns match the root's path components as far as they go (so the glob names the
 * root, an ancestor of it, or something beneath it). Real paths are compared as in `rootOf`.
 */
export const globRootOf = (
	dir: string,
	cwd: string,
	glob: GlobMatch,
	roots: ReadonlyArray<ReadOnlyRoot>,
	real: RealPath,
	readLink: ReadLink = nodeReadLink,
	check: Deadline = noDeadline,
): ReadOnlyRoot | undefined => {
	const candidates = placesOf(dir, cwd, real, readLink, check);
	for (const root of roots) {
		const realRoot = real(root.path);
		if (realRoot === undefined) continue;
		for (const base of [resolve(root.path), realRoot]) {
			for (const candidate of candidates) {
				check();
				if (isInside(candidate, base)) return root;
				if (!isInside(base, candidate)) continue;
				if (glob === "open") return root;
				const parts = relative(candidate, base).split(sep);
				if (glob.slice(0, parts.length).every((pattern, i) => pattern.test(parts[i] ?? ""))) return root;
			}
		}
	}
	return undefined;
};
