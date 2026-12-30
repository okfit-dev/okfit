import type { FailureDetails } from "@effected/cli-kit";
import { ConfigIssueRenderer } from "@effected/cli-kit";
import type { ConfigValidationError } from "@effected/config-file";
import {
	BundleReadOnlyError,
	BundleSetConfigError,
	ConfigMalformedError,
	ConfigPathNotFoundError,
	DeclareCheckoutError,
	DocumentPathError,
	InitOverwriteError,
	MarkdownImportError,
	MoveError,
	MoveWriteError,
	NewError,
	NotAPublicationError,
	ProjectGitError,
	PublicationNotFoundError,
	QueryConceptNotFoundError,
	QuerySelectionError,
	QueryUnknownVocabularyError,
	RepositoryConfigRefusedError,
	StyleNameError,
	SyncPlanStaleError,
	SyncPublicationConflictError,
	TargetResolutionError,
	UnknownBundleError,
	UnknownCheckoutError,
	UnknownPluginError,
	VerifyConceptNotFoundError,
	VerifyContentUnhashableError,
	VerifyNotCurrentError,
	VerifyNothingToRevokeError,
	VerifySelectionError,
	VerifyStatusUnknownError,
	VerifyUnsupportedFrontmatterError,
	describeFailure,
} from "@okfit/engine";
import { PlatformError } from "effect";
import {
	InitAddBundleError,
	InitNestedError,
	InitReadOnlyCheckoutError,
	InitUsageError,
} from "./internal/init-usage.js";
import { InitBoundaryError } from "./internal/initBoundary.js";
import { InitLinkError } from "./internal/initLinks.js";
import { InitBundleDirError } from "./internal/initWizard.js";
import { DocumentStdinIsTerminalError } from "./internal/stdin.js";
import { ValidateUsageError } from "./internal/validate-usage.js";
import { oneLine } from "./render/text.js";

const hasTag = (error: unknown, tag: string): boolean =>
	typeof error === "object" && error !== null && "_tag" in error && (error as { readonly _tag: unknown })._tag === tag;

/**
 * The path of a `PlatformError` that is `AtomicFile.readText`'s `InvalidData` (a file that is not valid UTF-8), else
 * `undefined`: any other `InvalidData` failure is not claimed.
 */
const invalidDataPath = (error: unknown): string | undefined => {
	if (!PlatformError.isPlatformError(error)) return undefined;
	const { reason } = error;
	return reason._tag === "InvalidData" &&
		reason.module === "AtomicFile" &&
		reason.method === "readText" &&
		typeof reason.pathOrDescriptor === "string"
		? reason.pathOrDescriptor
		: undefined;
};

/**
 * `error: <message>` as stderr lines: the message is split at its line breaks and each line is cleaned with
 * {@link oneLine}, so the structure of a multi-line message stays and nothing a bundle or a repository put in it (an
 * escape sequence, a bidi override, a TAG character) reaches the terminal. A one-line message of ordinary text comes
 * out as it went in. Only for a message whose line breaks are the message's own: a `ValidateUsageError` that lists, the
 * `MoveError` file lists (their items are cleaned where the list is built, `MoveError.list`) and a config validation
 * report. Every message that quotes a value (an argument, a config value, a file name) goes through `oneLine` whole
 * instead, so no value can start a line of its own (#521).
 */
const failureLines = (message: string): ReadonlyArray<string> => {
	const [first = "", ...rest] = message.split("\n").map((line) => oneLine(line));
	return [`error: ${first}`, ...rest];
};

/** Where a defect's report sends the reader. */
const ISSUE_URL = "https://github.com/okfit-dev/okfit/issues";

/** `path` relative to `cwd` when it is under it, else the absolute path unchanged (K-51). */
const relativeToCwd = (path: string, cwd: string): string => {
	if (path === cwd) return ".";
	const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
	return path.startsWith(prefix) ? path.slice(prefix.length) : path;
};

