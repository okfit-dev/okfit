import { UntrustedText } from "@effected/kit";

import { ToolRefusal } from "@effected/mcp-kit";

import type { BundleSet, Distribution, RevalidateError } from "@okfit/engine";
import {
	collectSet,
	describeFailure,
	foldCheckFailures,
	forDiagnostics,
	makeEngine,
	openDocuments,
	runEntries,
	setEnvelope,
} from "@okfit/engine";

import { Effect, Option, Path } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { conflictingInputs, isBundleRefusal } from "../internal/bundleRefusal.js";

import { resolveNow } from "../internal/resolveNow.js";

import { OwnBundleLoaded, isOwnName, ownNameOf, resolveServedFolder, selectEntry } from "../internal/servedSet.js";

import { bundleText, cleanEnvelopePaths, cleanFinding, unattributedLine } from "../internal/untrustedText.js";
import type { ValidateBundleParams } from "../schema/tools.js";
import { ValidateBundleParams as Params, ValidateBundleSuccess } from "../schema/tools.js";

import { MCP_VERSION } from "../version.js";

const DESCRIPTION =
	'Returns the report `okfit validate --format json` prints: each diagnostic, the summary, the exit code and a bundles array. bundle picks the bundle (default the project\'s own); all: true reports every bundle, each finding naming its bundle (not with bundle or documents). target "0.3" adds migrate diagnostics. documents: [{ path, text }] stand in for disk (nothing is written).';

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * `Git`, `GitHistory` and `Digest` reach the handler the same way: B3
 * widened `run()`'s requirement channel so it can run the
 * `generated-at-drift` check (S-8, S-16) and its body-digest tier (issue
 * #19). `server.ts`'s `ServerLayer` builds `Git`/`GitHistory` from the
 * `ChildProcessSpawner` `@okfit/engine`'s `OkfitPlatform` supplies, which
 * also merges `NodeCrypto.layerDigest` beside `NodeServices.layer`.
 *
 * @internal
 */
export const validateBundle = Tool.make("validate_bundle", {
	description: DESCRIPTION,
	parameters: Params,
	success: ValidateBundleSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Validate the bundle")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * What to do about a failed run, by what failed: a bundle root that is missing, a file or directory under it that
 * cannot be read, a tree nested too deep. An error that names no root is a failure of the run itself.
 */
const loadHint = (cause: { readonly _tag?: string }, rawRoot: string | undefined): string => {
	if (rawRoot === undefined) {
		return "Call the tool again; if it keeps failing, check the project's config and the bundle's files.";
	}
	// A path in a hint stays recognisable: only the characters an agent must not read are removed.
	const root = UntrustedText.verbatim(rawRoot);
	switch (cause._tag) {
		case "BundleRootNotFoundError":
			return `The bundle root "${root}" does not exist; check the config's [bundle].path, or run \`okfit init\`, or the checkout holding the bundle.`;
		case "BundleDepthExceededError":
			return `The bundle at "${root}" nests directories deeper than the reader follows; flatten the tree the error names.`;
		default:
			return `Something under the bundle root "${root}" could not be read; check the permissions of the file the error names, or the checkout holding the bundle.`;
	}
};

/** A failed run as the refusal that names the bundle it came from, when it names one. @internal */
export const runRefusal = (set: BundleSet) => (cause: RevalidateError) => {
	// A bundle that fails to load names its root; say which bundle that is.
	const root = "root" in cause && typeof cause.root === "string" ? cause.root : undefined;
	const name = root === undefined ? undefined : set.bundles.find((entry) => entry.root === root)?.name;
	const remediation = { hint: loadHint(cause, root) };
	const described = describeFailure(cause);
	return ToolRefusal.refuse(
		// An error of a bundle reads by whose it is; one that names none is the run's own and cannot be attributed.
		name === undefined
			? unattributedLine(described)
			: `bundle "${name}": ${bundleText(described, isOwnName(set, name))}`,
		remediation,
	);
};

/**
 * The checks of the set itself (whether the local config is tracked, whether a public file names a private bundle's
 * concept, what a checkout has left over), by the ids `EngineOptions.disabledChecks` reads: a call that names one bundle
 * reports none of them, so it does not run them. The bundle's own untracked-resource check stays on.
 */
const SET_CHECKS: ReadonlySet<string> = new Set([
	"config-local-tracked",
	"private-concept-named",
	"checkout-unsettled",
]);

/**
 * Resolves the project's folder on a fresh engine, hands any `documents` to it as open buffers and runs the chosen bundle
 * (or, with `all`, every bundle of the set) through it (`resolveFolderSet`, `openDocuments`, `runEntries`: the recipe the
 * CLI's `validate` runs), so the references into the other bundles are checked and every finding reads as the
 * CLI's does. The envelope is the engine's `setEnvelope` over `collectSet`, the one builder the CLI's `--format json`
 * calls too. A selection the set cannot answer is a refusal envelope on the success channel; the project's own bundle
 * declared but absent, a config that will not load and a bundle that fails to load stay a `ToolRefusal`. `success` is
 * `JsonEnvelope`, imported from `@okfit/engine` and used verbatim (N-35's own carve-out: data reuse, not envelope
 * reuse); `JsonErrorEnvelope` is never returned -- that is the CLI's stdout convention for an exit-3 infrastructure
 * failure, and here that failure is a typed `McpToolError` instead, so `forDiagnostics`' `0 | 1 | 2` result is always
 * reachable. `okfitVersion` is `MCP_VERSION`, not `CLI_VERSION` (J-2): the field names the package that produced the
 * report, and `producer` says which package that is so a reader comparing this report with `okfit validate --format
 * json` does not read the two versions as drift (okfit #75). `distribution` is whatever `ServerLayer` was given
 * (okfit #137) -- `null` unless the launching bin came through `@okfit/plugin`. A bundle named is `named`, so the
 * findings of the set itself (a tracked local config, a checkout that could not be resolved) are left out, as for `okfit
 * validate --bundle`, and git is not asked for them; with no bundle named, or with `all`, they are reported, as `okfit validate` does.
 *
 * @internal
 */
export const handleValidateBundle = (projectRoot: string, params: ValidateBundleParams, distribution?: Distribution) =>
	Effect.gen(function* () {
		const all = params.all === true;
		if (all && params.bundle !== undefined) return conflictingInputs(["all", "bundle"]);
		if (all && params.documents !== undefined) return conflictingInputs(["all", "documents"]);
		// One engine for the call, built in its scope: it holds no last good value, so a rejected config fails the call as
		// the CLI's run does. The folder is resolved once; the documents are then handed to the engine as open buffers.
		const engine = yield* makeEngine(params.bundle === undefined ? {} : { disabledChecks: SET_CHECKS });
		// The instant is read once: the folder is resolved and the run is made at the same time.
		const now = yield* resolveNow(params.now);
		const { set } = yield* resolveServedFolder(engine, projectRoot, { now, tier: "full" });
		// The entry says which declared checkout (if any) holds the bundle: the git trust the run reads it under.
		const chosen = all ? undefined : yield* selectEntry(set, params.bundle);
		if (chosen !== undefined && isBundleRefusal(chosen)) return chosen;
		const bundles = chosen === undefined ? set.bundles : [chosen];
		yield* openDocuments(engine, chosen === undefined ? set.projectRoot : chosen.root, params.documents ?? [], {
			now,
		}).pipe(
			Effect.mapError((cause) => {
				const remediation = {
					hint: "Give each document path relative to the bundle root, in posix form, naming a .md file once (for example metrics/churn.md).",
				};
				return ToolRefusal.refuse(cause.message, remediation);
			}),
		);
		const result = yield* runEntries(engine, projectRoot, bundles, {
			now,
			tier: "full",
			// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
			...(params.target === undefined ? {} : { target: params.target }),
			...(params.refresh === true ? { refresh: true } : {}),
		}).pipe(Effect.mapError(runRefusal(set)));
		// The own bundle's run already loaded it: tell the server, so a concept added since boot is listed. Stand-in
		// documents are not on disk, so a run that was given any never reports a bundle that includes them.
		if (params.documents === undefined) {
			const ownRun = result.runs.find((run) => isOwnName(set, run.entry.name));
			if (ownRun !== undefined && Option.isSome(ownRun.result))
				yield* (yield* OwnBundleLoaded)(ownRun.result.value.bundle);
		}
		// Naming one bundle asks about that bundle only, so the findings of the set itself are left out; with none named
		// (or with `all`) they are reported, as `okfit validate` does.
		const collected = collectSet(
			{ ...result, issues: params.bundle === undefined ? result.issues : [] },
			yield* Path.Path,
			// A run over the set leaves a mounted code repository's findings to that repository, as `okfit validate` does.
			{ listed: chosen !== undefined },
		);
		// A finding of a mounted bundle quotes keys, paths and names from another repository's files: plain, capped text only.
		// A check that failed on several documents says so once, on the first (the report is not narrowed to documents here:
		// `documents` only stands in for files, so every finding of the bundle is in it).
		const diagnostics = foldCheckFailures(collected.diagnostics.map(cleanFinding(ownNameOf(set))));
		const envelope = setEnvelope({
			okfitVersion: MCP_VERSION,
			producer: "@okfit/mcp",
			set,
			result,
			collected,
			diagnostics,
			exitCode: forDiagnostics(diagnostics),
			// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
			...(params.target === undefined ? {} : { target: params.target }),
			...(distribution === undefined ? {} : { distribution }),
		});
		return cleanEnvelopePaths(envelope);
	}).pipe(Effect.scoped);
