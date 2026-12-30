import { MarkdownEdit } from "@effected/markdown";
import type { Actor, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { Bundle, ConceptId, Derive, INTEGRITY_KEY, Timestamp, generatedAtIsFuture } from "@okfit/core";
import { DateTime, Effect, Option, Path, Result, Schema } from "effect";
import { changedConceptIds, escapedConceptIds } from "../changedDuringLoad.js";
import type { NotRecorded } from "../cited/record.js";
import { citedDigests } from "../cited/record.js";
import type { CitedReview } from "../cited/review.js";
import { NO_REVIEW, citedReview } from "../cited/review.js";
import { citedSignals } from "../cited/signal.js";
import { guardFiles, guardWrite } from "../config/access.js";
import type { BundleEntry } from "../config/set.js";
import {
	VerifyConceptNotFoundError,
	VerifyContentUnhashableError,
	VerifyNotCurrentError,
	VerifyNothingToRevokeError,
	VerifySelectionError,
	VerifyStatusUnknownError,
	VerifyUnsupportedFrontmatterError,
} from "../errors.js";
import { Derivation } from "../provenance/Derivation.js";
import type { DriftReason } from "../provenance/Trust.js";
import { Trust } from "../provenance/Trust.js";
import type { LinkRefusal } from "../sync/write.js";
import { linkedAt, readConfined, writeConfined } from "../sync/write.js";
import type { ChangeSince } from "./diff.js";
import { changeSince } from "./diff.js";
import { locateIntegrity, removeIntegrityVerified, spliceIntegrityVerified } from "./integrity.js";
import { documentNewline, locate, locateTopLevelScalar, locateVerifiedAt, stripBom } from "./locate.js";
import { locateVerifiedEntries } from "./revoke.js";
import type { PickerCandidate, VerifySkip } from "./select.js";
import {
	notCurrentDetail,
	resolveBatchTypes,
	selectAttestable,
	selectPickerCandidates,
	selectStaleCandidates,
	unknownStatusSkip,
} from "./select.js";
import { orderVerifyEdits, quoteLike, splice, spliceTopLevelScalar } from "./splice.js";

/**
 * The only four diagnostic codes that can co-occur with a MISSING
 * `concepts` entry (V-9, contract §12 note 10): `Bundle.load` emits the three
 * frontmatter codes and returns without a concept, and `decodeConcept`'s two
 * failure branches emit `type-missing` (a block with no `type`) or
 * `frontmatter-unparseable` (a block that is not a mapping). Every other
 * code — `family-invalid`, `computation-runtime-missing`, `legacy-timestamp`
 * — is pushed as an issue while `decodeConcept` still returns a concept, so
 * the concept IS in the map.
 */
const UNDECODABLE_CODES: ReadonlySet<string> = new Set([
	"frontmatter-unparseable",
	"frontmatter-unclosed",
	"frontmatter-missing",
	"type-missing",
]);

/**
 * What a refusal is to a person who was shown the concept (#605): a link is still a link, and anything else (gone, no
 * longer a concept, changed under this run) is a change since then.
 */
const sinceShown = (reason: VerifyConceptNotFoundError["reason"] | VerifySkip["reason"]) =>
	reason === "symlinked" || reason === "symlink-escape" ? reason : "changed-since-shown";

/** @public */
export interface VerifyOptions {
	readonly id: string;
	/** Absolute bundle root, from `resolveProjectConfig`. */
	readonly bundleRoot: string;
	/** Absolute project root: the directory the human actor is resolved from (the git identity `verify` records). */
	readonly projectRoot: string;
	/** Already merged `DEFAULTS < profile < file` by the caller. */
	readonly config: OkfitConfig;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
	/** The time the verification is dated: `--at` when given, else the run's clock. */
	readonly at: DateTime.Utc;
	/** The clock, to tell a `generated.at` later than now from one later than `--at`; absent: no refusal says "later than now". */
	readonly now?: DateTime.Utc;
	readonly dryRun: boolean;
	/** Issue #185: also set the concept's `status` in the same write. */
	readonly status?: "stable" | "draft";
	/** The text of the concept file the person was shown (`DriftInspection.source`); absent when nothing was shown. */
	readonly shown?: string;
	/** The digest of each cited file when it was shown (`CitedReview.digests`); absent when nothing was shown. */
	readonly shownCited?: ReadonlyMap<string, string>;
}

/** @internal */
export interface VerifyResult {
	readonly id: string;
	/** Absolute bundle root, echoed back for `displayRoot`. */
	readonly bundleRoot: string;
	/** Posix bundle-relative path with `.md`, straight off `LoadedConcept.path`. */
	readonly conceptPath: string;
	/** The branded actor string, e.g. `human:spencer`. */
	readonly by: string;
	/** The `Timestamp`-encoded ISO string actually recorded. */
	readonly at: string;
	/** Every PRIOR entry by this same actor, in list order, encoded (V-2). */
	readonly priorAt: ReadonlyArray<string>;
	readonly dryRun: boolean;
	/** The exact bytes `splice`'s edit would insert, written or not. */
	readonly fragment: string;
	/** `null` when no status flag was given; `from` is the RAW frontmatter status. */
	readonly status: { readonly from: string | null; readonly to: "stable" | "draft" } | null;
	/** The exact status bytes spliced, or `null` when no status edit was made. */
	readonly statusFragment: string | null;
	/** The content digest `x-okfit-integrity.verified` was bound to; the digest of the file before AND after the edit. */
	readonly content: string;
	/** Why the concept's prior human verification no longer bound it, or `null` when it did not drift. */
	readonly priorDrift: DriftReason | null;
	/** The cited files whose digest was not recorded, each with the reason; empty when every one was, or none is cited. */
	readonly notRecorded: ReadonlyArray<NotRecorded>;
}

/**
 * Issue #138: options for {@link runVerifyBatch}. `types` restricts the
 * selected concept types; empty selects every type whose `config.types`
 * declaration sets `require_verified = true`.
 *
 * @public
 */
export interface VerifyBatchOptions {
	readonly bundleRoot: string;
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
	readonly at: DateTime.Utc;
	/** The clock; absent: no refusal says "later than now". */
	readonly now?: DateTime.Utc;
	readonly dryRun: boolean;
	/** Restrict to these types; empty = every type with `require_verified = true`. */
	readonly types: ReadonlyArray<string>;
}

export type { VerifyBatchSkipReason } from "./select.js";

/**
 * The result of {@link runVerifyBatch}.
 *
 * @public
 */
export interface VerifyBatchResult {
	readonly bundleRoot: string;
	readonly by: string;
	readonly at: string;
	readonly dryRun: boolean;
	/** In bundle iteration order; each carries the exact fragment written (or that would be). */
	readonly verified: ReadonlyArray<{
		readonly id: string;
		readonly conceptPath: string;
		readonly fragment: string;
		/** As {@link VerifyResult.notRecorded}. */
		readonly notRecorded: ReadonlyArray<NotRecorded>;
	}>;
	readonly skipped: ReadonlyArray<VerifySkip>;
}

interface PreparedVerify {
	readonly absolutePath: string;
	readonly finalText: string;
	readonly fragment: string;
	readonly statusFragment: string | null;
	readonly priorAt: ReadonlyArray<string>;
	readonly content: string;
	/** The digest of each cited file, as the write records it. */
	readonly resources: ReadonlyMap<string, string>;
	readonly notRecorded: ReadonlyArray<NotRecorded>;
	/** The file as it was read for the edit, BOM included: what must still be there when it is written. */
	readonly before: string;
}

/** Whether a cited file the person was shown no longer has the digest it had then, or can no longer be read. */
const citedMoved = (shown: ReadonlyMap<string, string> | undefined, now: ReadonlyMap<string, string>): boolean =>
	shown !== undefined && [...shown].some(([value, digest]) => now.get(value) !== digest);

/** `readConfined`, with an absent file answered as `changed-during-read`: the load read it, so it was there. */
const readAgain = (root: string, target: string) =>
	readConfined(root, target).pipe(
		Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({ refused: "changed-during-read" as const })),
	);

