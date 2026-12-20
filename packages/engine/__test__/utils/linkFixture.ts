import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";

/** The timeout of a test over a path whose walk may never return: a hang fails the test at it instead of holding the run. */
export const HANG_TIMEOUT = 10_000;

/**
 * A real temp directory holding a bundle `root` and an `out` directory beside it, with every link shape a confined
 * read or write can meet: files and links that stay inside, leave the root, dangle inside, dangle outside, or loop.
 * The paths a test asks about are the keys of {@link linkCases}. Test-only.
 */
export const linkFixture = Effect.promise(async () => {
	const base = await realpath(await mkdtemp(join(tmpdir(), "okfit-links-")));
	const root = join(base, "root");
	const out = join(base, "out");
	await mkdir(join(root, "d"), { recursive: true });
	await mkdir(join(root, "real"));
	await mkdir(out);
	await writeFile(join(root, "real", "f.md"), "x");
	await writeFile(join(out, "o.md"), "o");
	await symlink(join(root, "nothere.md"), join(root, "dangIn.md"));
	await symlink(join(out, "nothere.md"), join(root, "dangOut.md"));
	await symlink(out, join(root, "outdir"));
	await symlink(join(root, "real"), join(root, "indir"));
	await symlink(join(root, "real", "f.md"), join(root, "okIn.md"));
	await symlink(join(out, "o.md"), join(root, "okOut.md"));
	await symlink(join(root, "real", "nothere.md"), join(root, "real", "inner.md"));
	await symlink("../../out/nothere.md", join(root, "real", "dangRelOut.md"));
	await symlink("../out/nothere.md", join(root, "dangRelOutTop.md"));
	await symlink("chain2.md", join(root, "chain1.md"));
	await symlink("nothere.md", join(root, "chain2.md"));
	await symlink("nothereDir", join(root, "dd"));
	await symlink("loop2", join(root, "loop1"));
	await symlink("loop1", join(root, "loop2"));
	// a dangling link whose text leads back to itself: `missing` is absent, so Node answers NotFound (never ELOOP) and a
	// walk that follows the text forever never returns
	await symlink("missing/../alias", join(root, "alias"));
	await symlink("missing/../grow/x", join(root, "grow"));
	return { root };
});

/**
 * The shapes, each with what a confined sync read answers (`sync`; a link that stays inside is `symlinked` since
 * sync never writes through a link, #534) and how `classifyLink` words a refusal
 * there (`classify`): the answers the implementation built on `relativeWithin` gave, held when the kit's
 * `AtomicFile.checkReadable` replaced it, and then when its own `linkLeads` did. The one exception is a link loop, which
 * used to fail with the loop's `PlatformError` and is now a link out, as `classifyLink`'s TSDoc always said.
 */
export const linkCases: ReadonlyArray<{
	readonly name: string;
	readonly relative: string;
	readonly sync: "text" | "absent" | "symlink-escape" | "symlinked";
	readonly classify: "Confined" | "Outside" | string;
}> = [
	{ name: "a plain missing file", relative: "plainMissing.md", sync: "absent", classify: "Confined" },
	{ name: "a missing file in a subdirectory", relative: "d/missing.md", sync: "absent", classify: "Confined" },
	{ name: "an existing file", relative: "real/f.md", sync: "text", classify: "Confined" },
	{
		name: "a dangling link pointing inside the root",
		relative: "dangIn.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a dangling link pointing outside the root",
		relative: "dangOut.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "an existing file under a directory that links out",
		relative: "outdir/o.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a missing file under a directory that links out",
		relative: "outdir/missing.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "an existing file under a directory that links in",
		relative: "indir/f.md",
		sync: "symlinked",
		classify: "real/f.md",
	},
	{
		name: "a missing file under a directory that links in",
		relative: "indir/missing.md",
		sync: "symlinked",
		classify: "real/missing.md",
	},
	{ name: "an existing file by a link in", relative: "okIn.md", sync: "symlinked", classify: "real/f.md" },
	{ name: "an existing file by a link out", relative: "okOut.md", sync: "symlink-escape", classify: "Outside" },
	{ name: "a link loop", relative: "loop1", sync: "symlink-escape", classify: "Outside" },
	{
		name: "a dangling link whose text leads back to itself (alias -> missing/../alias)",
		relative: "alias",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a dangling link whose text leads back to itself, growing (grow -> missing/../grow/x)",
		relative: "grow",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a dangling link as a directory component",
		relative: "dangIn.md/x",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a dangling link reached through a directory that links in",
		relative: "indir/inner.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a dangling link with relative text pointing out, under a directory that links in",
		relative: "indir/dangRelOut.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a dangling link with relative text pointing outside the root",
		relative: "dangRelOutTop.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a chain of two links whose second dangles",
		relative: "chain1.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
	{
		name: "a path below a dangling directory link, several levels deep",
		relative: "dd/y/z.md",
		sync: "symlink-escape",
		classify: "Outside",
	},
];
