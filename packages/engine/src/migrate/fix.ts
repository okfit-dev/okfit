import { AtomicFile } from "@effected/files";
import { FrontmatterSource, MarkdownEdit } from "@effected/markdown";
import type { LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { OkfVersion } from "@okfit/core";
import { Trust } from "@okfit/profiles";
import type { DateTime, FileSystem, PlatformError } from "effect";
import { Effect, Option, Path, Result } from "effect";
import type { Digest } from "effect/crypto";
import { changedFiles } from "../changedDuringLoad.js";
import { guardWrite } from "../config/access.js";
import type { BundleEntry } from "../config/set.js";
import { classifyLink } from "../confinement.js";
import { rerecordBodyDigest } from "../edits/bodyDigest.js";
import type { BundleReadOnlyError } from "../errors.js";
import { MigrationWriteError } from "../errors.js";
import type { ReferenceSource } from "../move/references.js";
import { readMarkdownSources } from "../move/sources.js";
import { keyRenamesFor, legacyIntegrity } from "../sync/legacyKeys.js";
import { detectNewline, documentNewline, locateTopLevelScalar, stripBom } from "../verify/locate.js";
import { quoteLike } from "../verify/splice.js";
import type { MigrationCode, MigrationFinding, MigrationFixKind } from "./findings.js";
import { ROOT_INDEX, migrationFindings, rootIndexUnclosed } from "./findings.js";

/**
 * What to fix and how far. `files` are bundle-relative paths already resolved by the caller (absent: the whole
 * bundle); `only` narrows by fix kind (absent: both kinds).
 *
 * @public
 */
export interface MigrationFixOptions {
	readonly bundle: LoadedBundle;
	readonly config: OkfitConfig;
	readonly target: string;
	readonly files?: ReadonlyArray<string>;
	readonly only?: ReadonlyArray<MigrationFixKind>;
	readonly now: DateTime.Utc;
}

/**
 * What {@link applyMigrationFixes} takes: the plan's options, whether to write, and the bundle written into.
 *
 * @public
 */
export interface ApplyMigrationFixesOptions extends MigrationFixOptions {
	readonly dryRun: boolean;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
}

/**
 * The fixes {@link planMigrationFixes} would write. `edits` holds each changed file's bundle-relative path, its full
 * new text and the fix kinds applied (one entry per fixed finding); `refused` lists a finding whose fix was not
 * planned, with the reason (including a selected reference the plan could not locate); `drifts` lists the sorted ids
 * whose human integrity was `current` and whose authored content changes, and the ids whose recorded
 * `x-okfit-integrity.generated.body` went stale because the `integrity` block has a layout the plan will not edit (never
 * repaired, only listed).
 *
 * @public
 */
export interface MigrationFixPlan {
	readonly edits: ReadonlyArray<{
		readonly path: string;
		readonly text: string;
		/** The file's text, a leading BOM dropped, that `text` was built from; the write refuses a file that differs. */
		readonly before: string;
		readonly fixes: ReadonlyArray<MigrationFixKind>;
	}>;
	readonly refused: ReadonlyArray<{
		readonly file: string;
		readonly code: MigrationCode;
		readonly reason: string;
	}>;
	readonly drifts: ReadonlyArray<string>;
}

/** The reason a file's links-out refusal carries. */
const linksOut = (file: string) => `${file} links out of the bundle, so it is not written`;

/** The reason a file that changed under a confined read is not read: it is neither a link now nor the file it was. */
const changedWhileRead = (file: string) => `${file} changed while it was read; try again`;

/**
 * Read a bundle file under the write's own confinement (`AtomicFile.readText` with `confineTo`: a link at the file or
 * above it is refused, checked again after the read), keeping a leading BOM in `text`. A refusal is an answer, sorted
 * by asking {@link linkVerdict} what stands at the path now: a link that leaves the bundle (or dangles) is `escaped`,
 * so the file is neither read nor written; a link that stays inside is named as such and is not `escaped`; no link
 * any more means the file changed under the read (a link swapped in and out again, or the file vanished), reported as
 * such and not `escaped`. For the root index and the BOM probe on a file already loaded, these answers are defensive
 * guards: a check just before this read passed, so they are reachable only through a race.
 */
const readKeepingBom = (root: string, file: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		return yield* AtomicFile.readText(path.join(root, file), { confineTo: root });
	}).pipe(
		Effect.catchTag("AtomicFileReadError", (error) =>
			error.isConfinementRefusal
				? linkVerdict(root, file).pipe(
						Effect.map((verdict) =>
							verdict === undefined
								? ({ reason: changedWhileRead(file), escaped: false } as const)
								: verdict.escapes
									? ({ reason: linksOut(file), escaped: true } as const)
									: ({ reason: aliasReason(file, verdict.inside), escaped: false } as const),
						),
						Effect.orElseSucceed(() => ({ reason: changedWhileRead(file), escaped: false }) as const),
					)
				: Effect.fail(error.cause),
		),
	);