/**
 * Why `target` may not be written: a link stands there now, or its text is no longer `before` (#605). Asked just before
 * each write. A change in the moment between this look and the kit's rename is still overwritten: `AtomicFile.write` has
 * no compare-and-write without a lock file.
 */
const movedSince = (root: string, target: string, before: string) =>
	Effect.map(readAgain(root, target), (read): LinkRefusal | undefined =>
		"refused" in read ? read.refused : read.text === before ? undefined : "changed-during-read",
	);

/**
 * Refuses a verification time (`--at`) more than the clock-skew tolerance (`GENERATED_AT_TOLERANCE`) later than `now`: a verification
 * records when the review happened, and one dated in the future would put the concept in the states the stamp guard
 * exists to prevent. Exactly `now` plus the tolerance is accepted. Pure; the CLI calls it right after decoding `--at`,
 * and `runVerify`, `runVerifyBatch` and `runVerifyIds` call it first when given `now`.
 *
 * @public
 */
export const futureAtRefusal = (at: DateTime.Utc, now: DateTime.Utc): VerifySelectionError | undefined =>
	generatedAtIsFuture(at, now)
		? new VerifySelectionError({ reason: "at-future", detail: Schema.encodeSync(Timestamp)(at) })
		: undefined;

/** Fails with the `at-future` refusal when `now` is known and `at` is too far ahead of it; else does nothing. */
const failIfAtFuture = (at: DateTime.Utc, now: DateTime.Utc | undefined): Effect.Effect<void, VerifySelectionError> => {
	const refusal = now === undefined ? undefined : futureAtRefusal(at, now);
	return refusal === undefined ? Effect.void : Effect.fail(refusal);
};

/**
 * OKF 0.3 5.4: a status outside the vocabulary is not stable, so it is never attested unless the same
 * write replaces it (`--stable`/`--draft`, ruling R11). The one place this rule is spelled: the write path
 * (`prepareVerify`) and the prompt path (`inspectDrift`) both ask it.
 */
const unknownStatusRefusal = (
	concept: LoadedConcept,
	status: "stable" | "draft" | undefined,
): VerifyStatusUnknownError | undefined =>
	status === undefined && Derive.status(concept.frontmatter) === "unknown"
		? new VerifyStatusUnknownError({ id: concept.id, status: Derive.rawStatus(concept.frontmatter) ?? "" })
		: undefined;

/**
 * OKF 0.3 5.3 (ruling R33): a verification dated before the concept's `generated.at` would not count, so it is
 * never written, whether `--at` or a `generated.at` in the future (clock skew) put it there. The one place this
 * rule is spelled (through core's `Derive.isCurrent`): the write path (`prepareVerify`) and the prompt path
 * (`inspectDrift`) both ask it, after the status refusal.
 */
const notCurrentRefusal = (
	concept: LoadedConcept,
	at: DateTime.Utc,
	now?: DateTime.Utc,
): VerifyNotCurrentError | undefined => {
	const detail = notCurrentDetail(concept, at, now);
	return detail === undefined ? undefined : new VerifyNotCurrentError({ id: concept.id, ...detail });
};

/**
 * Steps 9-14 of runVerify: read, locate (fail closed), splice; no write. A file that a link stands at now, or whose text
 * is no longer the one the load read (#605), is an answer, not a failure: `{ refused }`.
 */
