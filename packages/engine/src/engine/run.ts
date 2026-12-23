import type { DateTime, FileSystem, Path } from "effect";
import { Effect, Option } from "effect";
import type { ResolvedProjectConfig } from "../config/resolve.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { DocumentPathError } from "../errors.js";
import type { DocumentInput } from "../overlay/documents.js";
import { checkDocuments } from "../overlay/documents.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import type { SetRunResult } from "../validate/runSet.js";
import type { Engine } from "./Engine.js";
import type { EngineOutcome, FolderError, FolderInput } from "./events.js";

/**
 * Adds `folder` to the engine, or resolves it again, in one event that validates nothing, and answers what it resolved
 * to.
 *
 * @remarks
 * The event runs on `tier`, and the tier matters: on the `full` tier the event that resolves the folder is the one that
 * publishes the set's own findings (`config-local-tracked`), which a later `runEntries` on the same tier reads back. The
 * roots of the set are not known until the folder resolves, so a front end selects its entries (`selectBundles`) over
 * the `set` this returns and hands them to {@link runEntries}. Fails with the folder's own error when it is `Failed`;
 * `engine.folder` then holds the state, whose `site` says which phase failed and which path the error names.
 *
 * @public
 */
export const resolveFolderSet = (
	engine: Engine,
	folder: FolderInput,
	options: { readonly now: DateTime.Utc; readonly tier: RevalidateTier },
): Effect.Effect<
	{ readonly resolved: ResolvedProjectConfig; readonly set: BundleSet; readonly outcome: EngineOutcome },
	FolderError
> =>
	Effect.gen(function* () {
		const outcome = yield* engine.dispatch({
			changes: [{ _tag: "FolderAdded", folder }],
			now: options.now,
			tier: options.tier,
			validate: "none",
		});
		const state = Option.getOrUndefined(yield* engine.folder(folder.folder));
		if (state === undefined) return yield* Effect.die(new Error("the engine holds no state for the folder"));
		if (state._tag === "Failed") return yield* Effect.fail(state.error);
		return { resolved: state.resolved, set: state.set, outcome };
	});

/**
 * Hands `documents` to the engine as open buffers, so the runs that follow read them in place of the files on disk.
 *
 * @remarks
 * Makes every check `provideDocuments` makes, each path resolved once: its lexical rules, duplicates, and the
 * parent directory existing on the ambient `FileSystem`. A bad path fails with the `DocumentPathError` `provideDocuments`
 * raises for it, before anything is dispatched. Then one event opens every document (the absolute path the check
 * resolved, and the text): it validates nothing, runs on the `edit` tier and opens no span. An empty list checks nothing
 * and dispatches nothing. `root` is the bundle root the paths are relative to; `now` stamps the event.
 *
 * @public
 */
export const openDocuments = (
	engine: Engine,
	root: string,
	documents: ReadonlyArray<DocumentInput>,
	options: { readonly now: DateTime.Utc },
): Effect.Effect<void, DocumentPathError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		if (documents.length === 0) return;
		const checked = yield* checkDocuments(root, documents);
		yield* engine.dispatch({
			changes: checked.map(({ path, text }) => ({ _tag: "DocumentOpened" as const, path, text })),
			now: options.now,
			tier: "edit",
			validate: "none",
		});
	});

/**
 * Validates the present `entries` of a resolved folder in one event, and reads the folder's run for all of `entries`.
 *
 * @remarks
 * The event changes nothing and validates the roots of the entries whose `state` is `present`, on `tier` and against
 * `target` when given. A bundle that fails fails the run with its error, the first in the order of `entries`, as `runSet`
 * does. A bundle the engine refused is not a failure: its finding is already in the folder's run. The folder must have
 * been resolved on the same engine ({@link resolveFolderSet}), and `folder` must be the same folder given to it: the
 * engine keys its folders through `path.resolve`, so a relative spelling resolves against the process's working
 * directory, and a spelling that resolves elsewhere names a folder the engine does not hold. An engine that holds no run
 * for it is a defect.
 *
 * @public
 */
export const runEntries = (
	engine: Engine,
	folder: string,
	entries: ReadonlyArray<BundleEntry>,
	options: {
		readonly now: DateTime.Utc;
		readonly tier: RevalidateTier;
		readonly target?: string;
		/** A refresh request for the event: every opaque check runs. @internal */
		readonly refresh?: boolean;
	},
): Effect.Effect<SetRunResult, RevalidateError> =>
	Effect.gen(function* () {
		const outcome = yield* engine.dispatch({
			changes: [],
			now: options.now,
			tier: options.tier,
			validate: entries.flatMap((entry) => (entry.state === "present" ? [entry.root] : [])),
			// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
			...(options.target === undefined ? {} : { target: options.target }),
			...(options.refresh === true ? { refresh: true } : {}),
		});
		for (const one of outcome.bundles.values()) if (one._tag === "Failed") return yield* Effect.fail(one.error);
		const run = Option.getOrUndefined(yield* engine.setRun(folder, entries));
		if (run === undefined) return yield* Effect.die(new Error("the engine gave no run for the folder"));
		return run;
	});
