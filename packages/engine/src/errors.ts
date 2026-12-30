import { UntrustedText } from "@effected/kit";
import { GENERATED_AT_TOLERANCE_TEXT, INTEGRITY_KEY, changedWhileRead } from "@okfit/core";
import { Runtime, Schema } from "effect";
import { describeConfigCause } from "./config/issues.js";
import { untrustedLine } from "./render/plainLine.js";
import { LEGACY_INTEGRITY_KEY } from "./sync/legacyKeys.js";

/**
 * `--config <path>` named a path that does not exist. Every `ConfigResolver`
 * has a `never` error channel and `explicitPath` absorbs a missing target
 * into `Option.none()`, so a bad `--config` would otherwise fall through to
 * the XDG file silently. The CLI checks it itself before building any layer
 * (K-1, spec 4.1).
 *
 * @public
 */
export class ConfigPathNotFoundError extends Schema.TaggedError<ConfigPathNotFoundError>()("ConfigPathNotFoundError", {
	path: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		return `config path not found: ${this.path}`;
	}
}

/**
 * `okfit init` found one or more of its target paths already present (K-28).
 * Carries the whole conflicting-path list so the renderer prints every one.
 * `paths` are absolute; `renderFailure` relativises them to `cwd` (K-51). Exit 64: a refused request.
 *
 * @public
 */
export class InitOverwriteError extends Schema.TaggedError<InitOverwriteError>()("InitOverwriteError", {
	paths: Schema.Array(Schema.String),
	cwd: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return "refusing to overwrite existing files";
	}
}

/**
 * V-9: `<id>` did not resolve to a verifiable concept. `reason` is
 * `"not-a-concept"` (no such file, or an id that normalises to nothing),
 * `"reserved"` (the id names `index.md` or `log.md`), `"undecodable"`
 * (a file exists but `bundle.diagnostics` names it — `diagnosticCode`
 * carries which), `"changed-during-read"` (the file changed while the bundle was read, so the
 * load left it out: transient, run again), or `"symlinked"` (the concept is, or sits under, a symbolic link: no writer
 * goes through a link, so an alias is never verified or revoked, #534), or `"symlink-escape"` (the same, for a link that
 * leaves the bundle or cannot be resolved: the loader drops it, so it is not a concept, and the message does not send the
 * user to the file it points to), or `"changed-since-shown"` (the person was shown the concept, and its text differs
 * now (its `status` or `stale_after` alone is enough), a file it cites does, or it is gone, so a verification would not cover what they agreed to, #605). `root` is the absolute bundle root, kept OFF `message`
 * so K-51's relativisation rule has nothing to apply to and the human
 * line and the JSON envelope's `message` are identical.
 *
 * @public
 */
export class VerifyConceptNotFoundError extends Schema.TaggedError<VerifyConceptNotFoundError>()(
	"VerifyConceptNotFoundError",
	{
		id: Schema.String,
		root: Schema.String,
		reason: Schema.Literals([
			"not-a-concept",
			"reserved",
			"undecodable",
			"changed-during-read",
			"symlinked",
			"symlink-escape",
			"changed-since-shown",
		]),
		diagnosticCode: Schema.optionalKey(Schema.String),
	},
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		if (this.reason === "changed-during-read") return changedWhileRead(`${this.id}.md`);
		if (this.reason === "symlinked") return symlinkedMessage(this.id);
		if (this.reason === "symlink-escape") return symlinkEscapeMessage(this.id);
		if (this.reason === "changed-since-shown") {
			return `"${this.id}" changed or was removed since it was shown, or code it cites did, so nothing was written; run okfit verify again`;
		}
		const detail = this.diagnosticCode === undefined ? this.reason : `${this.reason}: ${this.diagnosticCode}`;
		return `no concept "${this.id}" in this bundle (${detail})`;
	}
}

/**
 * The one sentence a `symlinked` refusal of a concept `id` gives, for verify and `sync --publication`: okfit never writes
 * through a link, so the caller names the file the link points to.
 *
 * @internal
 */
export const symlinkedMessage = (id: string): string =>
	`"${id}" is, or sits under, a symbolic link, so okfit never writes through it; name the file it points to`;

/**
 * The one sentence a `symlink-escape` refusal of a concept `id` gives: the link leaves the bundle (or cannot be
 * resolved), so okfit neither reads nor writes through it, and there is no file inside the bundle to name instead.
 *
 * @internal
 */