const prepareVerify = Effect.fn("Verify.prepareVerify")(function* (
	bundle: LoadedBundle,
	citedOf: Effect.Success<ReturnType<typeof citedDigests>>,
	concept: LoadedConcept,
	actor: Actor,
	when: DateTime.Utc,
	status: "stable" | "draft" | undefined,
	now: DateTime.Utc | undefined,
	// Issue #228: the encoded new `stale_after`; set only by `runVerifyIds`'
	// `refreshStaleAfter`. Also switches a re-attestation to overwrite the
	// actor's existing entry's `at` rather than append a second entry.
	staleAfter: string | undefined = undefined,
) {
	const refusal = unknownStatusRefusal(concept, status);
	if (refusal !== undefined) return yield* refusal;
	const stale = notCurrentRefusal(concept, when, now);
	if (stale !== undefined) return yield* stale;
	const at = Schema.encodeSync(Timestamp)(when);
	const path = yield* Path.Path;
	const absolutePath = path.join(bundle.root, concept.path);
	// `readFileString` decodes without the BOM, which would make `stripBom` a no-op and silently drop it on write-back;
	// `readConfined` (`AtomicFile.readText`, confined to the bundle root) keeps it in `text`.
	const read = yield* readAgain(bundle.root, absolutePath);
	if ("refused" in read) return { refused: read.refused };
	const { text: before } = read;
	const { text, bom } = stripBom(before);
	// Before the digest, so a changed file is never reported as unhashable. The loader's source has no BOM.
	if (text !== concept.document.source) return { refused: "changed-during-read" as const };
	// Every key verify writes is excluded from the digest, so this equals the digest of the written file.
	const content = yield* Derivation.contentDigest(concept.frontmatter.raw, concept.document.source).pipe(
		Effect.catchTag("ContentUnhashableError", (error) =>
			Effect.fail(new VerifyContentUnhashableError({ id: concept.id, path: error.path, detail: error.detail })),
		),
	);
	const located = yield* locate(text);
	if (located._tag === "unsupported") {
		return yield* new VerifyUnsupportedFrontmatterError({ id: concept.id, shape: located.shape, key: "verified" });
	}
	const priorAt = (concept.frontmatter.verified ?? [])
		.filter((entry) => entry.by === actor)
		.map((entry) => Schema.encodeSync(Timestamp)(entry.at));
	const newline = documentNewline(text);
	let verifiedEdit = splice(located, { by: actor, at }, newline);
	// What a dry run shows for the `verified` edit. The overwrite below edits
	// only the bare timestamp, so it previews the whole resulting entry instead.
	let verifiedPreview = verifiedEdit.content;
	if (staleAfter !== undefined && priorAt.length > 0) {
		const existing = yield* locateVerifiedAt(text, actor);
		if (existing._tag === "replaceScalar") {
			verifiedEdit = MarkdownEdit.make({
				offset: existing.start,
				length: existing.end - existing.start,
				content: quoteLike(existing.quote, at),
			});
			verifiedPreview = `- by: ${actor}${newline}  at: ${at}`;
		}
	}
	let statusEdit: MarkdownEdit | undefined;
	// A concept already at the target makes no edit, so an unsupported `status`
	// shape on it is deliberately never located: there is nothing to fail on.
	if (status !== undefined && concept.frontmatter.status !== status) {
		const target = yield* locateTopLevelScalar(text, "status");
		if (target._tag === "unsupported") {
			return yield* new VerifyUnsupportedFrontmatterError({ id: concept.id, shape: target.shape, key: "status" });
		}
		statusEdit = spliceTopLevelScalar(target, "status", status, newline);
	}
	let staleEdit: MarkdownEdit | undefined;
	// Only a concept that already carries `stale_after` is rolled forward; one
	// without is never given a clock it did not have.
	if (staleAfter !== undefined && concept.frontmatter.stale_after !== undefined) {
		const target = yield* locateTopLevelScalar(text, "stale_after");
		if (target._tag === "unsupported") {
			return yield* new VerifyUnsupportedFrontmatterError({ id: concept.id, shape: target.shape, key: "stale_after" });
		}
		// The key is known present (frontmatter.stale_after is set), so this is always a replaceScalar.
		staleEdit = spliceTopLevelScalar(target, "stale_after", staleAfter, newline);
	}
	const integrity = yield* locateIntegrity(text);
	if (integrity._tag === "unsupported") {
		return yield* new VerifyUnsupportedFrontmatterError({ id: concept.id, shape: integrity.shape, key: INTEGRITY_KEY });
	}
	const { resources, notRecorded } = yield* citedOf(concept);
	const integrityEdit = spliceIntegrityVerified(integrity, text, { by: actor, at, content, resources }, newline);
	const ordered = orderVerifyEdits(verifiedEdit, statusEdit, integrityEdit);
	const edits = staleEdit === undefined ? ordered : [...ordered, staleEdit].toSorted((a, b) => a.offset - b.offset);
	return {
		absolutePath,
		finalText: bom + MarkdownEdit.applyAll(text, edits),
		// A rolled-forward `stale_after` is previewed under the entry it accompanies.
		fragment:
			staleEdit === undefined || staleAfter === undefined
				? verifiedPreview
				: `${verifiedPreview.replace(/(?:\r\n|\n)$/, "")}${newline}stale_after: ${staleAfter}`,
		statusFragment: statusEdit?.content ?? null,
		priorAt,
		content,
		resources,
		notRecorded,
		before,
	} satisfies PreparedVerify;
});

/**
 * A file that a link kept verify from reading or writing, as the refusal it is: an alias is `symlinked`, a link out of
 * the bundle `symlink-escape`, no link left `changed-during-read`.
 */
const linkRefusal = (root: string, id: string, refused: LinkRefusal) =>
	new VerifyConceptNotFoundError({ id, root, reason: refused });

/**
 * The I4/V-16 atomic write: temp beside the file, mode preserved, rename; confined to the bundle root, so it is never
 * written through a link (#534). A link in the way, one that appeared after {@link refuseLinked} looked, is refused as
 * `symlinked` or `symlink-escape`, and a file edited or deleted since it was read as `changed-during-read`
 * ({@link movedSince}), with the file as it was.
 */
const writeVerified = Effect.fn("Verify.writeVerified")(function* (
	entry: BundleEntry,
	root: string,
	id: string,
	prepared: { readonly absolutePath: string; readonly finalText: string; readonly before: string },
) {
	yield* guardFiles(entry, [prepared.absolutePath], false);
	const refused =
		(yield* movedSince(root, prepared.absolutePath, prepared.before)) ??
		(yield* writeConfined(root, prepared.absolutePath, prepared.finalText));
	if (refused !== undefined) return yield* linkRefusal(root, id, refused);
});

/**
 * Writes each prepared file of a batch or an id list, confined. A link that appeared after the plan was made, or a file
 * edited or deleted since, is not an error that stops the run half way: that file is skipped (`symlinked`,
 * `symlink-escape` or `changed-during-read`), as sync skips a refused write, and the rest are written. Each file is
 * looked at just before its own write, not all of them once. `written` holds the entries that landed, in order; `refused` the skips.
 */
const writePrepared = Effect.fn("Verify.writePrepared")(function* <
	A extends {
		readonly id: string;
		readonly absolutePath: string;
		readonly finalText: string;
		readonly before: string;
	},
>(bundle: BundleEntry, root: string, prepared: ReadonlyArray<A>) {
	yield* guardFiles(
		bundle,
		prepared.map(({ absolutePath }) => absolutePath),
		false,
	);
	const written: Array<A> = [];
	const refused: Array<VerifySkip> = [];
	for (const entry of prepared) {
		const reason =
			(yield* movedSince(root, entry.absolutePath, entry.before)) ??
			(yield* writeConfined(root, entry.absolutePath, entry.finalText));
		if (reason === undefined) written.push(entry);
		else refused.push({ id: entry.id, reason });
	}
	return { written, refused };
});

/**
 * What link, if any, `concept` is or sits under, as sync classifies it (`linkedAt`): a link that stays inside the bundle
 * loads as a concept of its own (`symlinked`), and the kit's write rule refuses to write through it. A link out is
 * dropped by the load, so a concept that reaches here is one that a link replaced since (`symlink-escape`). Asked
 * before anything is prepared, so a dry run refuses what the run would, and so an alias is never read for a
 * verification that lands in another file (#534).
 */
