import { join } from "node:path";
import type { Diagnostic } from "@okfit/core";
import { writeTree } from "./set.js";

/** An object id nothing holds. */
export const COMMIT = "a".repeat(40);

/** The project's config: its own bundle, then the checkout `kb` okfit submits from. */
export const PROJECT = '[bundle]\npath = "okf"\nprofile = "none"\n';
export const KB = '[checkouts.kb]\nrepo = "o/kb"\nkind = "clone"\npath = "kb"\naccess = "read-write"\n';

/** A project whose checkout `kb` is a present clone with a `[contribute]` table and an empty git directory. */
export const PROJECT_FILES: Readonly<Record<string, string>> = {
	"okfit.toml": `${PROJECT}\n${KB}`,
	"okf/index.md": "# Index\n",
	"kb/.git/HEAD": "ref: refs/heads/main\n",
	"kb/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n\n[contribute]\n',
	"kb/alpha/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
	"kb/alpha/index.md": "# Index\n",
};

/** One entry of the in-flight record as the file holds it: open, with its commit in the checkout. */
export const recordEntry = (over: Readonly<Record<string, unknown>> = {}) => ({
	topic: "fix-a",
	branch: "okf/fix-a",
	pr: 7,
	localCommit: COMMIT,
	paths: ["alpha/idea.md"],
	submittedAt: "2026-12-01T00:00:00Z",
	pushedCommit: COMMIT,
	state: "open",
	reason: null,
	conflictPaths: [],
	repairs: 0,
	requeues: 0,
	rejections: 0,
	...over,
});

/** An in-flight record as the file holds it. */
export const recordText = (entries: ReadonlyArray<unknown>, rest: Readonly<Record<string, unknown>> = {}): string =>
	JSON.stringify({ version: 2, entries, conflicted: [], retired: [], built: [], ...rest });

/** An update of `fix-a` that was pushed and whose checkout move did not finish. */
export const UNFINISHED = recordText([recordEntry({ localCommit: "" })], {
	retired: [{ topic: "fix-a", commit: COMMIT }],
});

/** Writes the record of `kb` in the project at `dir`. */
export const writeKbRecord = (dir: string, text: string) =>
	writeTree(join(dir, "kb/.git"), { "okfit-submit.json": text });

/** What a finding says, without its class. */
export const shown = (findings: ReadonlyArray<Diagnostic>) =>
	findings.map(({ file, severity, message }) => [file, severity, message]);
