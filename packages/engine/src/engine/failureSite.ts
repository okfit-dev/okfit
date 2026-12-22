import { ErrorText } from "@effected/kit";
import { Option } from "effect";
import type { FailurePhase, FolderError } from "./events.js";

/**
 * The path a folder's error names itself, as it spells it, or `undefined` when it names none (a codec or validation error
 * raised with no file, a platform error that is not about a path, a set that cannot exist). The one place that knows where
 * each member of `FolderError` keeps its path.
 *
 * @internal
 */
export const namedPath = (error: FolderError): string | undefined => {
	switch (error._tag) {
		case "ConfigPathNotFoundError":
		case "ConfigMalformedError":
		case "ConfigFileReadError":
		case "ConfigCodecError":
			return error.path;
		case "ConfigValidationError":
			return Option.getOrUndefined(error.path);
		case "BundleSetConfigError":
			return undefined;
		case "PlatformError": {
			const { reason } = error;
			// `pathOrDescriptor` is a number for a call on an open file.
			return reason._tag !== "BadArgument" && typeof reason.pathOrDescriptor === "string"
				? reason.pathOrDescriptor
				: undefined;
		}
	}
};

const PHASE_TEXT: Readonly<Record<FailurePhase, string>> = {
	"project-config": "reading the project config failed",
	"local-config": "reading the local config file failed",
	"bundle-set": "building the bundle set failed",
};

/**
 * A folder's error as text, led by the phase that failed when the error's own message does not say it.
 *
 * @remarks
 * A `ConfigPathNotFoundError`, a `ConfigMalformedError` and a `BundleSetConfigError` say what is wrong with which file or
 * declaration, so they read as their own message. Any other error is a read that failed, whose message names a call and a
 * path (`PermissionDenied: FileSystem.exists (/p/okfit.toml)`), so the phase leads it. The text of a `bundle-set` failure can
 * name another repository's files: show it as untrusted text.
 *
 * @public
 */
export const describeFolderError = (error: FolderError, phase: FailurePhase): string => {
	const text = ErrorText.describe(error);
	switch (error._tag) {
		case "ConfigPathNotFoundError":
		case "ConfigMalformedError":
		case "BundleSetConfigError":
			return text;
		default:
			return `${PHASE_TEXT[phase]}: ${text}`;
	}
};
