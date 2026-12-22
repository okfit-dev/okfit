import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import type { Access, ActorPattern, BundleLoadError } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import type { BundleEntry, BundleSet } from "@okfit/engine";
import { planVerifySet } from "@okfit/engine";
import type { ContentUnhashableError } from "@okfit/profiles";
import { Derivation } from "@okfit/profiles";
import { DateTime, Effect, Layer, Option } from "effect";
import { entryOf } from "./entry.js";
import { TestPlatform } from "./platform.js";

export const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");

export const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	types: { Decision: { require_verified: true }, Module: { require_verified: true } },
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});

/** A fake `Git` whose identity resolves to `human:ada`. */
export const platform = Layer.mergeAll(
	Git.layerTest({
		configGet: (_cwd: string, key: string) =>
			Effect.succeed(
				key === "user.name"
					? Option.some("Ada")
					: key === "user.email"
						? Option.some("ada@example.com")
						: Option.none(),
			),
	}),
	TestPlatform,
);

const concept = (type: string, title: string, extra = "", description?: string): string =>
	`---\ntype: ${type}\ntitle: ${title}\n${description === undefined ? "" : `description: ${description}\n`}${extra}---\n\n# ${title}\n`;

/** Where a fixture puts the content digest `bindFixtures` fills in. */
export const DIGEST = "__DIGEST__";

export const FILES: ReadonlyArray<readonly [string, string]> = [
	["decisions/a.md", concept("Decision", "Alpha", "status: draft\n", "first choice")],
	["decisions/b.md", concept("Decision", "Beta")],
	[
		"decisions/c.md",
		concept(
			"Decision",
			"Gamma",
			`verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:ada\n    at: 2026-09-01T00:00:00Z\n    content: ${DIGEST}\n`,
		),
	],
	["modules/m.md", concept("Module", "Mu", "verified:\n  - by: human:bob\n    at: 2026-09-01T00:00:00Z\n")],
];

/** A temp bundle with `files`, removed afterwards. */
export const withBundle = <A, E, R>(
	files: ReadonlyArray<readonly [string, string]>,
	body: (root: string) => Effect.Effect<A, E, R>,
) =>
	Effect.acquireUseRelease(
		Effect.gen(function* () {
			const root = yield* Effect.promise(async () => {
				const dir = await mkdtemp(join(tmpdir(), "okfit-picker-"));
				for (const [name, text] of files) {
					await mkdir(join(dir, name, ".."), { recursive: true });
					await writeFile(join(dir, name), text);
				}
				return dir;
			});
			// Fixtures that carry a DIGEST placeholder get their real content digest.
			yield* bindFixtures(
				root,
				files.filter(([, text]) => text.includes(DIGEST)).map(([name]) => name),
			);
			return root;
		}),
		body,
		(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
	);

export const read = (root: string, file: string) => Effect.promise(() => readFile(join(root, file), "utf8"));

/** Adds a line to a bundle file, as an editor would while a screen is up. */
export const appendLine = (root: string, file: string, line: string) =>
	Effect.promise(() => appendFile(join(root, file), `\n${line}\n`));

/** Replaces {@link DIGEST} in the named bundle files with each concept's real content digest (it excludes `integrity`). */
export const bindFixtures = (root: string, names: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const bundle = yield* Bundle.load({ root });
		for (const name of names) {
			const loaded = [...bundle.concepts.values()].find((entry) => entry.path === name);
			if (loaded === undefined) return yield* Effect.die(new Error(`no concept ${name}`));
			const digest = yield* Derivation.contentDigest(loaded.frontmatter.raw, loaded.document.source);
			const text = yield* Effect.promise(() => readFile(join(root, name), "utf8"));
			yield* Effect.promise(() => writeFile(join(root, name), text.replaceAll(DIGEST, digest)));
		}
	}).pipe(Effect.provide(TestPlatform));

/** The real `Git` (history and identity read from the temp repository) over Node's services. */
export const repoPlatform = Git.layer.pipe(Layer.provideMerge(TestPlatform));

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" };

