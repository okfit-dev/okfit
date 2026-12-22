import { MarkdownEdit } from "@effected/markdown";
import type { YamlParseError } from "@effected/yaml";
import type { BundleLoadError, LoadedBundle, LoadedConcept } from "@okfit/core";
import { Bundle, ConceptId, changedWhileRead } from "@okfit/core";
import { Derivation, PUBLICATION_TYPE, ProfileKeys, Publications } from "@okfit/profiles";
import type { FileSystem, PlatformError } from "effect";
import { Effect, Option, Path, Result, Runtime, Schema } from "effect";
import type { Digest } from "effect/crypto";
import { changedConceptIds, escapedConceptIds } from "../changedDuringLoad.js";
import { guardWrite } from "../config/access.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import { FrontmatterEdits, UnsupportedFrontmatterError } from "../edits/FrontmatterEdits.js";
import type { BundleReadOnlyError } from "../errors.js";
import { SyncPlanStaleError, symlinkEscapeMessage, symlinkedMessage } from "../errors.js";
import type { PublicationEnvelope } from "../render/sync.js";
import { neededBundles } from "../validate/neededBundles.js";
import type { BundleLoad } from "../validate/references.js";
import { loadEach, referenceContextFor, resolveReference } from "../validate/references.js";
import { realOrAbsent, stripSuffix, withinRoot } from "../validate/repository.js";
import { stripBom } from "../verify/locate.js";
import { linkedAt, readConfined, writeConfined } from "./write.js";

/** What is wrong with a named source, up to the entry the reader is told to fix. */
const REFERENCE_FAULT = {
	"reference-undeclared": "whose name is not declared under [references]; declare it or fix",
	"reference-missing": "which does not exist there; fix",
	"reference-not-a-concept": "which is not a concept of a bundle okfit loads here; fix",
} as const;

/**
 * No concept answers to `id` -- or one of a Publication's `renders` paths
 * resolves to no concept, in which case `id` names that missing source. `reason`
 * is `"changed-during-read"` when the concept exists but changed while the bundle was read, so the load left it out
 * (transient: run again), `"symlinked"` when the Publication is, or sits under, a link that stays inside the bundle, or
 * `"symlink-escape"` when that link leaves it (the loader drops such a file, so it is not a concept): sync never writes
 * through a link (#534). It is absent for a concept that is not there.
 *
 * Three reasons are about a source written as a named reference (`<name>:<path>`), and `id` is then the value as written:
 * `"reference-undeclared"` when the bundle declares no such name, `"reference-missing"` when nothing is at that path, and
 * `"reference-not-a-concept"` when what is there is not a concept of a loaded bundle.
 *
 * @public
 */
export class PublicationNotFoundError extends Schema.TaggedError<PublicationNotFoundError>()(
	"PublicationNotFoundError",
	{
		id: Schema.String,
		publication: Schema.optionalKey(Schema.String),
		reason: Schema.optionalKey(
			Schema.Literals([
				"changed-during-read",
				"symlinked",
				"symlink-escape",
				"reference-undeclared",
				"reference-missing",
				"reference-not-a-concept",
			]),
		),
	},
) {
	/** `3` for a refused link (`symlinked`, `symlink-escape`): the file exists and is refused, as in verify. Any other reason is a bad request, `64`. */
	override get [Runtime.errorExitCode](): number {
		return this.reason === "symlinked" || this.reason === "symlink-escape" ? 3 : 64;
	}
	override get message(): string {
		if (this.reason === "changed-during-read") return changedWhileRead(`${this.id}.md`);
		if (this.reason === "symlinked") return symlinkedMessage(this.id);
		if (this.reason === "symlink-escape") return symlinkEscapeMessage(this.id);
		if (
			this.reason === "reference-undeclared" ||
			this.reason === "reference-missing" ||
			this.reason === "reference-not-a-concept"
		) {
			return `a ${ProfileKeys.renders} entry of "${this.publication}" points at "${this.id}", ${REFERENCE_FAULT[this.reason]} that ${ProfileKeys.renders} entry`;
		}
		return this.publication === undefined
			? `no concept "${this.id}" in the bundle`
			: `a ${ProfileKeys.renders} entry of "${this.publication}" points at "${this.id}", which is not a concept in the bundle; fix that ${ProfileKeys.renders} entry`;
	}
}

/**
 * The concept at `id` exists but is not a Publication (`type` is what it is).
 *
 * @public
 */
