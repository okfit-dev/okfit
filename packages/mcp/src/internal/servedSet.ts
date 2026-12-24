import type { Git } from "@effected/git";
import { ErrorText, UntrustedText } from "@effected/kit";

import { ToolRefusal } from "@effected/mcp-kit";

import type { AppDirs, Xdg } from "@effected/xdg";
import type { LoadedBundle, OkfitConfig } from "@okfit/core";
import { Bundle } from "@okfit/core";

import type {
	BundleEntry,
	BundleSet,
	Engine,
	FolderInput,
	LoadedSet,
	ProfileResolver,
	ReferenceContext,
	ResolvedProjectConfig,
	RevalidateTier,
} from "@okfit/engine";
import {
	chooseBundle,
	describeFolderError,
	loadSet,
	provideConfig,
	referenceContextFor,
	resolveBundleSet,
	resolveFolderSet,
	resolveProjectConfig,
} from "@okfit/engine";

import type { DateTime, FileSystem, Path } from "effect";
import { Context, Effect, Option } from "effect";
import { McpSchema } from "effect/ai";
import type { Digest } from "effect/crypto";
import { answeredRoots } from "./answeredRoots.js";

import type { BundleRefusalEnvelope } from "./bundleRefusal.js";
import { isBundleRefusal, refusalFor, toToolRefusal } from "./bundleRefusal.js";

import { bundleText, unattributedLine } from "./untrustedText.js";

const CONFIG_HINT =
	"Check the project's .okfit.toml, okfit.toml, or .config/okfit.toml for a syntax or schema error; remove it to fall back to defaults.";

const PLACEMENT_HINT =
	"The project's [bundle] path goes through a link stored in a declared checkout that leaves it; point [bundle] path at the bundle's own directory, or fix the checkout's link.";

/**
 * Everything a tool needs about the one bundle it acts on, reloaded on every call (N-9).
 *
 * @internal
 */
export interface ToolContext {
	/** `set.projectRoot`: where the project's config was found from, not the directory the server was given. */
	readonly projectRoot: string;
	/** The chosen bundle. */
	readonly entry: BundleEntry;
	/** `entry.name`. */
	readonly name: string;
	/** `entry.root`. */
	readonly bundleRoot: string;
	/** Whether the chosen bundle is the project's own: its text reads as written, a mounted bundle's is flattened. */
	readonly own: boolean;
	/** The bundle's governing config. */
	readonly config: OkfitConfig;
	readonly profile: BundleEntry["profile"];
	readonly bundle: LoadedBundle;
	/** `read` when a declared checkout with `access = "read"` contains the bundle: the write tool refuses it. */
	readonly access: BundleEntry["access"];
}

/**
 * A failed config resolution as the one refusal every tool gives for it, by whose files the failed step read. The
 * `project`'s own config files read in full, with the tool that shows the vocabulary the config declares; the errors of the
 * `set` quote the project's config and may quote a checkout's root config, so they are one plain line with no tool.
 */
const configRefusal = (text: string, step: "project" | "set"): ToolRefusal =>
	step === "set"
		? ToolRefusal.refuse(unattributedLine(text), { hint: CONFIG_HINT })
		: ToolRefusal.refuse(text, { hint: CONFIG_HINT, suggestedTool: "describe_vocabulary" });

/**
 * The project's resolved config and the bundle set it describes, fresh, for one call, with every failure collapsed to a
 * `ToolRefusal`. The set is the engine's: every path in it was placed by the checkout boundary rule, so nothing here
 * computes a bundle root another way.
 *
 * @internal
 */
export const resolveProject = (
	projectRoot: string,
): Effect.Effect<
	{ readonly resolved: ResolvedProjectConfig; readonly set: BundleSet },
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest
> =>
	Effect.gen(function* () {
		const resolved = yield* resolveProjectConfig({
			pathArg: Option.none(),
			explicitConfigPath: Option.none(),
			cwd: projectRoot,
		}).pipe(
			provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: projectRoot }),
			Effect.mapError((cause) => configRefusal(ErrorText.describe(cause), "project")),
		);
		const set = yield* resolveBundleSet(resolved).pipe(
			Effect.mapError((cause) => configRefusal(ErrorText.describe(cause), "set")),
		);
		return { resolved, set };
	});

/** The set alone of {@link resolveProject}. @internal */
export const resolveSet = (projectRoot: string) => Effect.map(resolveProject(projectRoot), ({ set }) => set);

/**
 * Resolves the project's folder on `engine` (config discovered from `projectRoot`, no `--config`, the local file merged)
 * in one event that validates nothing, and answers what it resolved to; a failure is a `ToolRefusal` with the hint and the
 * suggested tool {@link resolveSet} gives for the same cause. The text of a read that failed is led by the phase the
 * engine's site for the folder names, and can word the failed read itself another way. A call resolves its folder
 * once: the engine it is given is the call's own, built in its scope.
 *
 * @internal
 */
