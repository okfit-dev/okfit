/**
 * The wire types and method names for `okfit/concepts`, `okfit/bundles` and
 * `okfit/bundleChanged`, copied from `packages/lsp/src/features/concepts.ts` and
 * `bundles.ts` rather than importing `@okfit/lsp` into the extension bundle --
 * the extension host entry point never imports the LSP package directly, only
 * `vscode-languageclient`.
 */

/** One concept as the explorer needs it. */
export interface ConceptSummary {
	readonly id: string;
	readonly uri: string;
	readonly title: string;
	readonly type: string;
	/**
	 * The derived status (OKF 0.3 section 5.4): `draft`, `stable`, `deprecated`, or `unknown` for a `status`
	 * outside the vocabulary. Typed as an optional string because a workspace server that predates the field sends
	 * the raw frontmatter value (a string outside the four, or nothing when the concept has no status line);
	 * `normalizeStatus` in `tree/model.ts` reads it.
	 */
	readonly status?: string | undefined;
	/** The `status` as written, as text, when `status` is `unknown`. */
	readonly rawStatus?: string | undefined;
	/**
	 * Whether the concept writes a `status`. Absent from a workspace server that predates it; `writtenStatus` in
	 * `tree/model.ts` then falls back to whether `status` was sent at all.
	 */
	readonly explicitStatus?: boolean | undefined;
	readonly stale: boolean;
	/** The trust tier as of the last revalidate. */
	readonly tier: "unverified" | "machine-confirmed" | "human-reviewed";
	/** Whether a human verification still binds the content, as of the last revalidate. */
	readonly integrity: "current" | "drifted" | "none";
}

/** One bundle root's concepts. */
export interface BundleSummary {
	readonly root: string;
	readonly rootUri: string;
	/** The bundle's name in the project's set. Absent, like the next two, from a server that predates it. */
	readonly name?: string | undefined;
	/** Whether it is the project's own bundle, not one mounted from another repository. */
	readonly own?: boolean | undefined;
	/** `read` for a bundle the server refuses to edit. */
	readonly access?: "read" | "read-write" | undefined;
	readonly profile: string | undefined;
	readonly concepts: ReadonlyArray<ConceptSummary>;
}

/** Result of `okfit/concepts`. */
export interface ConceptsResult {
	readonly bundles: ReadonlyArray<BundleSummary>;
}

/** One declared bundle, present or not. Its texts are another repository's, as one plain line: never render them as markdown. */
export interface DeclaredBundle {
	readonly root: string;
	readonly rootUri: string;
	readonly name: string;
	/** The root relative to its project, with forward slashes. */
	readonly path: string;
	/** Whether it is the project's own bundle, not one mounted from another repository. */
	readonly own: boolean;
	readonly access: "read" | "read-write";
	readonly state: "present" | "not-mounted" | "invalid";
	readonly purpose: string | null;
	readonly description: string | null;
	/** `null` when it is not present or cannot be loaded. */
	readonly concepts: number | null;
	/** Why the server refuses to edit it. */
	readonly readOnlyReason?: string | undefined;
	/** The checkout `okfit bundles mount` would put in place to make a not-mounted bundle present. */
	readonly mount?: string | undefined;
	/** Why it is not mounted. */
	readonly reason?: string | undefined;
	/** Why it is not checked for secrets, or is checked by older rules. */
	readonly secrets?: string | undefined;
}

/** Result of `okfit/bundles`. */
export interface BundlesResult {
	readonly bundles: ReadonlyArray<DeclaredBundle>;
}

/** Params of `okfit/bundleChanged`. */
export interface BundleChangedParams {
	/** The bundle root; for `set`, the workspace folder whose set changed. */
	readonly rootUri: string;
	readonly reason: "revalidated" | "dropped" | "set";
}

/** The request method name. */
export const CONCEPTS_REQUEST = "okfit/concepts";
/** The request a server that advertises `experimental.okfitBundles` answers with every declared bundle. */
export const BUNDLES_REQUEST = "okfit/bundles";
/** The notification method name. */
export const BUNDLE_CHANGED_NOTIFICATION = "okfit/bundleChanged";

/**
 * The command ids the server advertises in `executeCommandProvider.commands`
 * that the extension calls, copied from `packages/lsp/src/features/names.ts`'s
 * `OKFIT_COMMANDS` (Task 6) -- same rationale as this file's own header: the
 * extension never imports `@okfit/lsp`. The server's list also holds
 * `okfit.lsp.applyMigrationFix` and `okfit.lsp.applyMigrationFixes`, which only
 * the server's own code actions reach, so the extension keeps no copy of them. The `okfit.lsp.` namespace is
 * load-bearing: `vscode-languageclient` registers every advertised id as a
 * VS Code command, so an id the extension also contributes in `package.json`
 * (`okfit.setStatus`, `okfit.markVerified`) would throw "command already
 * exists" while the client initializes (`__test__/manifest.test.ts` guards it).
 */
export const OKFIT_COMMANDS = [
	"okfit.lsp.setStatus",
	"okfit.lsp.markVerified",
	"okfit.lsp.verifyAndMarkStable",
	"okfit.lsp.revalidate",
	"okfit.lsp.refresh",
] as const;

/**
 * The one `OKFIT_COMMANDS` id gated on its own `okfit.hasVerifyAndMarkStable`
 * context key rather than `okfit.hasActions` (#215): it is newer than the
 * other three, so a server that predates it must not disable them.
 */
export const VERIFY_AND_MARK_STABLE_COMMAND = "okfit.lsp.verifyAndMarkStable";

/**
 * The other `OKFIT_COMMANDS` id with its own context key, `okfit.hasRefresh` (#656): `okfit.lsp.refresh` is newer
 * than the actions too, so a server that predates it must not disable them.
 */
export const REFRESH_COMMAND = "okfit.lsp.refresh";