export class NotAPublicationError extends Schema.TaggedError<NotAPublicationError>()("NotAPublicationError", {
	id: Schema.String,
	type: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `"${this.id}" is a ${this.type}, not a ${PUBLICATION_TYPE}`;
	}
}

/**
 * Why a file a named source resolved to is not a concept okfit can digest: a bundle holding it failed to load (that
 * bundle's own error), its load dropped it because it changed while it was read, or it is no concept at all. A bundle holds
 * the file by the written root, or by the real one when it is reached through a link, as `resolveReference` finds a concept.
 */
const notAConcept = (
	loads: ReadonlyArray<BundleLoad>,
	absolute: string,
	written: string,
	publication: string,
): Effect.Effect<
	PublicationNotFoundError | BundleLoadError,
	PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const real = yield* realOrAbsent(absolute);
		let changed = false;
		for (const { entry, bundle } of loads) {
			let rel: string | undefined;
			if (withinRoot(entry.root, absolute, path)) rel = path.relative(entry.root, absolute);
			else if (Option.isSome(real)) {
				const root = yield* realOrAbsent(entry.root);
				if (Option.isSome(root) && withinRoot(root.value, real.value, path))
					rel = path.relative(root.value, real.value);
			}
			if (rel === undefined) continue;
			if (Result.isFailure(bundle)) return bundle.failure;
			const file = rel.split(path.sep).join("/");
			if (changedConceptIds(bundle.success).some((id) => `${id}.md` === file)) changed = true;
		}
		return changed
			? // The message appends `.md` to the id, which a named reference writes itself.
				new PublicationNotFoundError({
					id: stripSuffix(written.trim()).replace(/\.md$/u, ""),
					publication,
					reason: "changed-during-read",
				})
			: new PublicationNotFoundError({ id: written, publication, reason: "reference-not-a-concept" });
	});

/**
 * Restamps one Publication's `x-okfit-renders[].body` digests from the current
 * body of each rendered source concept, writing the Publication file
 * atomically unless `dryRun`. `written` is whether the text changed (so a
 * `dryRun` that would change the file reports `true` without writing).
 *
 * A source written `<name>:<path>` is a concept of another bundle of `set`, which is loaded only when some source is
 * written so; a bundle that fails to load fails the run only when a source is in it. One whose bundle is not mounted here
 * keeps its entry as it is and is answered with `state: "not-mounted"`. Only the Publication's own file is written, so
 * the other bundle may be read-only.
 *
 * A malformed `renders` fails `UnsupportedFrontmatterError`. A Publication that changed since the load read it fails
 * `SyncPlanStaleError` (nothing written, so the edit stands): the restamp is of the text the load read.
 *
 * @public
 */