export const symlinkEscapeMessage = (id: string): string =>
	`"${id}" is, or sits under, a symbolic link that leaves the bundle, so okfit never reads or writes through it`;

/**
 * V-14: fail closed on a `verified` (or, under `--stable`/`--draft`, `status`)
 * shape the classifier does not name; `key` says which, omitted meaning `verified`.
 * `shape` is one of `"alias"`, `"merge-key"`, `"scalar"`, `"empty"` (and,
 * defensively, `"no-frontmatter"` or `"not-a-mapping"`, neither reachable
 * for a concept that reached `bundle.concepts`). The file is never opened
 * for writing when this is raised.
 *
 * @public
 */
export class VerifyUnsupportedFrontmatterError extends Schema.TaggedError<VerifyUnsupportedFrontmatterError>()(
	"VerifyUnsupportedFrontmatterError",
	{
		id: Schema.String,
		shape: Schema.String,
		key: Schema.optionalKey(Schema.Literals(["verified", "status", "stale_after", INTEGRITY_KEY])),
	},
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		if (this.shape === "legacy-key") {
			return `"${this.id}" still carries okfit's old \`${LEGACY_INTEGRITY_KEY}\` block; run okfit sync to rename it to \`${INTEGRITY_KEY}\`, then verify again`;
		}
		return `"${this.id}"'s ${this.key ?? "verified"} value is a shape okfit verify cannot edit (${this.shape}); edit it by hand`;
	}
}

/**
 * `okfit verify` cannot bind a verification to a concept whose content cannot be
 * hashed: a frontmatter value holds an unpaired surrogate (a YAML `"\\uD800"`
 * escape), which the content digest's canonical JSON refuses (okfit#327). Nothing
 * was written. Exit 64, like the other verify refusals.
 *
 * @public
 */
export class VerifyContentUnhashableError extends Schema.TaggedError<VerifyContentUnhashableError>()(
	"VerifyContentUnhashableError",
	{
		id: Schema.String,
		path: Schema.Array(Schema.Union([Schema.String, Schema.Number])),
		detail: Schema.String,
	},
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		const where = this.path.length === 0 ? "its frontmatter" : this.path.join(".");
		return `"${this.id}" cannot be verified: ${where} cannot be hashed (${this.detail}); fix the value, then re-run okfit verify`;
	}
}

/**
 * OKF 0.3 §5.4: a `status` outside `draft | stable | deprecated` is not stable, so `okfit verify`
 * refuses to attest the concept. `status` is the value as written (`Derive.rawStatus`, so `5` reads
 * `"5"`). Passing `--stable` or `--draft` is the fix, because that write replaces the status. Exit 64,
 * like the other verify refusals.
 *
 * @public
 */
export class VerifyStatusUnknownError extends Schema.TaggedError<VerifyStatusUnknownError>()(
	"VerifyStatusUnknownError",
	{ id: Schema.String, status: Schema.String },
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `"${this.id}" has status "${this.status}", which is not draft, stable or deprecated; fix the status (or pass --stable or --draft) before verifying`;
	}
}

/**
 * OKF 0.3 §5.3: a verification made before the concept's last change (`generated.at`) does not count, so
 * `okfit verify` refuses to write one, whether `at` came from `--at` or the clock is behind a `generated.at`
 * in the future (ruling R33). `at` and `generatedAt` are the encoded instants. `kind` says how the stamp relates
 * to now when now is known: `"blocked"` (more than the tolerance later, and a verification dated between now and the
 * stamp, `blockedBy`, would start to count if sync re-stamped it, so sync skips it and a human must correct the stamp
 * or that verification), `"future"` (more than the tolerance later, which `okfit sync` re-stamps once any change to the body is committed) or
 * `"near-future"` (later, but within the tolerance, so only the clock or waiting helps); absent when `generatedAt`
 * is not later than now, so only the verification time is to blame (verify at or after it, or omit `--at`).
 * Exit 64, like the other verify refusals. A batch, an id list and the pickers skip such a concept instead of failing.
 *
 * @public
 */