/**
 * What the kit's write rule says about `file` under `root`, asked as data before the write: `undefined` when the write
 * would be confined, `{ escapes: true }` for a link whose full real location leaves the root or cannot be resolved, and
 * otherwise `{ escapes: false, inside }` with the root-relative real location. `checkConfined` decides whether the write
 * is refused and {@link classifyLink} sorts the refusal by the file's whole real path, so a link to a directory that
 * holds a link out is a link out, not an alias.
 */
const linkVerdict = (root: string, file: string) =>
	classifyLink(root, file).pipe(
		Effect.map((classified) =>
			classified._tag === "Confined"
				? undefined
				: classified._tag === "Outside"
					? ({ escapes: true } as const)
					: ({ escapes: false, inside: classified.inside } as const),
		),
	);

/** The reason a file that is, or sits under, a link to `inside` (root-relative, in the bundle) is not written. */
const aliasReason = (file: string, inside: string) =>
	`${file} is a link to ${inside}, so it is not written; fix the file it points to`;

/**
 * The reason a file is not written because it is, or sits under, a link that stays inside the bundle. Nothing is ever
 * written through a link, even one that stays in the bundle: a link loads as its own concept and its links resolve from
 * the link's directory, so a rewrite through it would change what the target's links mean. A link that leaves the
 * bundle has its own refusal (`linksOut`), reported by the confined read, so it is `undefined` here.
 */
const linkedReason = (root: string, file: string) =>
	linkVerdict(root, file).pipe(
		Effect.map((verdict) => (verdict === undefined || verdict.escapes ? undefined : aliasReason(file, verdict.inside))),
		Effect.orElseSucceed(() => undefined),
	);

interface Refusal {
	file: string;
	code: MigrationCode;
	reason: string;
}

/** The first line of a parser message, trimmed and capped, so a refusal reason stays one short line. */
const shortDetail = (message: string): string => {
	const first = (message.split("\n")[0] ?? "").trim().replace(/[.;]+$/, "");
	return first.length > 80 ? `${first.slice(0, 77)}...` : first;
};

/** Splice the declaration into the root index's real text, or say why it cannot be done in place. */
const declareVersion = Effect.fn("Migrate.declareVersion")(function* (source: string, target: string) {
	const { text, bom } = stripBom(source);
	const split = FrontmatterSource.split(text).frontmatter;
	if (split === undefined) {
		// A first line of `---` plus spaces or tabs is a fence the splitter rejects: prepending a block would leave two
		// declarations in one file, so leave it to the author.
		if (/^---[ \t]+(?:\r?\n|$)/.test(text)) {
			return { reason: 'the opening fence is not exactly "---"; fix it by hand' };
		}
		const newline = detectNewline(text);
		return { text: `${bom}---${newline}okf_version: "${target}"${newline}---${newline}${text}` };
	}
	const newline = documentNewline(text);
	const located = yield* locateTopLevelScalar(text, "okf_version");
	if (located._tag === "replaceScalar") {
		// A plain scalar is written double-quoted; a quoted one keeps its quote style.
		const content = quoteLike(located.quote === "plain" ? "double-quoted" : located.quote, target);
		const edit = MarkdownEdit.make({ offset: located.start, length: located.end - located.start, content });
		return { text: bom + MarkdownEdit.applyAll(text, [edit]) };
	}
	const absent =
		located._tag === "insertAfterKey" ||
		located.shape === "no-anchor-key" ||
		(located.shape === "not-a-mapping" && split.value.trim() === "");
	if (!absent) return { reason: `okf_version cannot be edited in place (${located.shape}); edit it by hand` };
	const at = 3 + newline.length;
	const edit = MarkdownEdit.make({ offset: at, length: 0, content: `okf_version: "${target}"${newline}` });
	return { text: bom + MarkdownEdit.applyAll(text, [edit]) };
});