/**
 * The `render` option for `CliRuntime.reportFailures` (K-30, K-46, K-51). One
 * string per stderr line; `reportFailures` emits each through its own
 * `Effect.logError`, which `CliLogger` routes to stderr.
 *
 * Every branch that prints an error's message or fields cleans it with `oneLine`, a multi-line message line by line
 * (`failureLines`), since a message can quote text a bundle or a repository wrote.
 *
 * Rules, in order:
 *
 * 1. A cancelled or non-interactive run (`details.isCancelled`,
 *    `details.isNotInteractive`: a cancelled fallback prompt is a defect in the
 *    cause, but not a bug) renders as the kit's own `defaultLines`, unprefixed.
 *    `ShowHelp` never reaches `render`: `CliRuntime.main` handles it first.
 * 2. `ConfigPathNotFoundError` renders as its own `error: <message>` line;
 *    `InitOverwriteError` renders as the K-51 header, one two-space-indented
 *    relativised path per conflict, and the literal `Nothing was written.`; `InitLinkError` (a link at an init target,
 *    exit 64) renders as one `error:` line naming the relativised path.
 * 3. `ConfigMalformedError` renders as its own `error: <message>` line —
 *    `error: malformed config <path>: <cause message>` — a schema failure names
 *    the failing key, `<path>: <key>: <reason>` — since it already
 *    carries the offending path (`config/layer.ts#provideConfig` wraps a
 *    `ConfigCodecError`/`ConfigValidationError` into this the moment the
 *    path is known).
 * 3a. `UnknownBundleError`, `BundleReadOnlyError` and `BundleSetConfigError` (exit 64, a refused request) each render
 *    as one `error: <message>` line naming the declared bundles, the read-only bundle or the clashing declarations.
 * 4. A `ConfigValidationError` NOT already wrapped above (detected by
 *    `_tag`, since the peer is optional and this module keeps it a
 *    type-only import — this is the "path unknown" case, K-46) renders as
 *    `error: ${String(error)}` followed by one two-space-indented
 *    `ConfigIssueRenderer.render(error)` line per entry.
 * 4a. `InitBundleDirError` (`okfit init --bundle`, exit 64) renders as one
 *    `error: <message>` line.
 * 5. `VerifyConceptNotFoundError`, `VerifyUnsupportedFrontmatterError`,
 *    `VerifyContentUnhashableError`, `VerifyStatusUnknownError`,
 *    `VerifyNotCurrentError` and `VerifyNothingToRevokeError` each render as
 *    their own `error: <message>` line; each message already names the
 *    concept id (all but `VerifyNothingToRevokeError` also say what to do
 *    about it), and none carries a filesystem path needing K-51
 *    relativisation. The message
 *    can quote a value from the file (a status, a frontmatter key), so it goes
 *    through `oneLine` (#511): the kit's sanitiser removes escape sequences and
 *    other control characters, a tab prints as a space, and line breaks print
 *    as spaces, so the line is always one line.
 * 5b. `VerifySelectionError` (issue #138) renders the same way, one
 *    `error: <message>` line through `oneLine`, naming why `okfit verify`'s
 *    selection was contradictory, empty, or named an undeclared type (its
 *    `detail` is argv, which can hold a line break too).
 * 5c. `DocumentPathError` and `DocumentStdinIsTerminalError` (`--document`)
 *    each render as one `error: <message>` line.
 * 5d. `QueryUnknownVocabularyError`, `QueryConceptNotFoundError` and
 *    `QuerySelectionError` (`okfit query`) each render as one
 *    `error: <message>` line.
 * 5d'. `RepositoryConfigRefusedError` (the kit's untrusted mode refused a repository's own git config) renders as
 *    one `error: <message>` line naming the keys, credentials redacted; a raw kit refusal (`GitCommandError`,
 *    `reason: "repository-config"`) is rendered through the same message, never the kit's own text.
 * 5e. `AtomicFile.readText`'s `PlatformError` of reason `InvalidData` (module `AtomicFile`, method `readText`; a file a writer must read as text is not valid UTF-8, a UTF-16 file
 *    included; the loader read it leniently, so the writer's strict read is the first to refuse it) renders as one
 *    `error: <path> is not valid UTF-8, so it was not read as text and was not changed` line naming the file (exit 3:
 *    an infrastructure failure, as for an unreadable bundle file).
 * 5f. `PublicationNotFoundError`, `NotAPublicationError`, `TargetResolutionError` and `MoveError` quote an argument, so each
 *    prints through `oneLine` too (#521): a `TargetResolutionError` is one `error:` line then one line per further
 *    argument that did not resolve, with no class name; a `MoveError` is one line, except the ones that list files
 *    (`unloaded-files`, `changed-during-read`, `unrewritable`, `symlinked`, `aliased`, `write-refused`), whose lines are kept and each
 *    cleaned, and a `MoveWriteError` is always one. `ConfigPathNotFoundError`, `UnknownBundleError`, the `init` refusals, `DocumentStdinIsTerminalError`,
 *    `SyncPlanStaleError` and `SyncPublicationConflictError` are one line too.
 * 6. A defect (`details.isDefect`: a `die`, a thrown exception, a bug) that no
 *    rule above claimed renders as `error: ` plus the kit's report for the
 *    run without its status marker, then `Please report at <issues URL>`.
 * 7. Every other typed failure — core's `BundleRootNotFoundError`/`BundleReadError`/
 *    `BundleDepthExceededError`, config-file's other errors, `XdgEnvError`
 *    (the K-13 `HOME`-unset case) — renders as the single line
 *    `error: ${String(error)}`. Each of those
 *    classes' own `message` already names the offending path, which is all
 *    K-46 asserts.
 *
 * `details` is the kit's `FailureDetails`: `isDefect` tells a typed failure
 * from a defect exactly, so no rule here guesses from an error's shape.
 *
 * @internal
 */