export class VerifyNotCurrentError extends Schema.TaggedError<VerifyNotCurrentError>()("VerifyNotCurrentError", {
	id: Schema.String,
	at: Schema.String,
	generatedAt: Schema.String,
	kind: Schema.optionalKey(Schema.Literals(["blocked", "future", "near-future"])),
	blockedBy: Schema.optionalKey(Schema.String),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		switch (this.kind) {
			case "blocked":
				return `"${this.id}" has generated.at ${this.generatedAt}, which is later than now, so no verification made now would count (OKF 0.3 §5.3). okfit sync will not re-stamp it, because the verification dated ${this.blockedBy} would then count without a re-verification; a human must correct generated.at or that verification`;
			case "future":
				return `"${this.id}" has generated.at ${this.generatedAt}, which is more than ${GENERATED_AT_TOLERANCE_TEXT} later than now, so no verification made now would count (OKF 0.3 §5.3). Run okfit sync, which re-stamps it to now (commit any edits to it first), then verify again`;
			case "near-future":
				return `"${this.id}" has generated.at ${this.generatedAt}, which is later than now by less than ${GENERATED_AT_TOLERANCE_TEXT}, so no verification made now would count yet (OKF 0.3 §5.3). Check the clock, or verify again at or after ${this.generatedAt}`;
			default:
				return `"${this.id}" was last changed at ${this.generatedAt}, after the verification time ${this.at}; a verification before the last change does not count (OKF 0.3 §5.3). Verify at or after ${this.generatedAt}, or omit --at to verify now`;
		}
	}
}

/**
 * `okfit verify --revoke` found no `verified` entry by the resolved actor on
 * the concept, so there is nothing to remove. Exit 64, like the other verify
 * refusals.
 *
 * @public
 */
export class VerifyNothingToRevokeError extends Schema.TaggedError<VerifyNothingToRevokeError>()(
	"VerifyNothingToRevokeError",
	{ id: Schema.String, actor: Schema.String },
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `"${this.id}" has no verified entry by ${this.actor} to revoke`;
	}
}

/**
 * A config file at a known path failed to parse or validate. It wraps `@effected/config-file`'s `ConfigCodecError` and
 * `ConfigValidationError`, whose own `path` is optional, so that every message names the file. `cause` is the original
 * error, preserved structurally, never stringified early.
 *
 * @public
 */
export class ConfigMalformedError extends Schema.TaggedError<ConfigMalformedError>()("ConfigMalformedError", {
	path: Schema.String,
	cause: Schema.Defect(),
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		return `malformed config ${this.path}: ${describeConfigCause(this.cause)}`;
	}
}

/**
 * `applySyncPlan` found a file its plan would write changed since `planSync`
 * read it, so applying the plan would overwrite an edit the plan never showed.
 * Nothing was written. `paths` are the changed targets (absolute); re-run sync.
 *
 * @public
 */
export class SyncPlanStaleError extends Schema.TaggedError<SyncPlanStaleError>()("SyncPlanStaleError", {
	paths: Schema.Array(Schema.String),
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		return `changed since the sync plan was made: ${this.paths.join(", ")}; nothing was written, re-run sync`;
	}
}

/**
 * `okfit sync --publication` runs nothing else, so combining it with a mode
 * or selection flag (`--only`, `--staged`, `--since`) is a usage error. Exit 64.
 *
 * @public
 */
export class SyncPublicationConflictError extends Schema.TaggedError<SyncPublicationConflictError>()(
	"SyncPublicationConflictError",
	{ flags: Schema.Array(Schema.String) },
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `--publication restamps one Publication and runs nothing else; it cannot combine with ${this.flags.join(", ")}`;
	}
}

/**
 * Issue #138: `okfit verify`'s selection was contradictory or empty. Exit 64: a usage error.
 *
 * `at-future` is an `--at` more than `GENERATED_AT_TOLERANCE` later than now (#503) and `at-malformed` an `--at` that is not a
 * timestamp (#513); for both, `detail` is the value. `at-malformed` quotes it in double quotes exactly as given (so an empty value reads `""`), and a front end that
 * prints it to a terminal puts it on one line itself.
 *
 * `status-and-batch` is `--stable` or `--draft` given with `--all`/`--type` or with no target (refused before config is
 * read); `status-needs-one-concept` is the same flags with targets that resolved to more than one concept, where
 * `detail` is the resolved count as a decimal string.
 *
 * @public
 */