/**
 * Plan the two safe fixes (OKF 0.3 §6.2, §8.1): root a reference that resolves only through the v0.2 root fallback
 * (inserting `/` before its path part and changing nothing else), and declare `okf_version`. Writes nothing. The
 * version fix is refused, with its reason, while any root-only reference elsewhere in the bundle is not fixed by this
 * same plan (R41), so a narrowed run never flips a bundle to a version under which its links break. It is also refused
 * while any `computation-locator` warning stands (an Attested Computation the target would read as having no
 * computation, §10.3), wherever it is and whatever `files`/`only` select, and while a Markdown file's links could not be
 * scanned (unclosed or unparseable frontmatter). Each cause gets its own refusal. A root-only link in a non-concept
 * Markdown file (an index, a log, a typeless file) is rooted like a concept's, with no integrity re-record. For an edited
 * concept whose recorded `x-okfit-integrity.generated.body` equalled its body digest before the edit, the plan re-records
 * that one digest (a link repair, OKF 0.3 §5.2; R44); it never writes `generated.at`, `verified` or
 * `x-okfit-integrity.verified`.
 *
 * A root index whose frontmatter opens with `---` but never closes is refused with its own reason, before the file is
 * read (a version splice has no closing fence to anchor on). One that does not parse (`frontmatter-unparseable`, or a
 * YAML error found when the version is spliced in) is refused with a reason of its own; both are fixed by hand. The version finding carries its `okf-version` fix for an unclosed root index so this refusal
 * is reachable (#482); with no root `index.md` at all it carries none (R42).
 *
 * A file that is itself a symbolic link, or sits under a linked directory, even one that stays inside the bundle, is
 * refused with `"<file> is a link to <target>, so it is not written; fix the file it points to"`: nothing is ever
 * written through a link, so a rewrite never changes what the target's links mean (a link loads as its own concept and
 * its links resolve from the link's directory). A refused link with a root-only reference holds the version fix like any
 * unfixed reference. A file that leaves the bundle through a symbolic link (at the file or at a directory above it,
 * including a link added after the load) is refused with `"<file> links out of the bundle, so it is not written"` and
 * never planned, so a dry run reports it (OKF 0.3 section 3.2). Every Markdown file is read confined, so a link out is
 * never followed. Writes are checked again right before each one, and each write is confined to the bundle root; that
 * narrows the window for a link swapped in after the plan to the instant between the write's last check and its
 * rename, and does not close it.
 *
 * A refusal for lost computations also names the way out that is the author's: setting `okf_version` in `index.md` by
 * hand, after which the lint `computation-missing` reports each prose-only section. This plan never makes that edit.
 *
 * It reads files itself rather than trusting `LoadedBundle` alone: every non-concept Markdown file (indexes, logs and
 * typeless files, through `readMarkdownSources`) so their links are scanned, and the root `index.md` (only when the
 * version fix is planned), because `LoadedBundle` keeps only the frontmatter value of an index and the fix must locate
 * `okf_version` in the real text, BOM and CRLF included. So it requires the file system as well as `Digest`.
 *
 * @public
 */