const linkOf = (bundle: LoadedBundle, concept: LoadedConcept) => linkedAt(bundle.root, concept.path);

/** {@link linkOf} as a refusal: fails `VerifyConceptNotFoundError` (`symlinked`, or `symlink-escape`) for a linked concept. */
const refuseLinked = Effect.fn("Verify.refuseLinked")(function* (bundle: LoadedBundle, concept: LoadedConcept) {
	const linked = yield* linkOf(bundle, concept);
	if (linked !== undefined) {
		return yield* new VerifyConceptNotFoundError({ id: concept.id, root: bundle.root, reason: linked });
	}
});

/** Steps 7a-7d of runVerify, shared with `runVerifyIds`: tolerant id, reserved file, located concept. */
const resolveConcept = (bundle: LoadedBundle, rawId: string) =>
	Effect.gen(function* () {
		// Step 7a: tolerant id, the MCP tools' own convention.
		const normalized = ConceptId.normalize(rawId);
		if (Option.isNone(normalized)) {
			return yield* new VerifyConceptNotFoundError({ id: rawId, root: bundle.root, reason: "not-a-concept" });
		}
		const id = normalized.value;
		const conceptFile = ConceptId.toPath(id);

		// Step 7b.
		if (ConceptId.isReservedFile(conceptFile)) {
			return yield* new VerifyConceptNotFoundError({ id, root: bundle.root, reason: "reserved" });
		}

		// Steps 7c and 7d.
		const concept = bundle.concepts.get(id);
		if (concept === undefined) {
			if (changedConceptIds(bundle).includes(id)) {
				return yield* new VerifyConceptNotFoundError({ id, root: bundle.root, reason: "changed-during-read" });
			}
			// A link out of the bundle is dropped by the load: not a concept, but not "no such file" either.
			if (escapedConceptIds(bundle).includes(id)) {
				return yield* new VerifyConceptNotFoundError({ id, root: bundle.root, reason: "symlink-escape" });
			}
			const diagnostic = bundle.diagnostics.find(
				(entry) => entry.file === conceptFile && UNDECODABLE_CODES.has(entry.code),
			);
			return yield* new VerifyConceptNotFoundError({
				id,
				root: bundle.root,
				...(diagnostic === undefined
					? { reason: "not-a-concept" as const }
					: { reason: "undecodable" as const, diagnosticCode: diagnostic.code }),
			});
		}
		return { id, concept };
	});

/**
 * Loads the bundle, resolves the id, resolves the human actor from git, splices
 * exactly one entry into the concept's frontmatter and writes it back atomically.
 *
 * Nothing here reads `stale_after` or a type's `require_verified`; `status`
 * is read to skip a no-op edit under `options.status` (#185) and to refuse a
 * concept whose status is outside `draft | stable | deprecated` (OKF 0.3 5.4)
 * with `VerifyStatusUnknownError`, unless `options.status` replaces it in the
 * same write. `verify` is mechanical, not config-aware.
 *
 * With `options.shown`, a concept whose text differs from what the person was shown, or that is gone, no longer loads
 * or changes under this run, fails with `VerifyConceptNotFoundError` (`changed-since-shown`), a dry run included, and
 * nothing is written (#605). The whole text counts, `status` and `stale_after` included: the content digest leaves out
 * the keys a verification writes, so it would let one undo an edit to them. With `options.shownCited`, the same holds for
 * a cited file whose digest is no longer the one it had when it was shown.
 *
 * @public
 */
export const runVerify = Effect.fn("Verify.runVerify")(function* (options: VerifyOptions) {
	yield* guardWrite(options.entry, options.dryRun);
	yield* failIfAtFuture(options.at, options.now);
	// Step 6 (V-10): Bundle.load only — no validate pass, no single-concept
	// core path. Its diagnostics feed the `undecodable` reason below.
	const bundle = yield* Bundle.load({ root: options.bundleRoot });

	// #605: to a person who was shown the concept, one that is gone or changes under this run changed since then.
	const asShown = (error: VerifyConceptNotFoundError) =>
		options.shown === undefined
			? error
			: new VerifyConceptNotFoundError({ id: error.id, root: error.root, reason: sinceShown(error.reason) });

	// Steps 7a-7d: tolerant id, reserved files, undecodable concepts.
	const { id, concept } = yield* resolveConcept(bundle, options.id).pipe(Effect.mapError(asShown));
	// #534: an alias is refused, in a dry run too, before anything is read for it.
	yield* refuseLinked(bundle, concept);
	// #605: the person agreed to what they were shown, so this comes before any other rule judges the concept.
	if (options.shown !== undefined && concept.document.source !== options.shown) {
		return yield* new VerifyConceptNotFoundError({ id, root: bundle.root, reason: "changed-since-shown" });
	}

	// Step 8 (V-7, V-18): once per process, always the git identity (okfit.actor first), allow-listed by [actors].humans.
	const actor = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });

	// Step 12. Both values are already strings; neither is ever re-stringified
	// by a YAML serialiser.
	const at = Schema.encodeSync(Timestamp)(options.at);

	// Steps 9-14: read, locate (fail closed, V-14), splice. Run
	// unconditionally — a dry run must fail on an unsupported shape exactly
	// like a real run would (I3): there is no cheaper preview path that skips
	// classification, and the edit itself is computed unconditionally so a
	// dry run reports the exact fragment it would write.
	const citedOf = yield* citedDigests(options.entry, bundle);
	const prepared = yield* prepareVerify(bundle, citedOf, concept, actor, options.at, options.status, options.now);
	if ("refused" in prepared) return yield* asShown(linkRefusal(bundle.root, id, prepared.refused));
	if (citedMoved(options.shownCited, prepared.resources)) {
		return yield* new VerifyConceptNotFoundError({ id, root: bundle.root, reason: "changed-since-shown" });
	}
	const prior = yield* Trust.signal(concept, options.config, options.at);

	// Step 15 (I4/V-16): a temp file beside the real target, then a rename
	// over it, mode preserved -- see `writeVerified`'s own comments.
	if (!options.dryRun) {
		yield* writeVerified(options.entry, bundle.root, id, prepared).pipe(
			Effect.catchTag("VerifyConceptNotFoundError", (error) => Effect.fail(asShown(error))),
		);
	}

	return {
		id,
		bundleRoot: bundle.root,
		conceptPath: concept.path,
		by: actor,
		at,
		priorAt: prepared.priorAt,
		dryRun: options.dryRun,
		fragment: prepared.fragment,
		status:
			options.status === undefined ? null : { from: Derive.rawStatus(concept.frontmatter) ?? null, to: options.status },
		statusFragment: prepared.statusFragment,
		content: prepared.content,
		priorDrift: prior.drift?.reason ?? null,
		notRecorded: prepared.notRecorded,
	} satisfies VerifyResult;
});

