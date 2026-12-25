import type { MigrationCode } from "./findings.js";

/**
 * Why a safe migration fix was not planned or not written, as data. The `reason` beside it is the text
 * `okfit validate --fix` prints; {@link migrationRefusalText} words it for a caller that is not that command.
 *
 * @remarks
 * `BundleChanged`: files changed while the bundle was being read. `NotLoaded`: the concept is not in the loaded bundle.
 * `LegacyKeys`: the concept still has okfit's old key names. `Linked`: the file is a link, sits under one, or leaves the
 * bundle through one. `NoRange`: the reference could not be located. `Unread`: the file could not be read again.
 * `NotWritten`: the file changed, went away or became a link after the plan. The version is not declared while `count`
 * references resolve only from the bundle root (`ReferencesRemain`; `narrowed` when the run was limited to some files or
 * one kind of fix), while computations would be lost, while files are unchecked or link out, or when `count` fixes were
 * refused at the write (`FixesRefused`); `IndexUnclosed`, `IndexUnparseable` and `NotEditable` are about the root index.
 *
 * @public
 */
export type MigrationRefusalCause =
	| { readonly _tag: "BundleChanged"; readonly files: ReadonlyArray<string> }
	| { readonly _tag: "NotLoaded" }
	| { readonly _tag: "LegacyKeys" }
	| { readonly _tag: "Linked" }
	| { readonly _tag: "NoRange" }
	| { readonly _tag: "Unread" }
	| { readonly _tag: "NotWritten" }
	| { readonly _tag: "ReferencesRemain"; readonly count: number; readonly narrowed: boolean }
	| { readonly _tag: "ComputationsLost"; readonly files: ReadonlyArray<string> }
	| { readonly _tag: "FilesUnchecked"; readonly files: ReadonlyArray<string> }
	| { readonly _tag: "FilesLinkOut"; readonly files: ReadonlyArray<string> }
	| { readonly _tag: "FixesRefused"; readonly count: number }
	| { readonly _tag: "IndexUnclosed" }
	| { readonly _tag: "IndexUnparseable" }
	| { readonly _tag: "NotEditable" };

/**
 * A finding whose fix was not planned or not written.
 *
 * @public
 */
export interface MigrationRefusal {
	readonly file: string;
	readonly code: MigrationCode;
	/** The text `okfit validate --fix` prints, which may name that command's own flags. */
	readonly reason: string;
	readonly cause: MigrationRefusalCause;
}

/**
 * A refusal's text for an editor or an MCP client: its `reason`, less any flag of the command line.
 *
 * @public
 */
export const migrationRefusalText = ({ reason, cause }: Pick<MigrationRefusal, "reason" | "cause">): string => {
	switch (cause._tag) {
		case "ReferencesRemain":
			return `${cause.count} reference(s) in the bundle still resolve only from its root, so the version is not declared; fix them first${
				cause.narrowed ? ", or apply every safe fix of the bundle at once" : ""
			}`;
		case "BundleChanged":
			return `a file changed while the bundle was being read (${cause.files.join(", ")}), so not every reference may have been seen; try again`;
		default:
			return reason;
	}
};