export const planMigrationFixes = Effect.fn("Migrate.plan")(function* (
	options: MigrationFixOptions,
): Effect.fn.Return<MigrationFixPlan, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path | Digest.Digest> {
	const { bundle, config, target, files, only, now } = options;
	const { sources, unreadable, escaped } = yield* readMarkdownSources(bundle, { reserved: true });
	const all = migrationFindings(bundle, config, target, sources, escaped);
	const selected = all.filter(
		(finding): finding is MigrationFinding & { readonly fix: MigrationFixKind } =>
			finding.fix !== undefined &&
			(files === undefined || files.includes(finding.file)) &&
			(only === undefined || only.includes(finding.fix)),
	);
	// A file that changed under the load is missing from the bundle: its root-only references are unseen, so the plan
	// may be incomplete, and declaring a version over them is what the R41 refusal exists to prevent. Plan nothing.
	const changed = changedFiles(bundle);
	if (changed.length > 0) {
		return {
			edits: [],
			refused: selected.map((finding) => ({
				file: finding.file,
				code: finding.code,
				reason: `a file changed while the bundle was being read (${changed.join(", ")}), so this plan may be incomplete; run it again`,
			})),
			drifts: [],
		};
	}
	const pathFixes = selected.filter((finding) => finding.fix === "root-relative-path");
	const allPathFindings = all.filter((finding) => finding.code === "root-relative-path").length;

	const edits: Array<{ path: string; text: string; before: string; fixes: Array<MigrationFixKind> }> = [];
	const refused: Array<Refusal> = [];
	// Files that leave the bundle through a link: never read as sources, never written.
	const escapedFiles = new Set<string>(escaped);
	const drifts = new Set<string>();
	// Findings this plan actually turns into an insert; a selected finding it cannot locate is refused, never counted.
	let fixed = 0;

	// Computed once: a concept still carrying okfit's pre-namespace integrity block is never edited here.
	const renames = keyRenamesFor(config);

	const byFile = new Map<string, Array<MigrationFinding & { readonly fix: MigrationFixKind }>>();
	for (const finding of pathFixes) byFile.set(finding.file, [...(byFile.get(finding.file) ?? []), finding]);
	for (const [file, found] of byFile) {
		const concept: LoadedConcept | undefined = [...bundle.concepts.values()].find((c) => c.path === file);
		const other = concept === undefined ? sources.find((candidate) => candidate.path === file) : undefined;
		const refuse = (finding: MigrationFinding, reason: string) =>
			refused.push({ file: finding.file, code: finding.code, reason });
		if (concept === undefined && other === undefined) {
			for (const finding of found) refuse(finding, "the concept is not loaded, so the reference cannot be rewritten");
			continue;
		}
		if (concept !== undefined && legacyIntegrity(concept, renames) !== undefined) {
			// An edit would leave the old block's body digest stale, and the next sync would read that as an authored
			// change and re-stamp the concept; the key rename has to come first.
			for (const finding of found) {
				refuse(
					finding,
					"the concept still uses okfit's old key names, so its recorded digest cannot be kept current; run `okfit sync` first, then fix again",
				);
			}
			continue;
		}
		// Nothing is written through a link, even one that stays in the bundle (it loads as its own concept, and its
		// links resolve from the link's directory); the finding stays unfixed, so it holds the version fix too.
		const linked = yield* linkedReason(bundle.root, file);
		if (linked !== undefined) {
			for (const finding of found) refuse(finding, linked);
			continue;
		}
		const document = (concept ?? (other as ReferenceSource)).document;
		const source = document.source;
		const inserts: Array<MarkdownEdit> = [];
		const applied: Array<MigrationFixKind> = [];
		for (const finding of found) {
			if (finding.range === undefined) {
				refuse(finding, "the reference has no located range, so it cannot be rewritten");
				continue;
			}
			// The range covers the raw value; the path part starts after any leading whitespace.
			const raw = source.slice(finding.range.offset, finding.range.offset + finding.range.length);
			const offset = finding.range.offset + (raw.length - raw.trimStart().length);
			inserts.push(MarkdownEdit.make({ offset, length: 0, content: "/" }));
			applied.push(finding.fix);
		}
		if (inserts.length === 0) continue;
		// The loader reads through `readFileString`, which drops a leading BOM; give it back on write. The read is
		// confined, so a link swapped in since the check is refused rather than followed. The refusal below is a defensive
		// guard only: this file was just read confined as a source, so it is reachable only through a race.
		const onDisk = yield* readKeepingBom(bundle.root, file);
		if ("reason" in onDisk) {
			if (onDisk.escaped) escapedFiles.add(file);
			for (const finding of found) refuse(finding, onDisk.reason);
			continue;
		}
		const bom = onDisk.bom ? "\uFEFF" : "";
		fixed += inserts.length;
		let text = MarkdownEdit.applyAll(source, inserts);
		if (concept !== undefined) {
			const kept = yield* rerecordBodyDigest({
				recorded: concept.frontmatter.integrity?.generated?.body,
				before: source,
				after: text,
			});
			text = kept.text;
			// Never forge a digest: the body changed and the record is left stale, so list the concept.
			if (kept.outcome === "unrecordable") drifts.add(concept.path.slice(0, -3));
		}
		if (!text.startsWith("\uFEFF")) text = bom + text;
		edits.push({ path: file, text, before: source, fixes: applied });
		if (concept !== undefined) {
			const signal = yield* Trust.signal(concept, config, now);
			if (signal.integrity === "current") drifts.add(concept.path.slice(0, -3));
		}
	}
	const remaining = allPathFindings - fixed;

	const version = selected.find((finding) => finding.fix === "okf-version");
	if (version !== undefined) {
		const refuseVersion = (reason: string) => refused.push({ file: version.file, code: version.code, reason });
		// A computation the target would not read stays lost once the version is declared, and the locator finding
		// stops being reported then, so the version waits for the author: wherever the concept is, whatever is selected.
		const lost = [
			...new Set(
				all
					.filter((finding) => finding.code === "computation-locator" && finding.severity === "warning")
					.map((finding) => finding.file),
			),
		].sort();
		// Each cause refuses on its own, so one run names every reason the version cannot be declared yet.
		// An unclosed root index has no closing fence to splice before, so it gets its own reason instead of the generic one.
		const unclosedRoot = rootIndexUnclosed(bundle);
		const unreadableHere = unclosedRoot ? unreadable.filter((file) => file !== ROOT_INDEX) : unreadable;
		const causes = [
			remaining > 0
				? `${remaining} reference(s) still resolve only from the bundle root; fix them first or run without --only/targets`
				: undefined,
			lost.length > 0
				? `${lost.length} Attested Computation(s) would have no computation under OKF ${target} (§10.3): ${lost.join(", ")}; put each computation in a fenced block or set computation, then fix again. To keep a prose-only Computation section anyway, set okf_version: "${target}" in index.md by hand; the lint computation-missing then reports each one`
				: undefined,
			// A Markdown file whose links could not be scanned may hold a root-only link the report never saw.
			unreadableHere.length > 0
				? `${unreadableHere.length} Markdown file(s) could not be read to check their links (unclosed or unparseable frontmatter): ${unreadableHere.join(", ")}; fix them first`
				: undefined,
			escapedFiles.size > 0
				? `${escapedFiles.size} Markdown file(s) link out of the bundle, so they are neither read nor written, and any reference in them is unchecked: ${[...escapedFiles].sort().join(", ")}; the version is not declared while a link leaves the bundle`
				: undefined,
			unclosedRoot
				? "the root index frontmatter opens with --- but never closes; add the closing --- by hand, then fix again"
				: undefined,
		].filter((cause) => cause !== undefined);
		for (const cause of causes) refuseVersion(cause);
		if (causes.length === 0) {
			const rootLinked = yield* linkedReason(bundle.root, ROOT_INDEX);
			// A frontmatter the loader already could not read (malformed YAML, a duplicate key) is never edited: a splice
			// would leave a file that still does not parse.
			const loadError = bundle.diagnostics.find((d) => d.file === ROOT_INDEX && d.code === "frontmatter-unparseable");
			const unparseable = (detail: string) =>
				`the root index frontmatter does not parse (${shortDetail(detail)}); fix it by hand`;
			if (loadError !== undefined) {
				refuseVersion(unparseable(loadError.message));
			} else if (rootLinked !== undefined) {
				refuseVersion(rootLinked);
			} else {
				// Read confined and keep the BOM: `readFileString` may drop it, and the write must give it back.
				const root = yield* readKeepingBom(bundle.root, ROOT_INDEX);
				const declared =
					"reason" in root
						? root
						: yield* declareVersion(root.text, target).pipe(
								Effect.map((made) => ({ ...made, before: stripBom(root.text).text })),
								Effect.catchTag("YamlParseError", (error) => Effect.succeed({ reason: unparseable(error.message) })),
							);
				if ("reason" in declared) refuseVersion(declared.reason);
				else edits.push({ path: ROOT_INDEX, text: declared.text, before: declared.before, fixes: ["okf-version"] });
			}
		}
	}

	// A narrowed run (no version fix selected) has no aggregated cause to name an escaped file, so report each one: it
	// is neither read nor written, and a reference in it is unchecked.
	if (version === undefined) {
		for (const file of [...escapedFiles].sort()) {
			if (files !== undefined && !files.includes(file)) continue;
			if (refused.some((entry) => entry.file === file)) continue;
			refused.push({
				file,
				code: "markdown-links-out",
				reason: `${linksOut(file)}, and any reference in it is unchecked`,
			});
		}
	}

	edits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { edits, refused, drifts: [...drifts].sort() };
});

