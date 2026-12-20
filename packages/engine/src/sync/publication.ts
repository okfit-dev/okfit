import { MarkdownEdit } from "@effected/markdown";
import type { YamlParseError } from "@effected/yaml";
import type { BundleLoadError } from "@okfit/core";
import { Bundle, ConceptId, changedWhileRead } from "@okfit/core";
import { Derivation, PUBLICATION_TYPE, ProfileKeys, Publications } from "@okfit/profiles";
import type { FileSystem, PlatformError } from "effect";
import { Effect, Option, Path, Runtime, Schema } from "effect";
import type { Digest } from "effect/crypto";
import { changedConceptIds, escapedConceptIds } from "../changedDuringLoad.js";
import { guardWrite } from "../config/access.js";
import type { BundleEntry } from "../config/set.js";
import { FrontmatterEdits, UnsupportedFrontmatterError } from "../edits/FrontmatterEdits.js";
import type { BundleReadOnlyError } from "../errors.js";
import { SyncPlanStaleError, symlinkEscapeMessage, symlinkedMessage } from "../errors.js";
import type { PublicationEnvelope } from "../render/sync.js";
import { stripBom } from "../verify/locate.js";
import { linkedAt, readConfined, writeConfined } from "./write.js";

/**
 * No concept answers to `id` -- or one of a Publication's `renders` paths
 * resolves to no concept, in which case `id` names that missing source. `reason`
 * is `"changed-during-read"` when the concept exists but changed while the bundle was read, so the load left it out
 * (transient: run again), `"symlinked"` when the Publication is, or sits under, a link that stays inside the bundle, or
 * `"symlink-escape"` when that link leaves it (the loader drops such a file, so it is not a concept): sync never writes
 * through a link (#534). It is absent for a concept that is not there.
 *
 * @public
 */
export class PublicationNotFoundError extends Schema.TaggedError<PublicationNotFoundError>()(
	"PublicationNotFoundError",
	{
		id: Schema.String,
		publication: Schema.optionalKey(Schema.String),
		reason: Schema.optionalKey(Schema.Literals(["changed-during-read", "symlinked", "symlink-escape"])),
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
 * Restamps one Publication's `x-okfit-renders[].body` digests from the current
 * body of each rendered source concept, writing the Publication file
 * atomically unless `dryRun`. `written` is whether the text changed (so a
 * `dryRun` that would change the file reports `true` without writing).
 * A malformed `renders` fails `UnsupportedFrontmatterError`. A Publication that changed since the load read it fails
 * `SyncPlanStaleError` (nothing written, so the edit stands): the restamp is of the text the load read.
 *
 * @public
 */
export const stampPublication = (options: {
	readonly bundleRoot: string;
	readonly id: string;
	readonly dryRun: boolean;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. Absent: no access check. */
	readonly entry?: BundleEntry;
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
		const digests: Array<PublicationEnvelope["digests"][number]> = [];
		for (const entry of renders) {
			const sourceId = Publications.resolveRef(concept.path, entry.path);
			const sourceKey = ConceptId.normalize(sourceId);
			const source = Option.isSome(sourceKey) ? bundle.concepts.get(sourceKey.value) : undefined;
			if (source === undefined) {
				return yield* new PublicationNotFoundError({
					id: sourceId === "" ? entry.path : sourceId,
					publication: id,
					...(Option.isSome(sourceKey) && changed.has(sourceKey.value)
						? { reason: "changed-during-read" as const }
						: {}),
				});
			}
			digests.push({ path: entry.path, body: yield* Derivation.bodyDigest(source.document.source) });
		}
		const original = concept.document.source;
		const edits = yield* FrontmatterEdits.rendersDigests(
			original,
			digests.map((d) => d.body),
		);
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