export const renderFailure = (error: unknown, details: FailureDetails): ReadonlyArray<string> => {
	// #217: the kit's own fixed line. Neither gets an `error:` prefix: a person
	// backing out is not an error (exit 130). The flags hold on either channel.
	if (details.isCancelled || details.isNotInteractive) return details.defaultLines;
	if (error instanceof ConfigPathNotFoundError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof ConfigMalformedError) return [`error: ${oneLine(error.message)}`];
	// A refused request (exit 64): the caller named a bundle that is unknown or read-only, or the config describes
	// a bundle set that cannot exist. Each message already names the bundles or declarations involved.
	if (error instanceof UnknownBundleError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof BundleReadOnlyError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof BundleSetConfigError) return [`error: ${oneLine(error.message)}`];
	// `okfit bundles mount|update` named a checkout the set does not declare (exit 64): the message lists the declared ones.
	// Git could not be asked about the project's own repository (exit 1): git's own message.
	if (error instanceof ProjectGitError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof UnknownCheckoutError) return [`error: ${oneLine(error.message)}`];
	// `okfit plugins install` named a plugin no config declares (exit 64): the message lists the declared ones.
	if (error instanceof UnknownPluginError) return [`error: ${oneLine(error.message)}`];
	// Its field `name` stands where the class name would, so `String(error)` would repeat it in front of the message.
	if (error instanceof StyleNameError) return [`error: ${oneLine(error.message)}`];
	// `okfit bundles add` refused a declaration (exit 64): the message says which rule and what to do instead.
	if (error instanceof DeclareCheckoutError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof InitOverwriteError) {
		return [
			"error: refusing to overwrite existing files:",
			...error.paths.map((path) => `  ${oneLine(relativeToCwd(path, error.cwd))}`),
			"Nothing was written.",
		];
	}
	if (error instanceof InitLinkError) {
		return [
			`error: ${oneLine(relativeToCwd(error.path, error.cwd))} is, or sits under, a symbolic link, so okfit init writes nothing through it; nothing was written`,
		];
	}
	if (error instanceof InitBundleDirError) return [`error: ${oneLine(error.message)}`];
	if (
		error instanceof InitUsageError ||
		error instanceof InitAddBundleError ||
		error instanceof InitReadOnlyCheckoutError ||
		error instanceof InitNestedError
	)
		return [`error: ${oneLine(error.message)}`];
	if (error instanceof InitBoundaryError) return [`error: ${oneLine(error.message)}`];
	// The one class whose `reason` may be a message of several lines on purpose; the commands build it one line with `usageError`.
	if (error instanceof ValidateUsageError) return failureLines(error.message);
	if (error instanceof VerifyConceptNotFoundError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof VerifyUnsupportedFrontmatterError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof VerifyContentUnhashableError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof VerifyStatusUnknownError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof VerifyNotCurrentError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof VerifyNothingToRevokeError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof SyncPlanStaleError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof SyncPublicationConflictError) return [`error: ${oneLine(error.message)}`];
	// `sync --publication`: an unknown id or a non-Publication gets the list hint; a
	// renders entry that points nowhere is a fix-the-entry error and needs none, and a changed-during-read one is
	// transient (run again), so neither gets it.
	// These messages are one line and quote an argument, so each goes through `oneLine` whole (#521): a line feed in the
	// argument is a space, never a second `error:` line.
	if (error instanceof PublicationNotFoundError) {
		const line = `error: ${oneLine(error.message)}`;
		return error.publication === undefined && error.reason === undefined
			? [line, "hint: run okfit query list --type Publication to list publication ids"]
			: [line];
	}
	if (error instanceof NotAPublicationError) {
		return [
			`error: ${oneLine(error.message)}`,
			"hint: run okfit query list --type Publication to list publication ids",
		];
	}
	if (error instanceof VerifySelectionError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof QueryUnknownVocabularyError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof QueryConceptNotFoundError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof QuerySelectionError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof DocumentPathError) return [`error: ${oneLine(error.message)}`];
	// One line per argument that did not resolve (the message is those lines joined), each through `oneLine` so the
	// quoted argument cannot forge another; the class name stays off, as for the verify refusals (#521).
	if (error instanceof TargetResolutionError) {
		const [first = "", ...rest] = error.failures.map((failure) =>
			oneLine(new TargetResolutionError({ failures: [failure] }).message),
		);
		return [`error: ${first}`, ...rest];
	}
	// `mv` refusals: most are one line quoting the destination; the ones that list files keep their lines.
	if (error instanceof MoveError) {
		return error.reason === "unloaded-files" ||
			error.reason === "changed-during-read" ||
			error.reason === "unrewritable" ||
			error.reason === "symlinked" ||
			error.reason === "aliased" ||
			error.reason === "write-refused"
			? failureLines(error.message)
			: [`error: ${oneLine(error.message)}`];
	}
	// `mv` failed part way: one line naming the file, what was already written and how to finish.
	if (error instanceof MoveWriteError) return [`error: ${oneLine(error.message)}`];
	// `new` refusals: one line each; the message already quotes the type, the file and the option cleaned.
	if (error instanceof NewError) return [`error: ${oneLine(error.message)}`];
	// `markdown import` refused a file (exit 64 for a program, else 3): the message names the path and none of the text.
	if (error instanceof MarkdownImportError) return [`error: ${oneLine(error.message)}`];
	if (error instanceof DocumentStdinIsTerminalError) return [`error: ${oneLine(error.message)}`];
	// The kit's untrusted mode refused a repository's own git config: the engine's error names the keys redacted, and a
	// raw kit refusal that reached here anyway is rebuilt the same way, so neither the kit's text nor a credential prints.
	if (error instanceof RepositoryConfigRefusedError) return [`error: ${oneLine(error.message)}`];
	const refusal = RepositoryConfigRefusedError.fromKit(error);
	if (refusal !== undefined) return [`error: ${oneLine(refusal.message)}`];
	const invalidData = invalidDataPath(error);
	if (invalidData !== undefined) {
		return [`error: ${oneLine(invalidData)} is not valid UTF-8, so it was not read as text and was not changed`];
	}
	if (hasTag(error, "ConfigValidationError")) {
		const validationError = error as ConfigValidationError;
		return [
			`error: ${oneLine(String(validationError))}`,
			...ConfigIssueRenderer.render(validationError).map((line) => `  ${oneLine(line)}`),
		];
	}
	// A defect is a bug in okfit, not a condition the caller caused: the kit's
	// report for this run (message plus the program's own stack frames, in the
	// run's colour and `displayPath`), its status marker replaced by our
	// prefix, then where to report it. A typed failure is the one line.
	if (details.isDefect) {
		const [first = String(error), ...rest] = details.lines({ status: false });
		return [`error: ${first}`, ...rest, `Please report at ${ISSUE_URL}`];
	}
	return [`error: ${oneLine(describeFailure(error, String))}`];
};