export const stampPublication = (options: {
	readonly bundleRoot: string;
	readonly id: string;
	readonly dryRun: boolean;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
	/**
	 * The set `entry` is in: where a source written `<name>:<path>` is looked up. Absent: only `entry`'s own bundle is
	 * loaded, and a concept of another one is refused as `reference-not-a-concept`.
	 */
	readonly set?: BundleSet;
}): Effect.Effect<
	PublicationEnvelope,
	| PublicationNotFoundError
	| NotAPublicationError
	| BundleLoadError
	| YamlParseError
	| UnsupportedFrontmatterError
	| BundleReadOnlyError
	| SyncPlanStaleError
	| PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> =>
	Effect.gen(function* () {
		yield* guardWrite(options.entry, options.dryRun);
		const bundle = yield* Bundle.load({ root: options.bundleRoot });
		// A concept the load dropped because it changed under the read is not missing; say so (transient).
		const changed = new Set(changedConceptIds(bundle));
		const escaped = new Set(escapedConceptIds(bundle));
		const normalized = ConceptId.normalize(options.id);
		const id = Option.getOrElse(normalized, () => options.id);
		const concept = Option.isSome(normalized) ? bundle.concepts.get(normalized.value) : undefined;
		if (concept === undefined) {
			return yield* new PublicationNotFoundError({
				id,
				...(Option.isSome(normalized) && changed.has(normalized.value)
					? { reason: "changed-during-read" as const }
					: Option.isSome(normalized) && escaped.has(normalized.value)
						? { reason: "symlink-escape" as const }
						: {}),
			});
		}
		if (concept.frontmatter.type !== PUBLICATION_TYPE) {
			return yield* new NotAPublicationError({ id, type: concept.frontmatter.type });
		}
		// #534: nothing is written through a link, and a dry run refuses what the run would.
		const linked = yield* linkedAt(bundle.root, concept.path);
		if (linked !== undefined) {
			return yield* new PublicationNotFoundError({ id, reason: linked });
		}
		const renders = Publications.rendersOf(concept);
		if (renders === undefined) {
			return yield* new UnsupportedFrontmatterError({ key: ProfileKeys.renders, shape: "malformed" });
		}
		// The own bundle is the one already loaded; the others are loaded once, for the first source that needs them.
		const loadsOnce = yield* Effect.cached(
			Effect.gen(function* () {
				const { set, entry } = options;
				const own: BundleLoad = { entry, bundle: Result.succeed(bundle) };
				if (set === undefined) return [own];
				const needed = (yield* neededBundles(set, [entry])).get(entry.root) ?? new Set<string>();
				const rest = set.bundles.filter((other) => other.root !== entry.root && needed.has(other.root));
				return [own, ...(yield* loadEach({ ...set, bundles: rest }))];
			}),
		);
		const digests: Array<PublicationEnvelope["digests"][number]> = [];
		/** What each entry is stamped with, by its index: `undefined` leaves it as it is. */
		const stamps: Array<string | undefined> = [];
		const stamp = (written: string, source: LoadedConcept) =>
			Effect.map(Derivation.bodyDigest(source.document.source), (body) => {
				digests.push({ path: written, body });
				stamps.push(body);
			});
		for (const entry of renders) {
			const sourceId = Publications.resolveRef(concept.path, entry.path);
			const sourceKey = ConceptId.normalize(sourceId);
			const source = Option.isSome(sourceKey) ? bundle.concepts.get(sourceKey.value) : undefined;
			if (source !== undefined) {
				yield* stamp(entry.path, source);
				continue;
			}
			const dropped = Option.isSome(sourceKey) && changed.has(sourceKey.value);
			if (dropped || !Publications.isNamedSource(entry.path)) {
				return yield* new PublicationNotFoundError({
					id: sourceId === "" ? entry.path : sourceId,
					publication: id,
					...(dropped ? { reason: "changed-during-read" as const } : {}),
				});
			}
			const loads = yield* loadsOnce;
			const loaded = new Map<string, { readonly name: string; readonly bundle: LoadedBundle }>();
			for (const load of loads) {
				if (Result.isSuccess(load.bundle)) {
					loaded.set(load.entry.root, { name: load.entry.name, bundle: load.bundle.success });
				}
			}
			const resolution = yield* resolveReference(
				referenceContextFor(options.entry, { loaded, localOnly: new Set() }),
				entry.path,
			);
			const refuse = (reason: keyof typeof REFERENCE_FAULT) =>
				new PublicationNotFoundError({ id: entry.path, publication: id, reason });
			switch (resolution._tag) {
				case "concept": {
					const holder = [...loaded.values()].find((load) => load.name === resolution.bundle);
					const found = holder?.bundle.concepts.get(resolution.id as ConceptId);
					if (found === undefined) return yield* refuse("reference-not-a-concept");
					yield* stamp(entry.path, found);
					break;
				}
				case "not-mounted":
					digests.push({
						path: entry.path,
						...(entry.body === undefined ? {} : { body: entry.body }),
						state: "not-mounted",
					});
					stamps.push(undefined);
					break;
				case "none":
				case "undeclared":
					return yield* refuse("reference-undeclared");
				case "missing":
					return yield* refuse("reference-missing");
				case "file":
					return yield* Effect.flatMap(notAConcept(loads, resolution.absolute, entry.path, id), Effect.fail);
			}
		}
		const original = concept.document.source;
		const edits = yield* FrontmatterEdits.rendersDigests(original, stamps);
		const next = MarkdownEdit.applyAll(original, edits);
		if (next === original) return { id, written: false, digests };
		if (!options.dryRun) {
			const path = yield* Path.Path;
			const target = path.join(bundle.root, concept.path);
			// The loader's source has no BOM (`readFileString` drops it); give back the one the file had.
			const read = yield* readConfined(bundle.root, target);
			if ("refused" in read) {
				return yield* new PublicationNotFoundError({
					id,
					reason: read.refused,
				});
			}
			// The baseline is the text the load read, as `applySyncPlan`'s is the text the plan read: a Publication edited
			// since is not overwritten with the restamp of the old text.
			const { text: now, bom } = stripBom(read.text);
			if (now !== original) return yield* new SyncPlanStaleError({ paths: [target] });
			const refused = yield* writeConfined(bundle.root, target, bom + next);
			if (refused !== undefined) {
				return yield* new PublicationNotFoundError({
					id,
					reason: refused,
				});
			}
		}
		return { id, written: true, digests };
	});