/**
 * What {@link inspectDrift} found out about one concept before a re-verify.
 *
 * @internal
 */
export interface DriftInspection {
	readonly id: string;
	/** Absolute path of the concept file. */
	readonly absolutePath: string;
	/** Why its human verification no longer binds, or `null` when it does not drift. */
	readonly drift: DriftReason | null;
	/** When `x-okfit-integrity.verified` was bound, the time the shown patch is measured from; absent when unbound. */
	readonly boundAt?: DateTime.Utc;
	/** The text of the concept file as inspected, without a BOM: what `runVerify` compares as `shown`. */
	readonly source: string;
	/** The cited files that changed since the verification, with their patches; empty when no `entry` was given. */
	readonly cited: CitedReview;
}

/**
 * Read-only: is the concept's prior human verification drifted, and if so from
 * when was it bound, and which files it cites changed? The CLI asks this before `runVerify` so it can show what
 * changed. Writes nothing. Fails with `VerifyStatusUnknownError` or `VerifyNotCurrentError` exactly when the write would
 * (a status outside the vocabulary and no `status` option; `now` before `generated.at`), so a prompt is never shown for a refusal.
 *
 * @public
 */
export const inspectDrift = Effect.fn("Verify.inspectDrift")(function* (options: {
	readonly id: string;
	readonly bundleRoot: string;
	readonly config: OkfitConfig;
	readonly now: DateTime.Utc;
	/** The clock, when `now` is a backdated `--at`; absent: no refusal says "later than now". */
	readonly clock?: DateTime.Utc;
	/** The `--stable`/`--draft` the write will carry, if any. */
	readonly status?: "stable" | "draft";
	/** The bundle as its set resolved it: what its cited files are found through; absent: they are not looked at. */
	readonly entry?: BundleEntry;
}) {
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const { id, concept } = yield* resolveConcept(bundle, options.id);
	yield* refuseLinked(bundle, concept);
	const refusal = unknownStatusRefusal(concept, options.status);
	if (refusal !== undefined) return yield* refusal;
	const stale = notCurrentRefusal(concept, options.now, options.clock);
	if (stale !== undefined) return yield* stale;
	const path = yield* Path.Path;
	const signal = yield* Trust.signal(concept, options.config, options.now);
	const boundAt = concept.frontmatter.integrity?.verified?.at;
	return {
		id,
		absolutePath: path.join(bundle.root, concept.path),
		drift: signal.drift?.reason ?? null,
		source: concept.document.source,
		cited: options.entry === undefined ? NO_REVIEW : yield* (yield* citedReview(options.entry, bundle))(concept),
		...(boundAt === undefined ? {} : { boundAt }),
	} satisfies DriftInspection;
});

/**
 * Options for {@link runRevoke}.
 *
 * @public
 */
export interface RevokeOptions {
	readonly id: string;
	readonly bundleRoot: string;
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
	readonly dryRun: boolean;
}

/**
 * What {@link runRevoke} removed (or, under a dry run, would remove).
 *
 * @internal
 */
export interface RevokeResult {
	readonly id: string;
	readonly bundleRoot: string;
	readonly conceptPath: string;
	/** The resolved actor whose entries were removed. */
	readonly by: string;
	/** The encoded `at` of every removed entry, in list order. */
	readonly removed: ReadonlyArray<string>;
	/** Whether `x-okfit-integrity.verified` (bound to this actor) was removed too. */
	readonly bindingCleared: boolean;
	readonly dryRun: boolean;
}

/**
 * What {@link runRevokeIds} did: `revoked` holds the concepts whose entries were removed (or, under a dry run, would
 * be), in the order given; `skipped` the ones it did not write because a link appeared there, or the file was edited or
 * deleted, after the plan was made.
 *
 * @internal
 */
export interface RevokeIdsResult {
	readonly revoked: ReadonlyArray<RevokeResult>;
	readonly skipped: ReadonlyArray<VerifySkip>;
}

const prepareRevoke = Effect.fn("Verify.prepareRevoke")(function* (bundle: LoadedBundle, rawId: string, actor: string) {
	const { id, concept } = yield* resolveConcept(bundle, rawId);
	yield* refuseLinked(bundle, concept);

	const path = yield* Path.Path;
	const absolutePath = path.join(bundle.root, concept.path);
	const read = yield* readAgain(bundle.root, absolutePath);
	if ("refused" in read) return yield* linkRefusal(bundle.root, id, read.refused);
	const { text: before } = read;
	const { text, bom } = stripBom(before);
	if (text !== concept.document.source) return yield* linkRefusal(bundle.root, id, "changed-during-read");

	const entries = yield* locateVerifiedEntries(text, actor);
	if (entries._tag === "unsupported") {
		return yield* new VerifyUnsupportedFrontmatterError({ id, shape: entries.shape, key: "verified" });
	}
	if (entries._tag === "none") return yield* new VerifyNothingToRevokeError({ id, actor });

	const integrity = yield* locateIntegrity(text);
	if (integrity._tag === "unsupported") {
		return yield* new VerifyUnsupportedFrontmatterError({ id, shape: integrity.shape, key: INTEGRITY_KEY });
	}
	// Read from the parsed tree, so a block that does not decode as a whole still unbinds.
	const bound = integrity._tag === "replace" && integrity.boundBy === actor;
	const unbind = bound ? removeIntegrityVerified(integrity, text) : ({ _tag: "none" } as const);
	if (unbind._tag === "unsupported") {
		return yield* new VerifyUnsupportedFrontmatterError({ id, shape: unbind.shape, key: INTEGRITY_KEY });
	}

	const edits = [
		...entries.removals.map((span) =>
			MarkdownEdit.make({ offset: span.start, length: span.end - span.start, content: "" }),
		),
		...(unbind._tag === "edit" ? [unbind.edit] : []),
	].toSorted((a, b) => a.offset - b.offset);
	const finalText = bom + MarkdownEdit.applyAll(text, edits);
	const removed = (concept.frontmatter.verified ?? [])
		.filter((entry) => entry.by === actor)
		.map((entry) => Schema.encodeSync(Timestamp)(entry.at));

	return {
		absolutePath,
		finalText,
		before,
		result: {
			id,
			bundleRoot: bundle.root,
			conceptPath: concept.path,
			by: actor,
			removed,
			bindingCleared: unbind._tag === "edit",
			dryRun: false,
		},
	};
});

