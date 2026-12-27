import { YamlFrontmatter } from "@effected/markdown/yaml";
import type { Access } from "@okfit/core";
import { Bundle, readConfinedString } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Option, Path, Result } from "effect";
import { escapesRoot } from "../confinement.js";
import type { CheckoutReport } from "../mounts/run.js";
import { absenceOf } from "./absence.js";
import { readOnlyNames } from "./access.js";
import type { BundleSet, BundleState } from "./set.js";

/**
 * One declared bundle as `context` lists it.
 *
 * @public
 */
export interface ContextBundle {
	readonly name: string;
	/** The bundle root relative to the project root, with forward slashes (`../private-okf/planning` for one outside it). */
	readonly path: string;
	readonly access: Access;
	/** What made it read-only, as `readOnlyNames` lists it. Absent for a read-write bundle. */
	readonly readOnlyBy?: ReadonlyArray<string>;
	readonly state: BundleState;
	/** Why it is `not-mounted`, as one clause; absent in every other state. */
	readonly reason?: string;
	readonly declaredIn: "project" | "local";
	/** The bundle is private: a public file must not name its concepts. Absent when it is not. */
	readonly private?: true;
	/** The root `index.md` `description`, for a present bundle that has one. */
	readonly description?: string;
	/** The `purpose` of the checkout the bundle sits in, when it declares one. */
	readonly purpose?: string;
}

/**
 * How a writable checkout takes contributions, as `context` reports it at session start: its `[contribute]` flow,
 * whether its commits are signed, and whether GitHub's live branch rules were read (`checked`) or not (`not-checked`:
 * no token, offline, no permission, not on GitHub, or the read timed out). A mismatch is a way the policy and the live
 * rules disagree, as one sentence.
 *
 * @public
 */
export interface ContextSubmit {
	readonly flow: "pull-request" | "push";
	readonly sign: boolean;
	readonly rules: "checked" | "not-checked";
	readonly mismatches: ReadonlyArray<string>;
}

/**
 * One declared checkout as `context` lists it: what the resolver already knows, with no git run. Optional fields are
 * absent when the config did not set them.
 *
 * @public
 */
export interface ContextCheckout {
	readonly name: string;
	/** The repository, normalised. */
	readonly repo: string;
	/** Relative to the project root with forward slashes when inside it, else the absolute path. */
	readonly path: string;
	readonly kind: "submodule" | "clone" | "path";
	/** Whether okfit manages the checkout's git state (`kind` is `submodule` or `clone`). */
	readonly managed: boolean;
	readonly access: Access;
	readonly state: "present" | "not-mounted" | "invalid";
	readonly declaredIn: "project" | "local";
	/** The checkout is private, and every bundle in it. Absent when it is not. */
	readonly private?: true;
	readonly purpose?: string;
	readonly layout?: string;
	readonly startHere?: string;
	/** The consumer's `bundles = [...]` as written, when it listed them. */
	readonly bundles?: ReadonlyArray<string>;
	/** Why a present checkout gives no bundle, as one clause. Absent when it gives one, or its bundles could not be resolved. */
	readonly noBundles?: string;
	/**
	 * Why `okfit bundles mount` would not act on this checkout although it is declared (what the list says): a git
	 * directory left over from an earlier submodule (`leftover-module`, the state stays `not-mounted`), a declaration
	 * that cannot be managed as written (`config`, the state is `invalid`), or a repository already at the path that the
	 * project does not have initialised as a submodule (`not-initialized`, the state stays `present`). Absent otherwise; a front end then offers no
	 * mount command.
	 */
	readonly blocked?: "leftover-module" | "config" | "not-initialized";
	/** How a contribution reaches it; present only for a managed, present, read-write checkout whose repository declares `[contribute]`. */
	readonly submit?: ContextSubmit;
}

/** @public */
export interface ContextSetOptions {
	readonly set: BundleSet;
}

/** @public */
export interface ContextSetResult {
	/** Every declared bundle in declaration order: `not-mounted` and `invalid` ones included. */
	readonly bundles: ReadonlyArray<ContextBundle>;
	/** Every declared checkout in declaration order; empty when the config declares none. */
	readonly checkouts: ReadonlyArray<ContextCheckout>;
}

/**
 * The `description` of a bundle's root `index.md`, or `undefined` when it has none, cannot be read confined, or its
 * frontmatter does not parse: orientation never fails on a bad index.
 */