export class VerifySelectionError extends Schema.TaggedError<VerifySelectionError>()("VerifySelectionError", {
	reason: Schema.Literals([
		"no-selection",
		"targets-and-batch",
		"unknown-type",
		"status-conflict",
		"status-and-batch",
		"status-needs-one-concept",
		"dry-run-needs-verify",
		"revoke-needs-id",
		"revoke-conflict",
		"at-future",
		"at-malformed",
	]),
	detail: Schema.optionalKey(Schema.String),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		if (this.reason === "no-selection")
			return "verify needs a concept id, --all, or --type <Type> (run in a terminal to pick interactively)";
		if (this.reason === "targets-and-batch") return "verify takes concept targets or --all/--type, not both";
		if (this.reason === "revoke-needs-id") return "--revoke needs at least one concept target";
		if (this.reason === "revoke-conflict") {
			return `--revoke removes your own verification of the named concepts; it cannot combine with ${this.detail ?? "other selectors"}`;
		}
		if (this.reason === "at-future") {
			return `--at ${this.detail ?? ""} is more than ${GENERATED_AT_TOLERANCE_TEXT} later than now; a verification records when the review happened, so give a time no later than now, or omit --at to record now`;
		}
		if (this.reason === "at-malformed") {
			return `--at "${this.detail ?? ""}" is not a timestamp; give an ISO 8601 timestamp with an explicit offset (Z, +hh:mm or -hh:mm), such as 2026-11-25T12:00:00Z, or a date (YYYY-MM-DD, read as midnight UTC)`;
		}
		if (this.reason === "status-conflict") return "verify takes --stable or --draft, not both";
		if (this.reason === "dry-run-needs-verify") return "--dry-run needs --verify; bare okfit stale writes nothing";
		if (this.reason === "status-and-batch") {
			return "--stable and --draft need targets that name exactly one concept; batch mode never changes status";
		}
		if (this.reason === "status-needs-one-concept") {
			return `--stable and --draft need targets that name exactly one concept; these name ${this.detail ?? "several"}`;
		}
		return `type "${this.detail ?? ""}" is not declared in the config`;
	}
}

const DOCUMENT_PATH_REASON_TEXT = {
	"not-relative": "must be a bundle-relative posix path",
	"escapes-bundle": "resolves outside the bundle root",
	"not-markdown": "must name a .md file",
	duplicate: "was given more than once",
	"no-directory": "names a directory that does not exist in the bundle",
} as const;

/**
 * An unsaved-document input named a path the overlay cannot honestly shadow:
 * absolute or backslashed (`not-relative`), outside the bundle
 * (`escapes-bundle`), not a markdown file (`not-markdown`), the same file as
 * an earlier input after normalization (`duplicate`), or under a directory that
 * does not exist on disk, so the bundle walk would never reach it
 * (`no-directory`). Exit 64: a usage error.
 *
 * @public
 */
export class DocumentPathError extends Schema.TaggedError<DocumentPathError>()("DocumentPathError", {
	path: Schema.String,
	reason: Schema.Literals(["not-relative", "escapes-bundle", "not-markdown", "duplicate", "no-directory"]),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `document path "${this.path}" ${DOCUMENT_PATH_REASON_TEXT[this.reason]}`;
	}
}

/**
 * `okfit query list` named a type or tag the config does not declare. `valid`
 * is the sorted declared names. Exit 64: a usage error.
 *
 * @public
 */
export class QueryUnknownVocabularyError extends Schema.TaggedError<QueryUnknownVocabularyError>()(
	"QueryUnknownVocabularyError",
	{
		kind: Schema.Literals(["type", "tag"]),
		requested: Schema.String,
		valid: Schema.Array(Schema.String),
	},
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `${this.kind} "${this.requested}" is not declared in the config; declared: ${this.valid.join(", ")}`;
	}
}

/**
 * A query's concept id named no concept: empty after normalisation
 * (`empty-id`) or absent from the bundle (`not-a-concept`). Exit 3.
 *
 * @public
 */
export class QueryConceptNotFoundError extends Schema.TaggedError<QueryConceptNotFoundError>()(
	"QueryConceptNotFoundError",
	{
		id: Schema.String,
		reason: Schema.Literals(["empty-id", "not-a-concept", "changed-during-read"]),
	},
) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		if (this.reason === "empty-id") return "a concept id must not be empty";
		if (this.reason === "changed-during-read") return changedWhileRead(`${this.id}.md`);
		return `no concept "${this.id}" in this bundle`;
	}
}

/**
 * `okfit query list` was given contradictory selection flags. Exit 64: a
 * usage error.
 *
 * @public
 */
export class QuerySelectionError extends Schema.TaggedError<QuerySelectionError>()("QuerySelectionError", {
	reason: Schema.Literals(["verified-conflict", "browse-needs-terminal"]),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		if (this.reason === "browse-needs-terminal") {
			return "run in a terminal to browse interactively; use okfit query list/get/neighbors";
		}
		return "query list takes --verified or --unverified, not both";
	}
}