/**
 * `okfit verify --revoke`: removes every `verified` entry by the resolved
 * human actor (the same git identity `verify` records) and, when
 * `x-okfit-integrity.verified` is bound to that actor, that slot too, deleting the
 * whole `integrity` block only when nothing else is left in it. Every cut is a
 * byte-precise splice; an unsupported `verified` or `integrity` shape fails
 * closed with the file untouched, and an actor with no entry fails
 * `VerifyNothingToRevokeError`. Another actor's entries and binding are never
 * touched, so they then read as `entry-superseded` or unbound by themselves.
 *
 * @public
 */
export const runRevoke = Effect.fn("Verify.runRevoke")(function* (options: RevokeOptions) {
	yield* guardWrite(options.entry, options.dryRun);
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const actor = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });
	const prepared = yield* prepareRevoke(bundle, options.id, actor);
	if (!options.dryRun) yield* writeVerified(options.entry, bundle.root, prepared.result.id, prepared);
	return { ...prepared.result, dryRun: options.dryRun } satisfies RevokeResult;
});

/**
 * Options for {@link runRevokeIds}.
 *
 * @public
 */
export interface RevokeIdsOptions {
	readonly ids: ReadonlyArray<string>;
	readonly bundleRoot: string;
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
	readonly dryRun: boolean;
}

/**
 * {@link runRevoke} for several concepts: every revoke is prepared before the
 * first write, so one concept with nothing to revoke (or an unsupported shape,
 * or an unknown id) fails the call with the tree untouched. A link that appears,
 * or a file edited or deleted, after the plan is not a failure that stops the run
 * half way: that file is left alone and named in `skipped` (`symlinked`,
 * `symlink-escape` or `changed-during-read`), and the rest are written, as in a
 * verify batch. Duplicate ids collapse to
 * one. `revoked` comes back in the order given.
 *
 * @public
 */
export const runRevokeIds = Effect.fn("Verify.runRevokeIds")(function* (options: RevokeIdsOptions) {
	yield* guardWrite(options.entry, options.dryRun);
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const actor = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });
	const prepared = new Map<string, Effect.Success<ReturnType<typeof prepareRevoke>>>();
	for (const rawId of options.ids) {
		const entry = yield* prepareRevoke(bundle, rawId, actor);
		if (!prepared.has(entry.result.id)) prepared.set(entry.result.id, entry);
	}
	const planned = [...prepared.values()].map((entry) => ({
		id: entry.result.id,
		absolutePath: entry.absolutePath,
		finalText: entry.finalText,
		before: entry.before,
		result: entry.result,
	}));
	const { written, refused } = options.dryRun
		? { written: planned, refused: [] }
		: yield* writePrepared(options.entry, bundle.root, planned);
	return {
		revoked: written.map((entry) => ({ ...entry.result, dryRun: options.dryRun }) satisfies RevokeResult),
		skipped: refused,
	} satisfies RevokeIdsResult;
});

/**
 * Issue #138. Attests every concept selected by `options.types` (or, when
 * empty, every type whose declaration sets `require_verified = true`, plus
 * every drifted concept of any type) that
 * is not a draft, is not deprecated (#143) and whose `verified` entry by the
 * resolved actor does not already bind its current content (`Trust.signals`). Every candidate is located FIRST -- an unsupported
 * `verified` shape on any one of them fails the whole batch with nothing
 * written, mirroring `runVerify`'s own fail-closed rule at batch scale.
 *
 * @public
 */
export const runVerifyBatch = Effect.fn("Verify.runVerifyBatch")(function* (options: VerifyBatchOptions) {
	yield* guardWrite(options.entry, options.dryRun);
	yield* failIfAtFuture(options.at, options.now);
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const types = yield* resolveBatchTypes(options.config, options.types);

	const actor = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });
	const at = Schema.encodeSync(Timestamp)(options.at);

	const signals = yield* Trust.signals(bundle, options.config, options.at);
	// No explicit `--type`: also every drifted concept, whatever its type. An
	// explicit type list stays exactly that list.
	const selection = selectAttestable(bundle, types, actor, signals, {
		drifted: options.types.length === 0,
		at: options.at,
		...(options.now === undefined ? {} : { now: options.now }),
	});
	const citedOf = yield* citedDigests(options.entry, bundle);
	const prepared: Array<{ readonly id: string; readonly conceptPath: string } & PreparedVerify> = [];
	const linkedSkips: Array<VerifySkip> = [];
	// Every concept is located before any is written: one unsupported
	// shape fails the whole batch with the tree untouched.
	for (const concept of selection.candidates) {
		// #534: an alias is never written through: it is passed over, and the file it points to is verified as itself.
		const linked = yield* linkOf(bundle, concept);
		if (linked !== undefined) {
			linkedSkips.push({ id: concept.id, reason: linked });
			continue;
		}
		const plan = yield* prepareVerify(bundle, citedOf, concept, actor, options.at, undefined, options.now);
		if ("refused" in plan) {
			linkedSkips.push({ id: concept.id, reason: plan.refused });
			continue;
		}
		prepared.push({ id: concept.id, conceptPath: concept.path, ...plan });
	}

	const { written, refused } = options.dryRun
		? { written: prepared, refused: [] }
		: yield* writePrepared(options.entry, bundle.root, prepared);

	return {
		bundleRoot: bundle.root,
		by: actor,
		at,
		dryRun: options.dryRun,
		verified: written.map(({ id, conceptPath, fragment, notRecorded }) => ({ id, conceptPath, fragment, notRecorded })),
		// A concept that changed under the load was never considered: say so, rather than leave a batch that looks complete.
		skipped: [
			...selection.skipped,
			...linkedSkips,
			...refused,
			...changedConceptIds(bundle).map((id) => ({ id, reason: "changed-during-read" as const })),
		],
	} satisfies VerifyBatchResult;
});

/**
 * Issue #214: options for {@link runVerifyIds}.
 *
 * @public
 */