export const resolveServedFolder = (
	engine: Engine,
	projectRoot: string,
	options: { readonly now: DateTime.Utc; readonly tier: RevalidateTier },
) => {
	const folder: FolderInput = {
		folder: projectRoot,
		resolve: { pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: projectRoot },
		discoveryCwd: projectRoot,
	};
	return resolveFolderSet(engine, folder, options).pipe(
		Effect.catch((cause) =>
			Effect.gen(function* () {
				const state = Option.getOrUndefined(yield* engine.folder(folder.folder));
				// The engine holds the failure it just raised; should it not, the text is read as another repository's.
				const phase = state?._tag === "Failed" ? state.site.phase : "bundle-set";
				return yield* configRefusal(describeFolderError(cause, phase), phase === "bundle-set" ? "set" : "project");
			}),
		),
	);
};

/**
 * The one bundle a call acts on: `bundle` by exact name, else the project's own bundle, else the only present one.
 * A selection the set cannot answer is a `BundleRefusalEnvelope` (data for the agent to branch on); the project's own
 * bundle declared but not present is today's `ToolRefusal`, since the project's own bundle is what the config says
 * this server serves. `allowAbsentOwn` lets a caller that never reads the directory answer for it anyway; an `invalid`
 * own bundle is refused regardless.
 *
 * @internal
 */
export const selectEntry = (
	set: BundleSet,
	bundle: string | undefined,
	options?: { readonly allowAbsentOwn?: boolean },
): Effect.Effect<BundleEntry | BundleRefusalEnvelope, ToolRefusal> => {
	const choice = chooseBundle(set, Option.fromNullishOr(bundle), { preferOwn: true });
	if (choice._tag === "Chosen") return Effect.succeed(choice.entry);
	if (choice._tag === "NotPresent" && Option.isSome(set.own) && set.own.value.name === choice.entry.name) {
		const { entry } = choice;
		// A caller that never reads the directory (describe_vocabulary) answers for an own bundle `okfit init` has yet to create.
		if (options?.allowAbsentOwn === true && entry.state === "not-mounted") return Effect.succeed(entry);
		return Effect.fail(
			entry.state === "invalid"
				? ToolRefusal.refuse(unattributedLine(entry.issues[0]?.message ?? "the bundle's path leaves a checkout"), {
						hint: PLACEMENT_HINT,
					})
				: ToolRefusal.refuse(
						`The bundle root "${UntrustedText.verbatim(entry.root)}" does not exist or could not be read.`,
						{
							hint: "Check the config's [bundle].path, or run `okfit init`.",
						},
					),
		);
	}
	return Effect.succeed(refusalFor(choice, set.projectRoot));
};

const loadError = (entry: BundleEntry, isOwn: boolean) => (cause: { readonly message: string }) => {
	// A path in a hint stays recognisable: only the characters an agent must not read are removed.
	const root = UntrustedText.verbatim(entry.root);
	return ToolRefusal.refuse(bundleText(cause.message, isOwn), {
		hint: isOwn
			? `The bundle root "${root}" does not exist or could not be read; check the config's [bundle].path, or run \`okfit init\`.`
			: `The bundle root "${root}" does not exist or could not be read; check the checkout holding bundle "${entry.name}".`,
	});
};

const contextOf = (
	{ projectRoot }: BundleSet,
	entry: BundleEntry,
	bundle: LoadedBundle,
	own: boolean,
): ToolContext => ({
	projectRoot,
	entry,
	own,
	name: entry.name,
	bundleRoot: entry.root,
	config: entry.config,
	profile: entry.profile,
	bundle,
	access: entry.access,
});

/**
 * What a tool call tells the server when it loads the project's own bundle: the toolkit installs a per-call observer
 * and, after the call answers, adds the resources of any concept the bundle gained. The default does nothing, so a
 * caller outside a tool call (a resource read, a test) is unaffected.
 *
 * @internal
 */
export const OwnBundleLoaded = Context.Reference<(bundle: LoadedBundle) => Effect.Effect<void>>(
	"@okfit/mcp/OwnBundleLoaded",
	{ defaultValue: () => () => Effect.void },
);

/**
 * The name of the project's own bundle in `set`, if it has one.
 *
 * @internal
 */
export const ownNameOf = (set: BundleSet): string | undefined =>
	Option.getOrUndefined(Option.map(set.own, (own) => own.name));

/**
 * Whether the bundle called `name` is the project's own.
 *
 * @internal
 */
export const isOwnName = (set: BundleSet, name: string): boolean => ownNameOf(set) === name;

const isOwn = (set: BundleSet, entry: BundleEntry) => isOwnName(set, entry.name);

