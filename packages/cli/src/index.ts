/**
 * Programmatic surface of `@okfit/cli` itself: the command tree, the
 * failure renderer, and the human renderers for `validate` and `verify`
 * (K-48). Config discovery and the validate/verify/sync/init/context
 * programs live in `@okfit/engine` now -- import from there directly.
 *
 * @packageDocumentation
 */

export { rootCommand } from "./commands/root.js";
export { renderFailure } from "./errors.js";
export {
	InitAddBundleError,
	InitNestedError,
	InitReadOnlyCheckoutError,
	InitUsageError,
} from "./internal/init-usage.js";
export { InitBoundaryError } from "./internal/initBoundary.js";
export { InitLinkError } from "./internal/initLinks.js";
export { InitBundleDirError } from "./internal/initWizard.js";
export { DocumentStdinIsTerminalError } from "./internal/stdin.js";
export { ValidateUsageError } from "./internal/validate-usage.js";
export { humanContext } from "./render/context.js";
export type { Counts, HumanDocOptions, SeverityPaint } from "./render/human.js";
export { annotationDir, human, humanDoc, line, summary } from "./render/human.js";
export type { MoveLines } from "./render/move.js";
export { humanMoveDoc } from "./render/move.js";
export type { NewLines } from "./render/new.js";
export { humanNewDoc } from "./render/new.js";
export { humanMalformed, humanStale, humanStaleDoc } from "./render/stale.js";
export type { RevokeLines, VerifyBatchLines, VerifyLines } from "./render/verify.js";
export {
	humanRevoke,
	humanRevokeDoc,
	humanVerify,
	humanVerifyBatchDoc,
	humanVerifyDoc,
	notCurrentReason,
} from "./render/verify.js";
export { CLI_VERSION } from "./version.js";
