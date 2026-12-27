import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Git } from "@effected/git";
import { Bundle } from "@okfit/core";
import { DateTime, Effect, Layer } from "effect";
import { runVerify } from "../../src/verify/run.js";
import { identityConfigGet } from "./gitIdentity.js";
import { TestPlatform } from "./platform.js";
import { entryNamed, setAt, writeTree } from "./set.js";

/** The time every verification of these tests is dated. */
export const VERIFIED_AT = DateTime.makeUnsafe("2026-10-10T18:00:00Z");

export const LIMIT = "export const LIMIT = 5;\n";

/** A concept that cites `values` as its sources. */
export const citing = (values: ReadonlyArray<string>, extra = ""): string =>
	`---\ntype: Decision\ntitle: Limit\n${extra}sources:\n${values.map((value) => `  - resource: ${JSON.stringify(value)}\n`).join("")}---\n\nThe limit is five.\n`;

/** Whether the project's own bundle lies in a checkout marked private, and whether the `api` checkout is marked so. */
export interface Privacy {
	readonly own?: boolean;
	readonly api?: boolean;
}

/**
 * A project whose bundle `okf` declares the reference `api`, a code repository mounted at `code/api`, and `gone`, a
 * repository no checkout holds; `okf/limit.md` is `concept`.
 */
export const citedTree = (concept: string, privacy: Privacy = {}): Readonly<Record<string, string>> => ({
	"okfit.toml": `repo = "o/app"\n[bundle]\npath = "okf"\nname = "okf"\nprofile = "none"\n[types.Decision]\nrequire_verified = true\n[references.api]\nrepo = "o/api"\n[references.gone]\nrepo = "o/gone"\n[checkouts.api]\nrepo = "o/api"\npath = "code/api"\n${privacy.api === true ? "private = true\n" : ""}${privacy.own === true ? '[checkouts.kb]\nrepo = "o/kb"\npath = "okf"\nbundles = []\naccess = "read-write"\nprivate = true\n' : ""}`,
	"okf/index.md": "# Index\n",
	"okf/limit.md": concept,
	"src/limit.ts": LIMIT,
	"src/other.ts": "export const OTHER = 1;\n",
	"code/api/README.md": "# Api\n",
	"code/api/src/auth.ts": "export const AUTH = true;\n",
});

/** The live platform with a git identity of `human:ada`. */
export const CitedPlatform = Layer.mergeAll(TestPlatform, Git.layerTest({ configGet: identityConfigGet }));

/** The entry of `okf` in the project at `dir`, and its bundle as it is now. */
export const ownOf = (dir: string) =>
	Effect.gen(function* () {
		const entry = entryNamed(yield* setAt(dir), "okf");
		return { entry, bundle: yield* Bundle.load({ root: entry.root }) };
	});

/** `okfit verify limit` in the project at `dir`, through the engine. */
export const verifyLimit = (dir: string, over: { readonly dryRun?: boolean; readonly at?: DateTime.Utc } = {}) =>
	Effect.gen(function* () {
		const { entry } = yield* ownOf(dir);
		return yield* runVerify({
			id: "limit",
			bundleRoot: entry.root,
			projectRoot: entry.projectRoot,
			config: entry.config,
			entry,
			at: over.at ?? VERIFIED_AT,
			dryRun: over.dryRun ?? false,
		});
	});

export const readAt = (dir: string, file: string) => Effect.promise(() => readFile(join(dir, file), "utf8"));
export const writeAt = (dir: string, file: string, text: string) =>
	Effect.promise(() => writeFile(join(dir, file), text));

/** What the verification of `okf/limit.md` recorded, by value. */
export const recordedAt = (dir: string) =>
	Effect.gen(function* () {
		const { bundle } = yield* ownOf(dir);
		const concept = [...bundle.concepts.values()].find(({ id }) => id === "limit");
		return concept?.frontmatter.integrity?.verified?.resources;
	});

export { writeTree };