/** The set, fresh, and the one bundle of it a call acts on: `selectEntry`'s answer, with the set it chose from. */
const chooseFrom = (projectRoot: string, bundle: string | undefined) =>
	Effect.gen(function* () {
		const set = yield* resolveSet(projectRoot);
		const entry = yield* selectEntry(set, bundle);
		return isBundleRefusal(entry) ? entry : { set, entry };
	});

/**
 * Resolve the set and load the chosen bundle, fresh, for one tool call (N-9). No cache and no `reload` tool: correct
 * under mid-session edits and trivially testable. A refusal envelope comes back unchanged for the caller to return.
 *
 * @internal
 */
export const loadContext = (
	projectRoot: string,
	bundle: string | undefined,
): Effect.Effect<
	ToolContext | BundleRefusalEnvelope,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest
> =>
	Effect.gen(function* () {
		const picked = yield* chooseFrom(projectRoot, bundle);
		if (isBundleRefusal(picked)) return picked;
		const { set, entry } = picked;
		const own = isOwn(set, entry);
		const loaded = yield* Bundle.load({ root: entry.root }).pipe(Effect.mapError(loadError(entry, own)));
		if (own) yield* (yield* OwnBundleLoaded)(loaded);
		return contextOf(set, entry, loaded, own);
	});

/**
 * {@link loadContext} for a call whose answer follows references into the other bundles of the set: every present
 * bundle is loaded once (the chosen one included), and the chosen bundle's reference context is built over them.
 *
 * @internal
 */
export const loadContextWithReferences = (
	projectRoot: string,
	bundle: string | undefined,
): Effect.Effect<
	| (ToolContext & { readonly set: BundleSet; readonly loaded: LoadedSet; readonly references: ReferenceContext })
	| BundleRefusalEnvelope,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest
> =>
	Effect.gen(function* () {
		const picked = yield* chooseFrom(projectRoot, bundle);
		if (isBundleRefusal(picked)) return picked;
		const { set, entry } = picked;
		const own = isOwn(set, entry);
		const loaded = yield* loadSet(set).pipe(Effect.mapError(loadError(entry, own)));
		const chosen = loaded.loaded.get(entry.root);
		if (chosen !== undefined && own) yield* (yield* OwnBundleLoaded)(chosen.bundle);
		if (chosen === undefined) {
			return yield* ToolRefusal.refuse(`bundle "${entry.name}" was not loaded`, {
				hint: "Call the tool again; the bundle changed while the set was read.",
			});
		}
		return {
			...contextOf(set, entry, chosen.bundle, own),
			set,
			loaded,
			references: referenceContextFor(entry, loaded),
		};
	});

/**
 * Ends the message of a failed resource read with the roots it was made for, which a result has in its `_meta`: the
 * server passes on no other part of a resource's error. The set is resolved again to say so, and one that does not
 * resolve names none.
 *
 * @internal
 */
export const namingRoots =
	(projectRoot: string) =>
	<A, R>(read: Effect.Effect<A, ToolRefusal | McpSchema.InternalError, R>) =>
		Effect.catch(read, ({ message }) =>
			Effect.flatMap(Effect.option(resolveSet(projectRoot)), (resolved) => {
				if (Option.isNone(resolved)) return Effect.fail(new McpSchema.InternalError({ message }));
				const own = Option.getOrNull(Option.map(resolved.value.own, ({ root }) => root));
				const { project_root, bundle_root } = answeredRoots(resolved.value, own);
				return Effect.fail(
					new McpSchema.InternalError({
						message: `${message} (project_root: ${project_root}, bundle_root: ${bundle_root ?? "none"})`,
					}),
				);
			}),
		);

/**
 * The project's own bundle, loaded: `None` when the config describes none. An own bundle that is declared but not
 * present fails as it always did (a `ToolRefusal` naming the root or the link), so the resources keep refusing it with
 * the same words. For the resources, which serve the own bundle only. It loads the bundle alone, not through the
 * engine: an engine of the call's own would hold no bundle from an earlier read, and would validate the whole bundle,
 * and load every bundle the own bundle references, to hand back what one `Bundle.load` reads.
 *
 * @internal
 */
export const loadOwnContext = (
	projectRoot: string,
): Effect.Effect<
	Option.Option<ToolContext>,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest
> =>
	Effect.gen(function* () {
		const set = yield* resolveSet(projectRoot);
		if (Option.isNone(set.own)) return Option.none();
		const entry = yield* selectEntry(set, set.own.value.name);
		// The own bundle is chosen by its name, so it is never a refusal envelope.
		if (isBundleRefusal(entry)) return yield* toToolRefusal(entry);
		const loaded = yield* Bundle.load({ root: entry.root }).pipe(Effect.mapError(loadError(entry, true)));
		return Option.some(contextOf(set, entry, loaded, true));
	});