/** A name that a shell takes as it is, or between double quotes, and that may be a word rather than a rule. */
const MAY_BE_WORD = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,199}$/u;

/**
 * A name that is no one writing-style rule, group or style: nothing has it (`unknown`, with the ids near it), or several do
 * (`ambiguous`, with their ids). Exit 64: a refused request. `problem` says so, and `message` also says how to look the name
 * up as a word with `okfit style`, when it may be one.
 *
 * @public
 */
export class StyleNameError extends Schema.TaggedError<StyleNameError>()("StyleNameError", {
	name: Schema.String,
	reason: Schema.Literals(["unknown", "ambiguous"]),
	candidates: Schema.Array(Schema.String),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		const mayBeWord = MAY_BE_WORD.test(this.name) && untrustedLine(this.name) === this.name;
		if (this.reason === "ambiguous" || !mayBeWord) return this.problem;
		const word = this.name.includes(" ") ? `"${this.name}"` : this.name;
		return `${this.problem}; okfit style --word ${word} looks up a word`;
	}
	get problem(): string {
		const name = `"${untrustedLine(this.name)}"`;
		const ids = this.candidates.join(" or ");
		if (this.reason === "ambiguous") return `${name} names more than one: write ${ids}`;
		return `no style rule, group or style is named ${name}${ids === "" ? "" : ` (did you mean ${ids}?)`}`;
	}
}

/**
 * One argument that did not resolve to a concept target.
 *
 * @public
 */
export const TargetFailure = Schema.Struct({
	arg: Schema.String,
	reason: Schema.Literals([
		"not-found",
		"ambiguous",
		"outside-bundle",
		"reserved",
		"not-a-concept",
		"changed-during-read",
	]),
	suggestion: Schema.optionalKey(Schema.String),
	candidates: Schema.optionalKey(Schema.Tuple([Schema.String, Schema.String])),
});
/** @public */
export type TargetFailure = typeof TargetFailure.Type;

const targetLine = (failure: TargetFailure): string => {
	switch (failure.reason) {
		case "ambiguous":
			return `"${failure.arg}" is ambiguous: it names both ${failure.candidates?.[0]} and ${failure.candidates?.[1]}; pass an id or an absolute path`;
		case "outside-bundle":
			return `"${failure.arg}" is outside the bundle`;
		case "reserved":
			return `"${failure.arg}" is a reserved file, not a concept`;
		case "not-a-concept":
			return `"${failure.arg}" did not load as a concept (run okfit validate)`;
		case "changed-during-read":
			return changedWhileRead(failure.arg);
		default:
			return `no concept "${failure.arg}"${failure.suggestion === undefined ? "" : ` (did you mean ${failure.suggestion}?)`}`;
	}
};

/**
 * One or more concept targets did not resolve. Every bad argument is listed;
 * nothing ran. Exit 64: a usage error.
 *
 * @public
 */
export class TargetResolutionError extends Schema.TaggedError<TargetResolutionError>()("TargetResolutionError", {
	failures: Schema.Array(TargetFailure),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return this.failures.map(targetLine).join("\n");
	}
}

/**
 * A migration fix failed on the file system while its plan was being written. `written` lists the bundle-relative
 * files already replaced (empty when nothing landed), `file` the one that failed, `reason` the underlying message.
 * Exit 3: an infrastructure failure, like any other file-system error, but one that names what was already done.
 *
 * @public
 */
export class MigrationWriteError extends Schema.TaggedError<MigrationWriteError>()("MigrationWriteError", {
	written: Schema.Array(Schema.String),
	file: Schema.String,
	reason: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		const done =
			this.written.length === 0 ? "no file was written before it" : `already written: ${this.written.join(", ")}`;
		return `could not write ${this.file}: ${this.reason}; ${done}`;
	}
}

/**
 * `okfit lint --fix`, or the stamping of named concepts, failed on the file system while its plan was being written. `written` lists the bundle-relative
 * files already replaced (empty when nothing landed), `file` the one that failed, `reason` the underlying message. The
 * message names the first three and how many there are. Nothing is rolled back. Exit 3, as for {@link MigrationWriteError}.
 *
 * @public
 */
export class FixWriteError extends Schema.TaggedError<FixWriteError>()("FixWriteError", {
	written: Schema.Array(Schema.String),
	file: Schema.String,
	reason: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		const { length } = this.written;
		const some = this.written.slice(0, 3).join(", ");
		const done =
			length === 0
				? "no file was written before it"
				: length <= 3
					? `already written: ${some}`
					: `already written: ${length} files (${some}, ...)`;
		return `could not write ${this.file}: ${this.reason}; ${done}`;
	}
}