const indexDescription = (root: string): Effect.Effect<string | undefined, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		if (yield* escapesRoot(root, "index.md")) return undefined;
		const text = yield* readConfinedString(root, path.join(root, "index.md")).pipe(
			Effect.catch(() => Effect.succeed(undefined)),
		);
		if (text === undefined) return undefined;
		const parsed = Bundle.parseDocument(text);
		if (!Result.isSuccess(parsed)) return undefined;
		const node = Option.getOrUndefined(parsed.success.frontmatter);
		if (node === undefined) return undefined;
		const read = yield* Effect.result(YamlFrontmatter.decode(node));
		if (!Result.isSuccess(read) || read.success === null || typeof read.success !== "object") return undefined;
		const description = (read.success as Record<string, unknown>).description;
		return typeof description === "string" && description !== "" ? description : undefined;
	});

/**
 * Lists every bundle the config declares, for orientation: its name, where it is, its access, state and where it was
 * declared, the description of its root `index.md` when it is present and has one, and the purpose of the checkout it
 * sits in. A bundle that is `not-mounted` or `invalid` is listed with no description and nothing else is read about it.
 * Like `runContext` this loads no bundle: it reads one file per present bundle, confined to its root.
 *
 * @public
 */
export const runContextSet = (
	options: ContextSetOptions,
): Effect.Effect<ContextSetResult, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const bundles: Array<ContextBundle> = [];
		for (const entry of options.set.bundles) {
			const relative = path.relative(options.set.projectRoot, entry.root);
			const description = entry.state === "present" ? yield* indexDescription(entry.root) : undefined;
			const reason = absenceOf(entry);
			bundles.push({
				name: entry.name,
				path: relative === "" ? "." : relative.split(path.sep).join("/"),
				access: entry.access,
				...(entry.access === "read" ? { readOnlyBy: readOnlyNames(entry) } : {}),
				state: entry.state,
				...(reason === undefined ? {} : { reason }),
				declaredIn: entry.declaredIn,
				...(entry.private === undefined ? {} : { private: true as const }),
				...(description === undefined ? {} : { description }),
				...(Option.isSome(entry.purpose) ? { purpose: entry.purpose.value } : {}),
			});
		}
		const checkouts: Array<ContextCheckout> = options.set.checkouts.map((entry) => {
			const rel = path.relative(options.set.projectRoot, entry.path);
			const inside = !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
			return {
				name: entry.name,
				repo: entry.repo,
				path: inside ? (rel === "" ? "." : rel.split(path.sep).join("/")) : entry.path,
				kind: entry.kind,
				managed: entry.managed,
				access: entry.access,
				state: entry.state,
				declaredIn: entry.declaredIn,
				...(entry.private === undefined ? {} : { private: true as const }),
				...(Option.isSome(entry.purpose) ? { purpose: entry.purpose.value } : {}),
				...(Option.isSome(entry.layout) ? { layout: entry.layout.value } : {}),
				...(Option.isSome(entry.startHere) ? { startHere: entry.startHere.value } : {}),
				...(Option.isSome(entry.bundles) ? { bundles: entry.bundles.value } : {}),
				...(entry.noBundles === undefined ? {} : { noBundles: entry.noBundles }),
			};
		});
		return { bundles, checkouts };
	});

/**
 * Lays what the list says about each checkout (the reports of `adviseCheckouts`) over the resolver's own view, so
 * `context` and `bundles` never disagree. A checkout the list reports `invalid` is `invalid`, and `blocked` is `config`
 * when its declaration cannot be managed here. A missing one whose module directory is left over is `blocked` as
 * `leftover-module`. A checkout no report names is returned as it was.
 *
 * @public
 */
export const applyCheckoutReports = (
	checkouts: ReadonlyArray<ContextCheckout>,
	reports: ReadonlyArray<CheckoutReport>,
): ReadonlyArray<ContextCheckout> =>
	checkouts.map((checkout) => {
		const row = reports.find((candidate) => candidate.name === checkout.name);
		if (row === undefined) return checkout;
		if (row.state === "invalid") {
			return {
				...checkout,
				state: "invalid",
				...(Option.exists(row.reason, (reason) => reason === "config") ? { blocked: "config" as const } : {}),
			};
		}
		if (Option.exists(row.reason, (reason) => reason === "not-initialized")) {
			return { ...checkout, blocked: "not-initialized" as const };
		}
		return Option.isSome(row.leftoverModule) ? { ...checkout, blocked: "leftover-module" as const } : checkout;
	});