/**
 * Write a plan: each edit is checked again right before its atomic write, which is confined to the bundle root
 * (`AtomicFile.write` with `confineTo`: a link at the file or at a directory below the root is refused, checked again
 * before the temp is opened and just before the rename; a refusal there joins `refused` like the check's). A file
 * that is now a link or under one (`"<file> is a link to <target>, so it is not written; ..."`), that now leaves the bundle through a link, or whose text is no longer the text the edit was built from (it was edited
 * since the bundle loaded: writing would silently discard that edit), is not written, joins `refused`
 * (`"<file> links out of the bundle, so it is not written"`, or a changed-since reason) and drops out of `edits` and
 * `drifts`. Together they close a link present at the check or swapped in before the write's last check; they do not
 * close a link swapped in between that last check and the rename call itself, because the file system names files by
 * path with no directory handle. `dryRun` returns the plan unchanged and writes nothing.
 *
 * A file-system failure during the write phase fails with {@link MigrationWriteError}, naming the files already
 * written: nothing is rolled back, so the caller must be able to say what landed.
 *
 * @internal
 */
export const writeMigrationPlan = Effect.fn("Migrate.writePlan")(function* (
	bundle: LoadedBundle,
	plan: MigrationFixPlan,
	dryRun: boolean,
): Effect.fn.Return<MigrationFixPlan, MigrationWriteError, FileSystem.FileSystem | Path.Path> {
	if (dryRun) return plan;
	const path = yield* Path.Path;
	const written: Array<MigrationFixPlan["edits"][number]> = [];
	const refused = [...plan.refused];
	const unwritten = new Set<string>();
	const failed = (file: string) => (cause: PlatformError.PlatformError) =>
		new MigrationWriteError({ written: written.map((edit) => edit.path).sort(), file, reason: cause.message });
	const codeOf = (edit: MigrationFixPlan["edits"][number]): MigrationCode =>
		edit.fixes.includes("okf-version")
			? Option.isNone(OkfVersion.declared(bundle))
				? "okf-version-undeclared"
				: "okf-version-older"
			: "root-relative-path";
	/** Why this edit must not be written now, or `undefined` when it may be. */
	const withheld = (edit: MigrationFixPlan["edits"][number]) =>
		Effect.gen(function* () {
			// The load diagnostic answers first; the kit's write rule decides every other case, a link that appeared after
			// the load included. A link that leaves the bundle, or dangles, is `linksOut`; one that stays is named.
			if (bundle.diagnostics.some((entry) => entry.code === "symlink-escape" && entry.file === edit.path)) {
				return linksOut(edit.path);
			}
			const verdict = yield* linkVerdict(bundle.root, edit.path);
			if (verdict?.escapes === true) return linksOut(edit.path);
			if (verdict !== undefined) return aliasReason(edit.path, verdict.inside);
			const current = yield* readKeepingBom(bundle.root, edit.path);
			if ("reason" in current) return current.reason;
			// A file already holding the intended text (a link inside the bundle names it twice) is not a lost update.
			const now = stripBom(current.text).text;
			return now === edit.before || now === stripBom(edit.text).text
				? undefined
				: `${edit.path} changed after the plan was made, so it is not written; run it again`;
		}).pipe(Effect.mapError(failed(edit.path)));
	/**
	 * Write one edit confined to the bundle root. A confinement refusal (a link at the file or above it, found by the
	 * kit's own checks) is an answer: it comes back as the reason the edit was not written, never a failure. Any other
	 * failure is a {@link MigrationWriteError}.
	 */
	const write = (edit: MigrationFixPlan["edits"][number]) =>
		Effect.gen(function* () {
			const outcome = yield* AtomicFile.write(path.join(bundle.root, edit.path), edit.text, {
				confineTo: bundle.root,
			}).pipe(Effect.result);
			if (Result.isSuccess(outcome)) {
				written.push(edit);
				return undefined;
			}
			const { cause } = outcome.failure;
			if (outcome.failure.isConfinementRefusal) {
				// The same answers the check before the write gives; when the link is already gone again, say so.
				return (
					(yield* withheld(edit)) ?? `${edit.path} was a link while it was written, so it is not written; run it again`
				);
			}
			return yield* Effect.fail(failed(edit.path)(cause));
		});
	const refuse = (edit: MigrationFixPlan["edits"][number], reason: string) => {
		refused.push({ file: edit.path, code: codeOf(edit), reason });
		unwritten.add(edit.path.slice(0, -3));
	};
	// The version edit goes last and only if every other edit was written: a refused path fix leaves a root-relative
	// reference unfixed, and the plan-time rule is that the version waits while one stands.
	const versionEdits = plan.edits.filter((edit) => edit.fixes.includes("okf-version"));
	const pathEdits = plan.edits.filter((edit) => !edit.fixes.includes("okf-version"));
	let refusedAtWrite = 0;
	for (const edit of pathEdits) {
		const reason = yield* withheld(edit);
		if (reason !== undefined) {
			refuse(edit, reason);
			refusedAtWrite += 1;
			continue;
		}
		const refusedWrite = yield* write(edit);
		if (refusedWrite !== undefined) {
			refuse(edit, refusedWrite);
			refusedAtWrite += 1;
		}
	}
	for (const edit of versionEdits) {
		if (refusedAtWrite > 0) {
			refused.push({
				file: edit.path,
				code: codeOf(edit),
				reason: `${refusedAtWrite} fix(es) were refused when they were written, so references may still resolve only from the bundle root; the version is not declared; fix them first`,
			});
			continue;
		}
		const reason = yield* withheld(edit);
		if (reason !== undefined) {
			refuse(edit, reason);
			continue;
		}
		const refusedWrite = yield* write(edit);
		if (refusedWrite !== undefined) refuse(edit, refusedWrite);
	}
	written.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { edits: written, refused, drifts: plan.drifts.filter((id) => !unwritten.has(id)) };
});

/**
 * Plan the fixes, then (unless `dryRun`) write every edit with an atomic write, only after the whole plan is built.
 * Each write is preceded by a fresh link check, so the returned plan lists only what was
 * written and puts a file that turned into a link out of the bundle, or changed since the plan, in `refused`. A
 * failure while writing is a {@link MigrationWriteError} naming the files already written. `dryRun` returns the same plan and
 * touches nothing.
 *
 * @public
 */
export const applyMigrationFixes = Effect.fn("Migrate.apply")(function* (
	options: ApplyMigrationFixesOptions,
): Effect.fn.Return<
	MigrationFixPlan,
	PlatformError.PlatformError | MigrationWriteError | BundleReadOnlyError,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> {
	yield* guardWrite(options.entry, options.dryRun);
	const plan = yield* planMigrationFixes(options);
	return yield* writeMigrationPlan(options.bundle, plan, options.dryRun);
});