/**
 * `okfit mv` refused before writing anything. `outside-bundle`, `destination-exists`, `reserved`,
 * `same-path` and `invalid-name` (whitespace in a destination path segment) name a bad destination
 * (`detail` is the destination); `unrewritable` lists every link that needs rewriting for this move
 * (`file: url`, one per line) whose URL text could not be located; `project-file` refuses to move the
 * bundle's root project file (`detail` is its path), which must stay at the bundle root;
 * `unloaded-files` lists (one per line) the bundle's Markdown files okfit could not read (unclosed or
 * unparseable frontmatter, or a link out of the bundle), whose links to the moved file could not be rewritten; a file that is merely not a
 * concept (no frontmatter, or no `type`) is scanned and never listed. `symlinked` (refused at plan time, nothing
 * written, dry run included) lists the files the move would have to write that are, or sit under, a link: `okfit mv`
 * never writes through one, so the moved file or a file with a link to it that is an alias of another file in the bundle
 * is refused rather than written through to the file it points to. `write-refused` is the same rule met at write time,
 * a link that appeared after the plan at a file about to be written, or at the destination's directory before the first
 * write: `detail` is the refused file on its first line, then the files already rewritten, one per line (nothing was
 * moved: the rename is last). The same link at the destination's directory after the writes is a
 * {@link MoveWriteError}. `aliased` lists (one per line) the files that are links, inside the bundle, to the moved
 * file: the move would leave each pointing at nothing, whether or not a link in it needs rewriting, so it is refused,
 * a dry run included.
 *
 * @public
 */