export interface VerifyIdsOptions {
	readonly bundleRoot: string;
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
	readonly at: DateTime.Utc;
	/** The clock; absent: no refusal says "later than now". */
	readonly now?: DateTime.Utc;
	readonly dryRun: boolean;
	/** Concept ids, resolved as `runVerify` resolves one (tolerant: leading slash, trailing `.md`). */
	readonly ids: ReadonlyArray<string>;
	/** Also set `status: stable` on every selected concept whose status is `draft`. Default `false`. */
	readonly promote?: boolean;
	/**
	 * Issue #228: also roll each selected concept's existing `stale_after`
	 * forward to `Derivation.staleAfter(at, config)` in the same write, and
	 * overwrite the actor's existing `verified` entry's `at` instead of
	 * appending a duplicate. A concept without `stale_after` gets none added.
	 * Default `false`: plain verify never touches `stale_after`.
	 */
	readonly refreshStaleAfter?: boolean;
	/**
	 * What the person was shown, by concept id: the `source` of the picker row. A concept whose text differs now (its
	 * `status` or `stale_after` alone is enough), or that is gone, is skipped as `changed-since-shown`. An id with no
	 * entry is not compared.
	 */
	readonly shown?: ReadonlyMap<string, string>;
	/**
	 * What the person was shown of the files a concept cites, by concept id: `CitedReview.digests`. A concept that cites a
	 * file with another digest now is skipped as `changed-since-shown`. An id with no entry is not compared.
	 */
	readonly shownCited?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/**
 * Issue #214. Attests an explicit list of concept ids in one all-or-nothing
 * batch. Every id is resolved exactly as {@link runVerify} resolves it, and
 * every concept is located and spliced BEFORE any file is written, so one
 * unknown id, reserved file or unsupported `verified`/`status` shape fails the
 * whole call with the tree untouched. An explicit pick is second-guessed in
 * two ways. A concept whose status is outside `draft | stable | deprecated`
 * (OKF 0.3 5.4) is skipped with the reason `unknown-status` and its raw `status` (#507), even under
 * `promote` (which only promotes a draft); it is never verified or written, and is checked before the next rule.
 * A concept whose `generated.at` is later than `at` is skipped with the reason `not-current`.
 * Drafts, deprecated and already-attested concepts are all attested. `skipped` is in the order the ids were given and
 * the rest are verified; when every id is skipped nothing is written and the call succeeds.
 * Duplicate ids (after normalisation) are written
 * once. With `promote`, a draft's `status` becomes `stable` in the same write.
 *
 * An id with an entry in `shown` is one the person picked from a list (#605), so it never fails the call by being gone:
 * a concept that changed, no longer loads or was removed since is skipped as `changed-since-shown`, before its status or
 * its date is judged, and one whose content cannot be hashed as `content-unhashable`.
 *
 * @public
 */
export const runVerifyIds = Effect.fn("Verify.runVerifyIds")(function* (options: VerifyIdsOptions) {
	yield* guardWrite(options.entry, options.dryRun);
	yield* failIfAtFuture(options.at, options.now);
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const actor = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });
	const at = Schema.encodeSync(Timestamp)(options.at);

	// Whole-second ISO with `Z`, matching how this repo writes `stale_after`.
	const staleAfter =
		options.refreshStaleAfter === true
			? Schema.encodeSync(Timestamp)(
					DateTime.makeUnsafe(
						Math.floor(DateTime.toEpochMillis(Derivation.staleAfter(options.at, options.config)) / 1000) * 1000,
					),
				)
			: undefined;

	// Every id once, in the order given; `skips` is read back in this order, whichever step skipped an id.
	const concepts = new Map<string, LoadedConcept | undefined>();
	const skips = new Map<string, VerifySkip>();
	const skip = (entry: VerifySkip) => skips.set(entry.id, entry);
	const skipRefused = (id: string, refused: VerifySkip["reason"]) =>
		skip({ id, reason: options.shown?.has(id) === true ? sinceShown(refused) : refused });
	for (const rawId of options.ids) {
		const resolved = yield* Effect.result(resolveConcept(bundle, rawId));
		if (Result.isSuccess(resolved)) {
			concepts.set(resolved.success.id, resolved.success.concept);
			continue;
		}
		// The error carries the normalised id, the key of `shown`.
		const { id, reason } = resolved.failure;
		if (options.shown?.has(id) !== true) return yield* resolved.failure;
		concepts.set(id, undefined);
		skip({ id, reason: sinceShown(reason) });
	}

	const citedOf = yield* citedDigests(options.entry, bundle);
	const prepared: Array<{ readonly id: string; readonly conceptPath: string } & PreparedVerify> = [];
	for (const [id, concept] of concepts) {
		if (concept === undefined) continue;
		// #534: an alias is skipped, never written through; the id of the file it points to verifies it.
		const linked = yield* linkOf(bundle, concept);
		if (linked !== undefined) {
			skipRefused(id, linked);
			continue;
		}
		// #605: the person agreed to what they were shown, so this comes before any other rule judges the concept.
		const was = options.shown?.get(id);
		if (was !== undefined) {
			if (concept.document.source !== was) {
				skip({ id, reason: "changed-since-shown" });
				continue;
			}
			// One row that cannot be hashed must not fail the whole list.
			if (Result.isFailure(yield* Trust.contentDigest(concept))) {
				skip({ id, reason: "content-unhashable" });
				continue;
			}
		}
		// An unknown status is never verified here: skip it (#507), before the not-current check, so it is never
		// written. `okfit verify <one id>` still refuses it, through `runVerify`.
		if (Derive.status(concept.frontmatter) === "unknown") {
			skip(unknownStatusSkip(id, concept));
			continue;
		}
		// A concept whose `generated.at` is later than `at` cannot be verified now: skip it, verify the rest.
		const notCurrent = notCurrentDetail(concept, options.at, options.now);
		if (notCurrent !== undefined) {
			skip({ id, reason: "not-current", notCurrent });
			continue;
		}
		const status = options.promote === true && Derive.status(concept.frontmatter) === "draft" ? "stable" : undefined;
		const plan = yield* prepareVerify(bundle, citedOf, concept, actor, options.at, status, options.now, staleAfter);
		if ("refused" in plan) {
			skipRefused(id, plan.refused);
			continue;
		}
		if (citedMoved(options.shownCited?.get(id), plan.resources)) {
			skip({ id, reason: "changed-since-shown" });
			continue;
		}
		prepared.push({ id, conceptPath: concept.path, ...plan });
	}

	const { written, refused } = options.dryRun
		? { written: prepared, refused: [] }
		: yield* writePrepared(options.entry, bundle.root, prepared);
	for (const { id, reason } of refused) skipRefused(id, reason);

	return {
		bundleRoot: bundle.root,
		by: actor,
		at,
		dryRun: options.dryRun,
		verified: written.map(({ id, conceptPath, fragment, notRecorded }) => ({ id, conceptPath, fragment, notRecorded })),
		skipped: [...concepts.keys()].flatMap((id) => skips.get(id) ?? []),
	} satisfies VerifyBatchResult;
});

/**
 * Options for {@link loadPickerCandidates}.
 *
 * @public
 */