const git = (cwd: string, args: ReadonlyArray<string>, date?: string): void => {
	execFileSync("git", [...args], {
		cwd,
		env: date === undefined ? GIT_ENV : { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
		stdio: "pipe",
	});
};

/** The line appended to `decisions/c.md` after its commit, so its verification drifts (content-changed). */
export const DRIFT_EDIT = "An edit after the verification.";

/**
 * {@link FILES} in a git repository whose identity is Ada: committed before
 * `decisions/c.md`'s binding (2026-09-01), then `decisions/c.md` edited, so the
 * picker offers it again as drifted, with a diff to preview.
 */
export const withDriftedRepoBundle = <A, E, R>(body: (root: string) => Effect.Effect<A, E, R>) =>
	withBundle(FILES, (root) =>
		Effect.gen(function* () {
			git(root, ["-c", "init.defaultBranch=main", "init", "-q"]);
			git(root, ["config", "user.name", "Ada"]);
			git(root, ["config", "user.email", "ada@example.com"]);
			// The picker's own Git reads the ambient config: shadow a developer's global okfit.actor.
			git(root, ["config", "okfit.actor", "human:ada"]);
			git(root, ["config", "commit.gpgsign", "false"]);
			git(root, ["add", "-A"]);
			git(root, ["commit", "-q", "-m", "bundle"], "2026-08-31T00:00:00Z");
			const file = join(root, "decisions/c.md");
			yield* Effect.promise(async () => writeFile(file, `${await readFile(file, "utf8")}\n${DRIFT_EDIT}\n`));
			return yield* body(root);
		}),
	);

/** A bundle of the picker tests: `root` is also its project root, and the actor rules are {@link config}'s. */
export const bundleEntry = (root: string, name: string, access: Access = "read-write"): BundleEntry =>
	entryOf(root, access, { name, config });

/** The slice of a set the picker reads: where relative paths start. Every temp bundle sits beside the others. */
export const setOf = (entries: ReadonlyArray<BundleEntry>): BundleSet =>
	({ projectRoot: dirname(entries[0]?.root ?? "/"), bundles: entries, checkouts: [] }) as unknown as BundleSet;

/** What bare `okfit verify` lists over `entries`: the engine's plan with its own empty line and title. */
export const unverifiedSource = (
	entries: ReadonlyArray<BundleEntry>,
	over: { readonly at?: DateTime.Utc; readonly now?: DateTime.Utc } = {},
) => ({
	plan: planVerifySet({ entries, candidates: "unverified", dryRun: false, ...over }),
	empty: (by: string) => `nothing to verify: every require_verified concept is already attested by ${by}`,
	message: "Attest which concepts?",
});

/**
 * Text a mounted bundle could carry, one of each kind the kit's `UntrustedText` removes or turns into a space: an
 * escape sequence, a bidi override and isolate, a TAG character, a byte order mark, a word joiner, a zero-width space,
 * a wide space, a line break and a Unicode line separator.
 */
export const HOSTILE = [
	"evil",
	String.fromCharCode(0x1b),
	"[31m",
	String.fromCodePoint(0x202e),
	String.fromCodePoint(0xe0041),
	String.fromCodePoint(0x2066),
	String.fromCodePoint(0xfeff),
	String.fromCodePoint(0x2060),
	String.fromCodePoint(0x200b),
	String.fromCodePoint(0x3000),
	"\nforged",
	String.fromCodePoint(0x2028),
	"second",
].join("");

/** The characters of {@link HOSTILE} that are not letters, as code points. */
export const HOSTILE_CODE_POINTS: ReadonlyArray<number> = [
	0x1b, 0x202e, 0xe0041, 0x2066, 0xfeff, 0x2060, 0x200b, 0x3000, 0x0a, 0x2028,
];

/**
 * No character the kit's `UntrustedText` removes or turns into a space survives in `text`: no control, line break,
 * bidi control, TAG, invisible or blank-filler character, and no white space but an ASCII space.
 */
export const isCleanLine = (text: string): boolean =>
	[...text].every((char) => {
		const code = char.codePointAt(0) ?? 0;
		return (
			!UntrustedText.isControl(code) &&
			!UntrustedText.isLineBreak(code) &&
			!UntrustedText.isBidiControl(code) &&
			!UntrustedText.isTag(code) &&
			!UntrustedText.isInvisible(code) &&
			!UntrustedText.isBlankFiller(code) &&
			(char === " " || !/\s/u.test(char))
		);
	});

/** Several temp bundles at once, one per file list, removed afterwards. */
export const withBundles = <A, E, R>(
	fileSets: ReadonlyArray<ReadonlyArray<readonly [string, string]>>,
	body: (roots: ReadonlyArray<string>) => Effect.Effect<A, E, R>,
	roots: ReadonlyArray<string> = [],
): Effect.Effect<A, E | ContentUnhashableError | BundleLoadError, R> => {
	const [files, ...rest] = fileSets;
	if (files === undefined) return body(roots);
	return withBundle(files, (root) => withBundles(rest, body, [...roots, root]));
};