export class MoveError extends Schema.TaggedError<MoveError>()("MoveError", {
	reason: Schema.Literals([
		"outside-bundle",
		"destination-exists",
		"reserved",
		"same-path",
		"invalid-name",
		"unrewritable",
		"project-file",
		"unloaded-files",
		"changed-during-read",
		"symlinked",
		"write-refused",
		"aliased",
	]),
	detail: Schema.optionalKey(Schema.String),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	/**
	 * The `detail` of a refusal that lists files (`unloaded-files`, `changed-during-read`, `unrewritable`, `symlinked`,
	 * `write-refused`, `aliased`): one item per line, each item a path or a link as the file spelled it with every line break in it
	 * (LF, CR, U+2028, U+2029) turned into a space, so a file name or a link text cannot start a line of its own.
	 */
	static list(items: ReadonlyArray<string>): string {
		return items.map((item) => item.replace(/[\r\n\u2028\u2029]+/g, " ")).join("\n");
	}
	override get message(): string {
		const detail = this.detail ?? "";
		if (this.reason === "outside-bundle") return `destination ${detail} is outside the bundle`;
		if (this.reason === "destination-exists") return `destination ${detail} already exists`;
		if (this.reason === "reserved") return `${detail} is a reserved file name`;
		if (this.reason === "same-path") return "source and destination are the same file";
		if (this.reason === "invalid-name") return `destination ${detail} contains whitespace; name it without spaces`;
		if (this.reason === "project-file")
			return `${detail} is the bundle's project file and must stay at the bundle root; edit it in place`;
		if (this.reason === "unloaded-files")
			return `these Markdown files are in the bundle but did not load as concepts, so their links to the moved file cannot be rewritten; run \`okfit validate\` and fix them first:\n${detail}`;
		if (this.reason === "changed-during-read")
			return `these files changed while the bundle was being read, so their links to the moved file cannot be rewritten; nothing was moved; run okfit mv again:\n${detail}`;
		if (this.reason === "symlinked")
			return `okfit mv never writes through a link, and these files are, or sit under, one (an alias of another file in the bundle); nothing was moved; move or edit the file the link points to instead:\n${detail}`;
		if (this.reason === "aliased")
			return `these files are links to the moved file, so the move would leave each of them pointing at nothing; nothing was moved; remove or repoint them first:\n${detail}`;
		if (this.reason === "write-refused") {
			const [refused = "", ...written] = detail.split("\n");
			return `${refused} became, or now sits under, a link while the move was being written, so it was not written and nothing was moved; ${written.length === 0 ? "no file was written before it" : `these files were already rewritten, so their links now name the destination:\n${written.join("\n")}`}`;
		}
		return `these links could not be located for rewriting; nothing was moved:\n${detail}`;
	}
}

/**
 * `okfit mv` failed after it began to write, for a reason that is not a link at a file it was about to write (that is
 * {@link MoveError} `write-refused`): a file could not be read back or written, the last rename failed, a file changed
 * after the first write, or a file appeared at the destination or a link at its directory. Nothing is rolled back.
 * Exit 3, as for {@link MigrationWriteError}.
 *
 * @public
 */
export class MoveWriteError extends Schema.TaggedError<MoveWriteError>()("MoveWriteError", {
	/** The file that failed; another bundle's is `<path> (bundle <name>)`, here and in `written`. */
	file: Schema.String,
	reason: Schema.String,
	/** In the order they were written; the moved file by its old path. */
	written: Schema.Array(Schema.String),
	from: Schema.String,
	to: Schema.String,
	/**
	 * `rename` once the moved file's links were rewritten for its new place while it is still at the old one: a second
	 * run would compute them again from the old place and break them.
	 */
	finish: Schema.Literals(["run-again", "rename"]),
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		const done =
			this.written.length === 0 ? "no file was written before it" : `already written: ${this.written.join(", ")}`;
		const finish =
			this.finish === "run-again"
				? "run okfit mv again to finish the move"
				: `once nothing is at ${this.to}, rename ${this.from} to ${this.to} by hand to finish the move`;
		return `could not write ${this.file}: ${this.reason}; ${done}; ${finish}`;
	}
}

/** `text` quoted in a message as one plain line, every hidden character written as a marker (`<U+202E>`). */
const quoted = (text: string): string => JSON.stringify(UntrustedText.line(text, { invisible: "reveal", limit: 200 }));

/** The most declared type names an `unknown-type` refusal lists, so a config with thousands names none of them in full. */
const KNOWN_TYPES_SHOWN = 40;

/**
 * `okfit new` refused to make a concept, and wrote nothing. `reason`:
 *
 * - `unknown-type`: the bundle's config declares no type `type` (`known` lists the declared ones).
 * - `scaffold`: the type's scaffold cannot make the concept: a required option left out, an option it does not take,
 *   a value it refuses (outside its enum, holding a control or invisible character), or a file name that cannot be
 *   written. `problem` is the scaffold failure's tag (`ScaffoldOptionMissing`, `ScaffoldOptionUnknown`,
 *   `ScaffoldOptionInvalid`, `ScaffoldFileInvalid`, `ScaffoldEncodeFailed`) and `detail` its message, which quotes every
 *   value cleaned.
 * - `destination-exists`: a file or link already stands at `file` (bundle-relative), possibly one created after the
 *   plan; `okfit new` never overwrites.
 * - `name-clash`: the bundle already holds `detail` (a bundle-relative path), an entry that is equal to the file's own
 *   name or to the name of a directory above it once letter case is folded and both are normalized to Unicode NFC
 *   (`decisions/Use-Effect.md` beside `use-effect.md`, or `Decisions` beside `decisions`). On a case-sensitive file
 *   system that is a second file or directory, and on macOS or Windows the same one; `okfit new` makes neither.
 * - `path-unusable`: the path cannot be made on this file system: a regular file stands where one of its directories
 *   is needed, or the path is longer than the file system allows. The message never names the machine's absolute path.
 * - `symlinked`: `file`, or a directory above it, is a link that stays inside the bundle; nothing is written through a
 *   link.
 * - `symlink-escape`: `file`, or a directory above it, is a link that leaves the bundle or cannot be resolved.
 *
 * Every one is a refused request, so exit 64.
 *
 * @public
 */
export class NewError extends Schema.TaggedError<NewError>()("NewError", {
	reason: Schema.Literals([
		"unknown-type",
		"scaffold",
		"destination-exists",
		"name-clash",
		"path-unusable",
		"symlinked",
		"symlink-escape",
	]),
	type: Schema.String,
	file: Schema.optionalKey(Schema.String),
	problem: Schema.optionalKey(Schema.String),
	detail: Schema.optionalKey(Schema.String),
	known: Schema.optionalKey(Schema.Array(Schema.String)),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		const file = quoted(this.file ?? "");
		switch (this.reason) {
			case "unknown-type": {
				const known = this.known ?? [];
				const shown = known.slice(0, KNOWN_TYPES_SHOWN).map(quoted).join(", ");
				const more = known.length > KNOWN_TYPES_SHOWN ? `, and ${known.length - KNOWN_TYPES_SHOWN} more` : "";
				return `no concept type ${quoted(this.type)} is declared in this bundle (declared: ${known.length === 0 ? "none" : shown}${more})`;
			}
			case "scaffold":
				return this.detail ?? `Cannot make a ${quoted(this.type)}`;
			case "destination-exists":
				return `${file} already exists; okfit new never overwrites a file`;
			case "name-clash":
				return `${file} would sit beside ${quoted(this.detail ?? "")}, a name that differs only in letter case or Unicode form; the two are one file on a case-insensitive file system, so okfit new makes neither`;
			case "path-unusable":
				return `${file} cannot be made: a file stands where one of its directories is needed, or the path is longer than the file system allows`;
			case "symlinked":
				return `${file} is, or sits under, a link inside the bundle; okfit new never writes through a link, so nothing was written`;
			default:
				return `${file} is, or sits under, a link that leaves the bundle or cannot be resolved; okfit new never writes through a link, so nothing was written`;
		}
	}
}

/**
 * okfit's own writers (`sync`, `verify`, the migration fixes, `mv`) were asked to write into a bundle whose access is
 * `read`. Raised before any file changes. `checkout` names the checkout whose `access = "read"` made it read-only (the
 * first of `checkouts` when several did), else the checkout it came from, when it came from one and its own config is not
 * the reason; `ceiling` says that its own config is one. `root` is the absolute bundle root. A refused request, so exit 64.
 *
 * @public
 */
export class BundleReadOnlyError extends Schema.TaggedError<BundleReadOnlyError>()("BundleReadOnlyError", {
	bundle: Schema.String,
	root: Schema.String,
	checkout: Schema.optionalKey(Schema.String),
	/** Every declared checkout whose `access = "read"` made the bundle read-only, when more than one did. */
	checkouts: Schema.optionalKey(Schema.Array(Schema.String)),
	/**
	 * The bundle's own `okfit.toml` makes it read-only: it says so (`declared`), or it could not be read and so may say so
	 * (`unread`). Absent when it does neither.
	 */
	ceiling: Schema.optionalKey(Schema.Literals(["declared", "unread"])),
	/**
	 * The directory whose `okfit.toml` gives `ceiling`, by real path, when that is not the bundle's own root: the bundle around
	 * it (`place` absent), or one that lies inside it and holds a file the refused write would have changed (`place` `inside`).
	 */
	ceilingRoot: Schema.optionalKey(Schema.String),
	place: Schema.optionalKey(Schema.Literal("inside")),
	/** The project's `[bundles.<name>]` table narrowed the bundle too; set only beside `ceiling`. */
	table: Schema.optionalKey(Schema.Literal(true)),
	/** The bundle is the one a mounted code repository has at home: no setting of the project that mounts it opens it. */
	codeRepository: Schema.optionalKey(Schema.Literal(true)),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		const several = this.checkouts !== undefined && this.checkouts.length > 1 ? this.checkouts : undefined;
		const config =
			this.ceilingRoot === undefined ? "Its own okfit.toml" : `The okfit.toml in ${untrustedLine(this.ceilingRoot)}`;
		const own =
			this.ceiling === undefined
				? []
				: [
						this.ceiling === "declared"
							? `${config} sets access = "read" under [bundle], which a project that mounts it cannot raise.`
							: `${config} could not be read, so whether this project may write it is not known. Ask the user, or a session in the repository that holds it, to repair that file.`,
					];
		if (this.place === "inside") {
			return [
				`Bundle "${this.bundle}" holds files of another bundle, which is read-only in this repository, so they were not written.`,
				...own,
			].join(" ");
		}
		if (this.codeRepository === true) {
			const from = this.checkout === undefined ? "" : ` (checkout "${this.checkout}")`;
			return [
				`Bundle "${this.bundle}" is read-only in this repository.`,
				`It belongs to a code repository, which okfit never writes from another project${from}. Make the change in that repository.`,
				...own,
			].join(" ");
		}
		const here =
			several !== undefined
				? [`Its access comes from checkouts ${several.map((name) => `"${name}"`).join(", ")}.`]
				: this.checkout !== undefined
					? [`It comes from checkout "${this.checkout}".`]
					: this.ceiling === undefined || this.table === true
						? [`Its access is set by "access" under [bundles.${this.bundle}] in the config.`]
						: [];
		return [`Bundle "${this.bundle}" is read-only in this repository.`, ...here, ...own].join(" ");
	}
}
