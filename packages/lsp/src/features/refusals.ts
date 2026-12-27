import { UntrustedText } from "@effected/kit";
/**
 * Why a command cannot write the file it was asked to: the bundle is read-only, invalid, absent or the whole set
 * unresolved. Shared by the commands (a refusal is an `LspError` with structured `data`) and the code actions (a
 * read-only bundle's actions are withheld or disabled with the same reason).
 *
 * @packageDocumentation
 */

import { BundleReadOnlyError, assertFilesWritable, readOnlySource, untrustedLine } from "@okfit/engine";
import type { Path } from "effect";
import { Effect, FileSystem, Option } from "effect";

import { LspError } from "../errors.js";

import type { SessionHandle, SessionLookup, SessionRegistryShape } from "../session/registry.js";
import type { ReadOnlyLimit } from "../session/serving.js";
import { realSpelling } from "../session/userFiles.js";

/** The refusal kinds a client can branch on (`LspError.data._tag`). */
export type RefusalTag = "BundleReadOnly" | "BundleInvalid" | "NotInBundle" | "ConfigInvalid";

/** The `data` of a refusal's `LspError`. */
export interface RefusalData {
	readonly _tag: RefusalTag;
	/** The bundle the file is in, when the refusal names one. */
	readonly bundle?: string;
	/** The set's present bundle names (`[]` for `ConfigInvalid`). */
	readonly bundles: ReadonlyArray<string>;
}

/** The JSON-RPC "request failed" code every refusal uses. */
const REQUEST_FAILED = -32803;

/**
 * The text of the `BundleReadOnlyError` for the entry of `limit`, as one plain line, and which folder's config does not load
 * when the entry is of its last one that did.
 */
export const readOnlyReasonOf = ({ entry, unloaded }: ReadOnlyLimit): string => {
	const reason = untrustedLine(
		new BundleReadOnlyError({ bundle: entry.name, root: entry.root, ...readOnlySource(entry) }).message,
	);
	return unloaded === undefined
		? reason
		: `${reason} The config of the workspace folder ${untrustedLine(unloaded)} does not load, so its last one that did still holds.`;
};

/** {@link readOnlyReasonOf} what makes `handle`'s bundle read-only, which another folder than its own may hold. */
export const readOnlyReason = (handle: SessionHandle): string =>
	readOnlyReasonOf(handle.limit ?? { entry: handle.entry, unloaded: undefined });

/**
 * The paths a file is known by, as `SessionRegistryShape.fileLimit` takes them: as it is named, with its directory by real
 * path, and the file a link there leads to. That one is left out when it cannot be told: the link dangles or loops, or
 * nothing is there. Opens nothing.
 */
export const spellingsOf = (
	path: string,
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const real = yield* Effect.option(fs.realPath(path));
		return [...new Set([path, yield* realSpelling(path), ...Option.toArray(real)])];
	});

/**
 * Why the file at `path`, of `handle`'s bundle if any, cannot be written: the bundle is read-only, any folder of the
 * workspace has a bundle read-only that holds the file, or the file lies in one inside the bundle whose own config makes it
 * so. `undefined` when it can.
 *
 * @internal
 */
export const heldReason = (
	registry: SessionRegistryShape,
	handle: SessionHandle | undefined,
	path: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		if (handle?.access === "read") return readOnlyReason(handle);
		const spellings = yield* spellingsOf(path);
		const limit = yield* registry.fileLimit(spellings);
		if (limit !== undefined) return readOnlyReasonOf(limit);
		if (handle === undefined) return undefined;
		// The engine's guard looks at a file's directory alone, since its own writers refuse every link: an editor follows them.
		return yield* assertFilesWritable(handle.entry, spellings).pipe(
			Effect.match({ onSuccess: () => undefined, onFailure: (error) => untrustedLine(error.message) }),
		);
	});

const refusal = (message: string, data: RefusalData): LspError => new LspError({ code: REQUEST_FAILED, message, data });

/**
 * The `LspError` a command answers when the bundle of the file in `lookup` cannot be written, or `null` when it can.
 *
 * @internal
 */
export const writeRefusal = (lookup: SessionLookup): LspError | null => {
	const { resolution, choice } = lookup;
	if (resolution === undefined) {
		return refusal("the file is not in any bundle of this project; bundles: none", {
			_tag: "NotInBundle",
			bundles: [],
		});
	}
	if (resolution._tag === "Failed") {
		return refusal(UntrustedText.line(resolution.message, { limit: 2000 }), { _tag: "ConfigInvalid", bundles: [] });
	}
	const present = resolution.set.bundles.filter((entry) => entry.state === "present").map((entry) => entry.name);
	if (choice === undefined || choice._tag === "Outside") {
		return refusal(
			`the file is not in any bundle of this project; bundles: ${present.length === 0 ? "none" : present.join(", ")}`,
			{ _tag: "NotInBundle", bundles: present },
		);
	}
	if (choice._tag === "NotPresent") {
		const issues = choice.entry.issues.map((issue) => untrustedLine(issue.message)).join("; ");
		return refusal(
			`bundle "${untrustedLine(choice.entry.name)}" cannot be read: ${issues === "" ? "its config or path is refused" : issues}`,
			{ _tag: "BundleInvalid", bundle: choice.entry.name, bundles: present },
		);
	}
	if (Option.isNone(lookup.handle)) {
		return refusal(`bundle "${untrustedLine(choice.entry.name)}" cannot be read: its config or path is refused`, {
			_tag: "BundleInvalid",
			bundle: choice.entry.name,
			bundles: present,
		});
	}
	const handle = lookup.handle.value;
	return handle.access === "read"
		? refusal(readOnlyReason(handle), { _tag: "BundleReadOnly", bundle: handle.name, bundles: present })
		: null;
};

/** The refusal of a file of `lookup`'s bundle that `reason` keeps read-only. */
export const heldRefusal = (lookup: SessionLookup, reason: string): LspError =>
	refusal(reason, {
		_tag: "BundleReadOnly",
		...Option.match(lookup.handle, { onNone: () => ({}), onSome: ({ name }) => ({ bundle: name }) }),
		bundles:
			lookup.resolution?._tag === "Resolved"
				? lookup.resolution.set.bundles.filter(({ state }) => state === "present").map(({ name }) => name)
				: [],
	});

/**
 * {@link writeRefusal} for the file at `path`, and the same refusal when a bundle inside or around the file's own holds it
 * read-only ({@link heldReason}).
 *
 * @internal
 */
export const fileRefusal = (
	registry: SessionRegistryShape,
	lookup: SessionLookup,
	path: string,
): Effect.Effect<LspError | null, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const refused = writeRefusal(lookup);
		if (refused !== null) return refused;
		const reason = yield* heldReason(registry, Option.getOrUndefined(lookup.handle), path);
		return reason === undefined ? null : heldRefusal(lookup, reason);
	});
