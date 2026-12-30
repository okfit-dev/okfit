import type { GitCommandError, UnknownRefError } from "@effected/git";
import type { BundleLoadError } from "@okfit/core";
import type { PlatformError } from "effect";
import type { ConceptOutsideRepositoryError } from "../provenance/Derivation.js";
import type { GitHistoryError } from "../provenance/GitHistory.js";
import type { RepositoryConfigRefusedError } from "../provenance/RepositoryGit.js";

/**
 * How much of a validation is owed. `edit` is the edit-time run (`--skip-provenance`, a keystroke): no check that needs
 * git runs and no git command is made, so the git-derived tier of `generated-at-drift` and the untracked-resource lint
 * are left out. `full` runs every check.
 *
 * @public
 */
export type RevalidateTier = "edit" | "full";

/**
 * Exactly `run`'s and `runSet`'s failure union.
 *
 * @public
 */
export type RevalidateError =
	| BundleLoadError
	| GitHistoryError
	| GitCommandError
	| UnknownRefError
	| ConceptOutsideRepositoryError
	| RepositoryConfigRefusedError
	| PlatformError.PlatformError;
