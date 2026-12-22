import type { MemoryFileSystemFaults, MemoryFileSystemInterleave } from "@effected/memfs";

/** Every file system method a move may call. */
const EVERY_CALL = [
	"access",
	"exists",
	"lstat",
	"stat",
	"realPath",
	"readLink",
	"readDirectory",
	"readFile",
	"makeDirectory",
	"open",
	"rename",
	"writeFile",
	"remove",
	"symlink",
	"copy",
] as const;

/**
 * A memfs fault map that registers `change` on every file system method, so a test can count the calls a program makes,
 * or make a change at one of them, without depending on which call that is.
 */
export const faultEveryCall = (change: MemoryFileSystemInterleave): MemoryFileSystemFaults =>
	Object.fromEntries(EVERY_CALL.map((method) => [method, change])) as MemoryFileSystemFaults;
