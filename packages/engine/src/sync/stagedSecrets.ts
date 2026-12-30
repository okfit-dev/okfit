import { Git } from "@effected/git";
import { relativeWithin } from "@effected/walker";
import type { Diagnostic } from "@okfit/core";
import { Bundle } from "@okfit/core";
import { Effect, FileSystem, Option, Path } from "effect";
import { inBundleRepository } from "../provenance/RepositoryGit.js";
import { secretFindings } from "../secrets/findings.js";
import type { SecretsBundle, SecretsReader } from "../secrets/reader.js";
import type { SecretsStatus } from "../secrets/scanner.js";

/** What {@link stagedSecrets} found in one bundle. @public */
export interface StagedSecrets {
	/** `secret-detected` findings at the level the config gives each file. */
	readonly findings: ReadonlyArray<Diagnostic>;
	/** Whether the files could be scanned; `None` when the config turns the check off, or no Markdown file is staged. */
	readonly status: Option.Option<SecretsStatus>;
}

const NOTHING: StagedSecrets = { findings: [], status: Option.none() };

/**
 * The secrets a commit would take in: every staged Markdown file of the bundle, concept or not, as the index holds it, and
 * as the working tree does when that differs, since `sync --staged` adds a concept it stamps again. It writes nothing.
 *
 * @public
 */
export const stagedSecrets = Effect.fn("Sync.stagedSecrets")(function* (reader: SecretsReader, bundle: SecretsBundle) {
	const git = yield* Git;
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	// As `planSync` finds it: a hook's exported GIT_DIR never names the working directory the top level.
	const repoRoot = yield* git
		.repoRoot(bundle.root, { ignoreRepositoryEnv: true })
		.pipe(Effect.catchTag("NotARepositoryError", () => git.repoRoot(bundle.root)));
	const staged = new Set((yield* git.stagedChanges(repoRoot)).filter((file) => file.endsWith(".md")));
	if (staged.size === 0) return NOTHING;

	// A staged deletion has no index entry and an unmerged file has no one text to commit, so neither is read. Git may keep a
	// name composed that the disk spells decomposed, so names are compared composed and git is asked by its own spelling.
	const indexed = new Map<string, string>();
	for (const { path: rel, stage } of yield* git.lsFiles(repoRoot))
		if (stage === 0 && staged.has(rel)) indexed.set(rel.normalize("NFC"), rel);

	const files = new Map<string, string>();
	const realBundle = yield* fs.realPath(bundle.root);
	const prefix = path.relative(repoRoot, realBundle).split(path.sep).join("/").normalize("NFC");
	const lead = prefix === "" ? "" : `${prefix}/`;
	// A staged file the working tree no longer holds is still committed, so the names come from the index too, but for the ones
	// a bundle never holds: `okfit validate` could not show their findings.
	for (const [name, rel] of indexed) {
		if (!name.startsWith(lead)) continue;
		const file = name.slice(lead.length);
		if (!file.split("/").some((part) => part.startsWith(".") || part === "node_modules")) files.set(rel, file);
	}
	for (const file of (yield* Bundle.load({ root: bundle.root })).files) {
		if (!file.endsWith(".md")) continue;
		const real = yield* Effect.option(fs.realPath(path.join(bundle.root, file)));
		if (Option.isNone(real)) continue;
		const rel = yield* relativeWithin(repoRoot, real.value, { missing: "refuse" });
		const known = Option.isSome(rel) ? indexed.get(rel.value.normalize("NFC")) : undefined;
		if (known !== undefined) files.set(known, file);
	}
	if (files.size === 0) return NOTHING;

	return yield* reader.use(bundle, (secrets) =>
		Effect.gen(function* () {
			if (Option.isNone(secrets.status)) return NOTHING;
			const findings: Array<Diagnostic> = [];
			for (const [rel, file] of files) {
				const committed = Option.getOrUndefined(yield* git.show(repoRoot, "", rel));
				if (committed === undefined) continue;
				const working = Option.getOrUndefined(yield* Effect.option(fs.readFileString(path.join(repoRoot, rel))));
				const inIndex = new Map<string, number>();
				for (const text of new Set([committed, working ?? committed])) {
					const level = secrets.levelOf(file, Bundle.parseFile(file, text).concept !== undefined);
					if (level === "off") continue;
					for (const finding of secretFindings(file, yield* secrets.scan(file, text), level)) {
						const count = inIndex.get(finding.message) ?? 0;
						if (text === committed) inIndex.set(finding.message, count + 1);
						// An unstaged edit moves a secret to another line, so one the index has too is counted and not compared by place.
						else if (count > 0) {
							inIndex.set(finding.message, count - 1);
							continue;
						}
						findings.push(finding);
					}
				}
			}
			return { findings, status: secrets.status } satisfies StagedSecrets;
		}),
	);
}, inBundleRepository);