export interface PickerCandidatesOptions {
	readonly bundleRoot: string;
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	/** The bundle as its set resolved it: what its cited files are found through. */
	readonly entry: BundleEntry;
	/** The verification time a row's `generated.at` is checked against; absent: `now`. */
	readonly at?: DateTime.Utc;
	/** The instant a left-out row's not-current kind is judged against; absent: the clock. */
	readonly now?: DateTime.Utc;
}

/** The loaders' result: rows a verification at the verification time would count for, and the ids left out. */
interface PickerRows {
	readonly by: string;
	readonly candidates: ReadonlyArray<PickerCandidate>;
	/** The concepts left out because their `generated.at` is later than the verification time, sorted by id. */
	readonly leftOut: ReadonlyArray<VerifySkip>;
}

/** Drops the rows whose concept is not current at `at`, recording each (sorted by id) with its detail in `leftOut`. */
const leaveOutNotCurrent = (
	bundle: LoadedBundle,
	rows: ReadonlyArray<PickerCandidate>,
	at: DateTime.Utc,
	now: DateTime.Utc,
): { readonly candidates: ReadonlyArray<PickerCandidate>; readonly leftOut: ReadonlyArray<VerifySkip> } => {
	const keep: Array<PickerCandidate> = [];
	const leftOut: Array<VerifySkip> = [];
	const byId = new Map<string, LoadedConcept>(bundle.concepts);
	for (const row of rows) {
		const concept = byId.get(row.id);
		const notCurrent = concept === undefined ? undefined : notCurrentDetail(concept, at, now);
		if (notCurrent !== undefined) leftOut.push({ id: row.id, reason: "not-current", notCurrent });
		else keep.push(row);
	}
	return { candidates: keep, leftOut: leftOut.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
};

/** The offered rows as the picker's callers get them: `path` joined onto the bundle root. */
const offeredRows = (bundle: LoadedBundle, rows: ReadonlyArray<PickerCandidate>) =>
	Effect.map(Path.Path, (path) => rows.map((row) => ({ ...row, path: path.join(bundle.root, row.path) })));

/**
 * The interactive verify picker's starting point: loads the bundle, resolves
 * the human actor from git exactly as {@link runVerify} does, and selects the
 * rows that actor may still attest. Reads only; nothing is written.
 *
 * @public
 */
export const loadPickerCandidates = Effect.fn("Verify.loadPickerCandidates")(function* (
	options: PickerCandidatesOptions,
) {
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const by = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });
	const now = options.now ?? (yield* DateTime.now);
	const signals = yield* Trust.signals(bundle, options.config, now);
	const kept = leaveOutNotCurrent(
		bundle,
		selectPickerCandidates(bundle, options.config, by, signals, yield* citedSignals(options.entry, bundle, signals)),
		options.at ?? now,
		now,
	);
	return {
		by,
		candidates: yield* offeredRows(bundle, kept.candidates),
		leftOut: kept.leftOut,
	} satisfies PickerRows;
});

/**
 * Issue #228: as {@link loadPickerCandidates}, but the rows are the concepts
 * stale at `now` (any type, the actor's own attestations included), for
 * `okfit stale --verify` to re-attest and roll forward. Reads only.
 *
 * @public
 */
export const loadStaleCandidates = Effect.fn("Verify.loadStaleCandidates")(function* (
	options: PickerCandidatesOptions & { readonly now: DateTime.Utc },
) {
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	const by = yield* Derivation.verifier({ cwd: options.projectRoot, config: options.config });
	const signals = yield* Trust.signals(bundle, options.config, options.now);
	const items = Derive.staleReport(bundle, options.now);
	const cited = yield* citedSignals(
		options.entry,
		bundle,
		signals,
		items.map(({ id }) => id),
	);
	const kept = leaveOutNotCurrent(
		bundle,
		selectStaleCandidates(bundle, items, by, signals, cited),
		options.at ?? options.now,
		options.now,
	);
	return {
		by,
		candidates: yield* offeredRows(bundle, kept.candidates),
		leftOut: kept.leftOut,
	} satisfies PickerRows;
});

/**
 * What the picker shows of one row: what changed in the concept's own file when it drifted (`own`), and in the files it
 * cites.
 *
 * @public
 */
export interface RowPreview {
	readonly own?: ChangeSince;
	readonly cited: CitedReview;
}

/** How many rows have their previews read at once: each runs git a few times. */
const PREVIEWS_AT_ONCE = 6;

/**
 * The verify picker's diff previews: for each drifted candidate, what changed in its file since its verification was
 * bound ({@link changeSince}), and for each candidate with cited files that changed, the patch of each
 * ({@link citedReview}; only with `entry`). A candidate with no binding is `no-baseline` `unbound` without touching git,
 * and a git failure reading the history is `no-baseline` `not-a-repository`, so a preview never fails the picker. Rows
 * with neither get no entry. Reads only.
 *
 * @public
 */
export const loadPreviews = Effect.fn("Verify.loadPreviews")(function* (
	candidates: ReadonlyArray<PickerCandidate>,
	entry?: BundleEntry,
) {
	const wanted = candidates.filter(({ integrity, cited }) => integrity === "drifted" || cited === "changed");
	if (wanted.length === 0) return new Map() as ReadonlyMap<string, RowPreview>;
	const bundle = entry === undefined ? undefined : yield* Bundle.load({ root: entry.root });
	const review = entry === undefined || bundle === undefined ? undefined : yield* citedReview(entry, bundle);
	const concepts = new Map<string, LoadedConcept>(bundle?.concepts ?? []);
	const previews = yield* Effect.forEach(
		wanted,
		(candidate) =>
			Effect.gen(function* () {
				const concept = concepts.get(candidate.id);
				const cited = review === undefined || concept === undefined ? NO_REVIEW : yield* review(concept);
				const own = candidate.integrity === "drifted" ? { own: yield* ownChange(candidate) } : {};
				return [candidate.id, { ...own, cited }] as const;
			}),
		{ concurrency: PREVIEWS_AT_ONCE },
	);
	return new Map(previews) as ReadonlyMap<string, RowPreview>;
});

const ownChange = (candidate: PickerCandidate) => {
	const unreadable: ChangeSince = { _tag: "no-baseline", reason: "not-a-repository" };
	const at = candidate.boundAt === null ? Option.none() : DateTime.make(candidate.boundAt);
	if (Option.isNone(at)) return Effect.succeed<ChangeSince>({ _tag: "no-baseline", reason: "unbound" });
	return changeSince({ file: candidate.path, at: DateTime.toUtc(at.value) }).pipe(
		// A repository whose own git config okfit will not run git under has no readable history either.
		Effect.catchTags({
			GitCommandError: () => Effect.succeed(unreadable),
			RepositoryConfigRefusedError: () => Effect.succeed(unreadable),
		}),
	);
};
