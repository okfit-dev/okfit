import type { FileDigest } from "@okfit/core";
import { readConfinedPrefix } from "@okfit/core";
import { Effect } from "effect";
import { Derivation } from "../provenance/Derivation.js";

/** The largest cited file a digest is taken of. A larger one is not read past the bound. @internal */
export const MAX_CITED_BYTES = 1024 * 1024;

/** How every Git LFS pointer starts, and the size none of them reaches (the LFS specification, "The Pointer"). */
const LFS_POINTER = new TextEncoder().encode("version https://git-lfs.github.com/spec/v1");
const LFS_POINTER_MAX = 1024;

const isLfsPointer = (bytes: Uint8Array): boolean =>
	bytes.length < LFS_POINTER_MAX && LFS_POINTER.every((byte, index) => bytes[index] === byte);

const CR = 0x0d;
const LF = 0x0a;

/** `bytes` with each CRLF as LF, so a checkout with Windows line endings gives the digest every other one does. */
const foldNewlines = (bytes: Uint8Array): Uint8Array => {
	if (!bytes.includes(CR)) return bytes;
	const out = new Uint8Array(bytes.length);
	let length = 0;
	for (let at = 0; at < bytes.length; at++) {
		if (bytes[at] === CR && bytes[at + 1] === LF) continue;
		out[length++] = bytes[at] as number;
	}
	return out.subarray(0, length);
};

/**
 * The digest {@link fileDigest} gives a file that holds `text`, for a version read from git.
 *
 * @internal
 */
export const textDigest = (text: string) => Derivation.digestBytes(foldNewlines(new TextEncoder().encode(text)));

const none = (reason: Extract<FileDigest, { readonly _tag: "None" }>["reason"]): FileDigest => ({
	_tag: "None",
	reason,
});

/**
 * The digest of the file `target`, confined to `root`: what both `okfit verify` and the `cited-code` check take, so one
 * file has one digest. At most {@link MAX_CITED_BYTES} are read; a FIFO, a socket or a device is never opened, no link is
 * followed out of `root`, and nothing but the file system is asked. It never fails: a file with no digest says why.
 *
 * @internal
 */
export const fileDigest = Effect.fnUntraced(
	function* (root: string, target: string) {
		const { bytes, size } = yield* readConfinedPrefix(root, target, MAX_CITED_BYTES + 1);
		if (Math.max(bytes.length, size) > MAX_CITED_BYTES) return none("too-large");
		if (isLfsPointer(bytes)) return none("lfs-pointer");
		return { _tag: "Digest", digest: yield* Derivation.digestBytes(foldNewlines(bytes)) } satisfies FileDigest;
	},
	Effect.catchTags({
		ConfinementError: ({ reason }) => Effect.succeed(none(reason === "not-regular" ? "not-regular" : "unreadable")),
		PlatformError: () => Effect.succeed(none("unreadable")),
	}),
);
