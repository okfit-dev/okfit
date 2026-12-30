import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument } from "@effected/markdown";
import type { MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import {
	Bundle,
	Concept,
	ConceptId,
	DiagnosticRange,
	LoadedBundle,
	LoadedConcept,
	LogDocument,
	LogGroup,
	LogItem,
} from "@okfit/core";
import { DateTime, Effect, FileSystem, Layer, Option, Result } from "effect";
import type { BodyProvenance } from "../../src/provenance/BodyProvenance.js";
import type { LogAddition } from "../../src/sync/log.js";
import { logWindow, mergeLog, syncLog, wantsLogEntry } from "../../src/sync/log.js";
import type { PendingWrite } from "../../src/sync/write.js";
import { V03_PROJECT } from "../fixtures/bundles.js";
import { ROOT, denyAccess, mountProject, seedPlatform } from "../utils/bundle.js";
import { withRealBundle } from "../utils/realBundle.js";

/**
 * One `## <date>` group as it would come out of `Bundle.load`'s
 * `parseLog`: `range` spans the heading through the byte just before the
 * next `## ` heading (or end of document for the last group) --
 * `internal/reserved.ts:193-206`'s own `flush`. `itemTexts` are only used
 * to build a plausible `LogItem` list; `mergeLog` never reads `items`,
 * only `range` (it re-emits the verbatim slice of `source`).
 */
const group = (source: string, date: string, itemTexts: ReadonlyArray<string>): LogGroup => {
	const offset = source.indexOf(`## ${date}`);
	if (offset === -1) throw new Error(`fixture source has no "## ${date}" heading`);
	const nextHeadingOffset = source.indexOf("\n## ", offset + 1);
	const end = nextHeadingOffset === -1 ? source.length : nextHeadingOffset + 1;
	return LogGroup.make({
		date,
		items: itemTexts.map((text) =>
			LogItem.make({ text, range: DiagnosticRange.fromOffset(source, offset, end - offset) }),
		),
		range: DiagnosticRange.fromOffset(source, offset, end - offset),
	});
};

describe("mergeLog", () => {
	it.effect("renders # Log and nothing else for an empty log with no additions", () =>
		Effect.sync(() => {
			assert.strictEqual(mergeLog(undefined, []), "# Log\n");
		}),
	);

	it.effect("creates one new group, newest first, for a brand-new date", () =>
		Effect.sync(() => {
			const additions: ReadonlyArray<LogAddition> = [
				{ date: "2026-09-01", title: "B", added: true },
				{ date: "2026-09-05", title: "A", added: true },
			];
			const result = mergeLog(undefined, additions);
			assert.strictEqual(result, "# Log\n\n## 2026-09-05\n\n* Added A\n\n## 2026-09-01\n\n* Added B\n");
		}),
	);

	it.effect("appends new items after an existing group's verbatim text, no deduplication", () =>
		Effect.sync(() => {
			const source = "# Log\n\n## 2026-09-01\n* Added Old\n";
			const doc = LogDocument.make({
				path: "log.md",
				dir: "",
				title: "Log",
				groups: [group(source, "2026-09-01", ["Added Old"])],
			});
			const additions: ReadonlyArray<LogAddition> = [{ date: "2026-09-01", title: "New Item", added: true }];
			const result = mergeLog({ doc, source }, additions);
			assert.strictEqual(result, "# Log\n\n## 2026-09-01\n* Added Old\n* Added New Item\n");
		}),
	);

	it.effect("sorts a new group's items by title, not by the Added/Updated prefix", () =>
		Effect.sync(() => {
			// Prefix-sort would put "Added Zeta" before "Updated Alpha" (A < U).
			// Title-sort must put Alpha before Zeta regardless of the prefix.
			const additions: ReadonlyArray<LogAddition> = [
				{ date: "2026-09-01", title: "Zeta", added: true },
				{ date: "2026-09-01", title: "Alpha", added: false },
			];
			const result = mergeLog(undefined, additions);
			assert.strictEqual(result, "# Log\n\n## 2026-09-01\n\n* Updated Alpha\n* Added Zeta\n");
		}),
	);

	it.effect("keeps every other existing group byte-identical when one group changes", () =>
		Effect.sync(() => {
			const source =
				"# Log\n\n## 2026-09-05\n* Added Newer\n\n## 2026-09-01\n* Added Old <!-- hand-written comment -->\n";
			const doc = LogDocument.make({
				path: "log.md",
				dir: "",
				title: "Log",
				groups: [
					group(source, "2026-09-05", ["Added Newer"]),
					group(source, "2026-09-01", ["Added Old <!-- hand-written comment -->"]),
				],
			});
			const additions: ReadonlyArray<LogAddition> = [{ date: "2026-09-05", title: "Another", added: true }];
			const result = mergeLog({ doc, source }, additions);
			assert.strictEqual(
				result,
				"# Log\n\n## 2026-09-05\n* Added Newer\n* Added Another\n\n## 2026-09-01\n* Added Old <!-- hand-written comment -->\n",
			);
		}),
	);

	it.effect("preserves a triple-newline gap between two untouched groups byte-for-byte", () =>
		Effect.sync(() => {
			// The gap between the two existing groups is three newlines (two
			// hand-written blank lines), not the usual one blank line -- S-10's
			// byte-copy discipline must reproduce it exactly, not normalise it.
			const source = "# Log\n\n## 2026-09-05\n* Added Newer\n\n\n## 2026-09-01\n* Added Old\n";
			const doc = LogDocument.make({
				path: "log.md",
				dir: "",
				title: "Log",
				groups: [group(source, "2026-09-05", ["Added Newer"]), group(source, "2026-09-01", ["Added Old"])],
			});
			// A brand-new date older than both existing ones: neither existing
			// group is touched, but the previously-last group (2026-09-01) now
			// needs its own separator before the new group that follows it.
			const additions: ReadonlyArray<LogAddition> = [{ date: "2026-08-01", title: "Brand New", added: true }];
			const result = mergeLog({ doc, source }, additions);
			assert.strictEqual(
				result,
				"# Log\n\n## 2026-09-05\n* Added Newer\n\n\n## 2026-09-01\n* Added Old\n\n## 2026-08-01\n\n* Added Brand New\n",
			);
		}),
	);
});

describe("mergeLog line endings (#505)", () => {
	it.effect("an item appended into a non-last CRLF group lands before the blank separator line", () =>
		Effect.sync(() => {
			const source = "# Log\r\n\r\n## 2026-09-05\r\n* Added Newer\r\n\r\n## 2026-09-01\r\n* Added Old\r\n";
			const doc = LogDocument.make({
				path: "log.md",
				dir: "",
				title: "Log",
				groups: [group(source, "2026-09-05", ["Added Newer"]), group(source, "2026-09-01", ["Added Old"])],
			});
			const result = mergeLog({ doc, source }, [{ date: "2026-09-05", title: "Another", added: true }]);
			assert.strictEqual(
				result,
				"# Log\n\n## 2026-09-05\n* Added Newer\n* Added Another\n\n## 2026-09-01\n* Added Old\n",
			);
		}),
	);

	it.effect("a mixed-ending source merges to LF throughout", () =>
		Effect.sync(() => {
			const source = "# Log\n\n## 2026-09-05\r\n* Added Newer\r\n\r\n## 2026-09-01\n* Added Old\n";
			const doc = LogDocument.make({
				path: "log.md",
				dir: "",
				title: "Log",
				groups: [group(source, "2026-09-05", ["Added Newer"]), group(source, "2026-09-01", ["Added Old"])],
			});
			const result = mergeLog({ doc, source }, [
				{ date: "2026-09-05", title: "Another", added: true },
				{ date: "2026-09-01", title: "Other", added: false },
			]);
			assert.strictEqual(
				result,
				"# Log\n\n## 2026-09-05\n* Added Newer\n* Added Another\n\n## 2026-09-01\n* Added Old\n* Updated Other\n",
			);
		}),
	);
});

describe("logWindow / wantsLogEntry (issue #18)", () => {
	const source = "# Log\n\n## 2026-09-08\n\n* Initialized the bundle\n* Added Thing\n\n## 2026-09-01\n\n* Added Old\n";
	const doc = LogDocument.make({
		path: "log.md",
		dir: "",
		title: "Log",
		groups: [
			group(source, "2026-09-08", ["Initialized the bundle", "Added Thing"]),
			group(source, "2026-09-01", ["Added Old"]),
		],
	});

	it.effect("defaults since to the newest logged date and indexes every item text by date", () =>
		Effect.sync(() => {
			const window = logWindow(doc, undefined);
			assert.strictEqual(window.since, "2026-09-08");
			assert.deepStrictEqual([...(window.named.get("2026-09-08") ?? [])], ["Initialized the bundle", "Added Thing"]);
		}),
	);

	it.effect("an explicit since replaces the default floor", () =>
		Effect.sync(() => {
			assert.strictEqual(logWindow(doc, "2026-08-01").since, "2026-08-01");
		}),
	);

	it.effect("has no floor and nothing named for a missing log", () =>
		Effect.sync(() => {
			const window = logWindow(undefined, undefined);
			assert.strictEqual(window.since, undefined);
			assert.strictEqual(window.named.size, 0);
		}),
	);

	it.effect("wants an entry on the newest logged day when no mechanical item names the concept", () =>
		Effect.sync(() => {
			const window = logWindow(doc, undefined);
			assert.strictEqual(wantsLogEntry(window, "2026-09-08", "Other"), true);
		}),
	);

	it.effect("refuses a duplicate on either mechanical spelling, but not on prose", () =>
		Effect.sync(() => {
			const window = logWindow(doc, undefined);
			assert.strictEqual(wantsLogEntry(window, "2026-09-08", "Thing"), false);
			const updated = logWindow(
				LogDocument.make({
					path: "log.md",
					dir: "",
					title: "Log",
					groups: [group("# Log\n\n## 2026-09-08\n\n* Updated Thing\n", "2026-09-08", ["Updated Thing"])],
				}),
				undefined,
			);
			assert.strictEqual(wantsLogEntry(updated, "2026-09-08", "Thing"), false);
			assert.strictEqual(wantsLogEntry(window, "2026-09-08", "Initialized the bundle"), true);
		}),
	);

	it.effect("refuses a date before since and accepts one after it", () =>
		Effect.sync(() => {
			const window = logWindow(doc, undefined);
			assert.strictEqual(wantsLogEntry(window, "2026-09-07", "Anything"), false);
			assert.strictEqual(wantsLogEntry(window, "2026-09-09", "Anything"), true);
		}),
	);
});

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const emptyDocument = Result.getOrThrow(MarkdownDocument.parseResult(""));

const conceptAt = (relativePath: string, title: string): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize(relativePath)),
		path: relativePath,
		frontmatter: Concept.make({ type: "Decision", title, extensions: {}, raw: {} }),
		document: emptyDocument,
		computationBody: Option.none(),
	});

/** A committed `BodyProvenance`, built by hand -- `syncLog` never calls git itself. */
const committed = (iso: string, creating: boolean): BodyProvenance => ({
	_tag: "committed",
	at: DateTime.makeUnsafe(iso),
	sha: "0123456789abcdef0123456789abcdef01234567",
	committedAt: DateTime.makeUnsafe(iso),
	authorName: "Author",
	authorEmail: "author@example.com",
	creating,
});

const uncommitted = (reason: "untracked" | "dirty" | "unborn"): BodyProvenance => ({ _tag: "uncommitted", reason });

const emptyBundle = (root: string, overrides: Partial<Parameters<typeof LoadedBundle.make>[0]> = {}): LoadedBundle =>
	LoadedBundle.make({
		root,
		files: [],
		directories: [],
		concepts: new Map(),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
		...overrides,
	});

describe("syncLog", () => {
	it.effect("no existing log: creates # Log with additions from every committed concept", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-log-")));
			try {
				const concept = conceptAt("thing.md", "Thing");
				const bundle = emptyBundle(root, {
					files: [concept.path],
					concepts: new Map([[concept.id, concept]]),
				});
				const provenance = new Map([[concept.id, committed("2026-09-01T00:00:00Z", true)]]);

				const result = yield* syncLog(bundle, provenance, false);
				assert.deepStrictEqual(result, { selected: true, written: ["log.md"], unchanged: [], skipped: [] });
				assert.strictEqual(
					yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8")),
					"# Log\n\n## 2026-09-01\n\n* Added Thing\n",
				);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(platform)),
	);

	it.effect(
		"appends into the newest logged day when the concept is not yet named there; older dates and uncommitted concepts stay out",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-log-filter-")));
				try {
					const source = "# Log\n\n## 2026-09-01\n* Added Old\n";
					yield* Effect.promise(() => writeFile(join(root, "log.md"), source));
					const doc = LogDocument.make({
						path: "log.md",
						dir: "",
						title: "Log",
						groups: [group(source, "2026-09-01", ["Added Old"])],
					});
					const newer = conceptAt("newer.md", "Newer");
					const sameDay = conceptAt("same.md", "Same");
					const old = conceptAt("old.md", "Old");
					const older = conceptAt("older.md", "Older");
					const dirty = conceptAt("dirty.md", "Dirty");
					const bundle = emptyBundle(root, {
						files: [newer.path, sameDay.path, old.path, older.path, dirty.path],
						concepts: new Map([
							[newer.id, newer],
							[sameDay.id, sameDay],
							[old.id, old],
							[older.id, older],
							[dirty.id, dirty],
						]),
						logs: new Map([["", doc]]),
					});
					const provenance = new Map<ConceptId, BodyProvenance>([
						[newer.id, committed("2026-09-05T00:00:00Z", true)],
						[sameDay.id, committed("2026-09-01T00:00:00Z", true)],
						[old.id, committed("2026-09-01T00:00:00Z", true)],
						[older.id, committed("2026-08-15T00:00:00Z", true)],
						[dirty.id, uncommitted("dirty")],
					]);

					const result = yield* syncLog(bundle, provenance, false);
					assert.deepStrictEqual(result, { selected: true, written: ["log.md"], unchanged: [], skipped: [] });
					assert.strictEqual(
						yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8")),
						"# Log\n\n## 2026-09-05\n\n* Added Newer\n\n## 2026-09-01\n* Added Old\n* Added Same\n",
					);
				} finally {
					yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
				}
			}).pipe(Effect.provide(platform)),
	);

	it.effect("an explicit since widens the window to an older group without duplicating what it already names", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-log-since-")));
			try {
				const source = "# Log\n\n## 2026-09-01\n* Added Old\n";
				yield* Effect.promise(() => writeFile(join(root, "log.md"), source));
				const doc = LogDocument.make({
					path: "log.md",
					dir: "",
					title: "Log",
					groups: [group(source, "2026-09-01", ["Added Old"])],
				});
				const old = conceptAt("old.md", "Old");
				const older = conceptAt("older.md", "Older");
				const bundle = emptyBundle(root, {
					files: [old.path, older.path],
					concepts: new Map([
						[old.id, old],
						[older.id, older],
					]),
					logs: new Map([["", doc]]),
				});
				const provenance = new Map<ConceptId, BodyProvenance>([
					[old.id, committed("2026-09-01T00:00:00Z", true)],
					[older.id, committed("2026-08-15T00:00:00Z", true)],
				]);
				const result = yield* syncLog(bundle, provenance, false, "2026-08-01");
				assert.deepStrictEqual(result, { selected: true, written: ["log.md"], unchanged: [], skipped: [] });
				assert.strictEqual(
					yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8")),
					"# Log\n\n## 2026-09-01\n* Added Old\n\n## 2026-08-15\n\n* Added Older\n",
				);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(platform)),
	);

	it.effect("a log Bundle.load could not parse is skipped log-unparseable, with no write", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-log-unparseable-")));
			try {
				const source = "not a valid log heading\n";
				yield* Effect.promise(() => writeFile(join(root, "log.md"), source));
				// `bundle.logs` has no entry for "" -- simulates Bundle.load failing to
				// parse an existing file (contract §8.2 step 3).
				const bundle = emptyBundle(root);

				const result = yield* syncLog(bundle, new Map(), false);
				assert.deepStrictEqual(result, {
					selected: true,
					written: [],
					unchanged: [],
					skipped: [{ id: "log.md", reason: "log-unparseable" }],
				});
				assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8")), source);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(platform)),
	);

	it.effect("matching content is unchanged, with no write", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-log-unchanged-")));
			try {
				const source = "# Log\n\n## 2026-09-01\n* Added Old\n";
				yield* Effect.promise(() => writeFile(join(root, "log.md"), source));
				const doc = LogDocument.make({
					path: "log.md",
					dir: "",
					title: "Log",
					groups: [group(source, "2026-09-01", ["Added Old"])],
				});
				const bundle = emptyBundle(root, { logs: new Map([["", doc]]) });

				const result = yield* syncLog(bundle, new Map(), false);
				assert.deepStrictEqual(result, { selected: true, written: [], unchanged: ["log.md"], skipped: [] });
				assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8")), source);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(platform)),
	);

	it.effect("--dry-run classifies as written but never creates the file", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-log-dry-")));
			try {
				const concept = conceptAt("thing.md", "Thing");
				const bundle = emptyBundle(root, {
					files: [concept.path],
					concepts: new Map([[concept.id, concept]]),
				});
				const provenance = new Map([[concept.id, committed("2026-09-01T00:00:00Z", true)]]);

				const result = yield* syncLog(bundle, provenance, true);
				assert.deepStrictEqual(result, { selected: true, written: ["log.md"], unchanged: [], skipped: [] });
				const exists = yield* Effect.promise(() =>
					readFile(join(root, "log.md"), "utf8").then(
						() => true,
						() => false,
					),
				);
				assert.isFalse(exists);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(platform)),
	);
});

describe("syncLog: a log.md swapped after the check (OKF 0.3 section 3.2, #460)", () => {
	const target = `${ROOT}/log.md`;
	const REVENUE = Option.getOrThrow(ConceptId.normalize("metrics/revenue.md"));
	const provenance = new Map([
		[REVENUE, { _tag: "committed", at: DateTime.makeUnsafe("2026-09-16T10:00:00Z"), creating: true } as const],
	]);
	const OUTSIDE = "# Log\n\n## 2026-01-01\n\n* LEAKED-FROM-OUTSIDE\n";
	const seed = {
		...mountProject(V03_PROJECT),
		[target]: "# Log\n",
		"/outside/log.md": OUTSIDE,
	};
	const toLinkOut = (fs: FileSystem.FileSystem) =>
		Effect.gen(function* () {
			yield* fs.remove(target);
			yield* fs.symlink("/outside/log.md", target);
		});
	/** Swapped for a link to another file INSIDE the bundle: the read resolves somewhere else, and nothing leaves. */
	const toInsideLink = (fs: FileSystem.FileSystem) =>
		Effect.gen(function* () {
			yield* fs.remove(target);
			yield* fs.symlink(`${ROOT}/index.md`, target);
		});
	const outcomes = [
		["before", "symlink-escape", toLinkOut],
		["after", "changed-during-read", toInsideLink],
	] as const;
	for (const [when, reason, swap] of outcomes) {
		for (const dryRun of [false, true]) {
			it.effect(`skips it as ${reason} when swapped ${when} the read, writing nothing (dryRun ${dryRun})`, () => {
				// The load opens the file too, so the swap waits until it is done.
				let armed = false;
				const change = MemoryFileSystem.interleave(swap, { path: target, at: when, when: () => armed });
				const layer = seedPlatform(seed, { open: change });
				return Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const bundle = yield* Bundle.load({ root: ROOT });
					armed = true;
					const pending: Array<{ target: string; contents: string }> = [];
					const result = yield* syncLog(bundle, provenance, dryRun, undefined, pending);
					assert.strictEqual(change.ran, 1, "the swap must have run");
					assert.notInclude(JSON.stringify([result, pending]), "LEAKED-FROM-OUTSIDE");
					assert.deepStrictEqual(result.skipped, [{ id: "log.md", reason }]);
					assert.deepStrictEqual(result.written, []);
					assert.deepStrictEqual(pending, []);
					// the file it was swapped for is byte-for-byte what was seeded: never written
					assert.strictEqual(yield* fs.readFileString("/outside/log.md"), OUTSIDE);
				}).pipe(Effect.provide(layer));
			});
		}
	}
});

describe("syncLog: a log.md linked out of the bundle (OKF 0.3 section 3.2 rule 5)", () => {
	const REVENUE = Option.getOrThrow(ConceptId.normalize("metrics/revenue.md"));
	const provenance = new Map([
		[REVENUE, { _tag: "committed", at: DateTime.makeUnsafe("2026-09-16T10:00:00Z"), creating: true } as const],
	]);
	const seedFor = (log: MemoryFileSystemSeed): MemoryFileSystemSeed => ({
		...mountProject(V03_PROJECT),
		"/outside/log.md": "# Outside log\n",
		...log,
	});
	const links = {
		escaping: { [`${ROOT}/log.md`]: MemoryFileSystem.symlink("/outside/log.md") },
		dangling: { [`${ROOT}/log.md`]: MemoryFileSystem.symlink("/outside/missing-log.md") },
	} as const;

	for (const kind of ["escaping", "dangling"] as const) {
		for (const dryRun of [false, true]) {
			it.effect(`skips a ${kind} log.md and never touches the link (dryRun ${dryRun})`, () => {
				const touched: Array<string> = [];
				return Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					// Positive control: the guard is armed.
					const probe = yield* Effect.flip(fs.readFileString("/outside/log.md"));
					assert.strictEqual(probe._tag, "PlatformError");
					assert.strictEqual(touched.length, 1);
					touched.length = 0;
					const bundle = yield* Bundle.load({ root: ROOT });
					const pending: Array<{ target: string; contents: string }> = [];
					const result = yield* syncLog(bundle, provenance, dryRun, undefined, pending);
					assert.deepStrictEqual(result.skipped, [{ id: "log.md", reason: "symlink-escape" }]);
					assert.deepStrictEqual(result.written, []);
					assert.deepStrictEqual(result.unchanged, []);
					assert.deepStrictEqual(pending, []);
					assert.deepStrictEqual(touched, []);
				}).pipe(Effect.provide(seedPlatform(seedFor(links[kind]), denyAccess(touched, [`${ROOT}/log.md`]))));
			});
		}
	}

	it.effect("leaves the file an escaping log.md points at unchanged", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const bundle = yield* Bundle.load({ root: ROOT });
			const result = yield* syncLog(bundle, provenance, false);
			assert.deepStrictEqual(result.skipped, [{ id: "log.md", reason: "symlink-escape" }]);
			assert.strictEqual(yield* fs.readFileString("/outside/log.md"), "# Outside log\n");
		}).pipe(Effect.provide(seedPlatform(seedFor(links.escaping)))),
	);

	it.effect("control: a plain log.md is merged", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const bundle = yield* Bundle.load({ root: ROOT });
			const result = yield* syncLog(bundle, provenance, false);
			assert.deepStrictEqual(result.written, ["log.md"]);
			assert.deepStrictEqual(result.skipped, []);
			assert.include(yield* fs.readFileString(`${ROOT}/log.md`), "Added Revenue");
		}).pipe(Effect.provide(seedPlatform(seedFor({ [`${ROOT}/log.md`]: "# Log\n" })))),
	);
});

describe("syncLog byte-order mark (#492)", () => {
	const OLD = "# Log\n\n## 2026-08-01\n\n* Added Old\n";
	const MOD = (title: string) => `---\ntype: Module\ntitle: ${title}\n---\n\n# ${title}\n`;
	const files = { "old.md": MOD("Old"), "new.md": MOD("Fresh"), "log.md": `\uFEFF${OLD}` };

	it.effect("keeps a leading BOM when it rewrites log.md (#492)", () =>
		withRealBundle(files, (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const id = Option.getOrThrow(ConceptId.normalize("new.md"));
				const provenance = new Map([[id, committed("2026-09-01T00:00:00Z", true)]]);
				const result = yield* syncLog(bundle, provenance, false);
				assert.deepStrictEqual(result.written, ["log.md"]);
				const bytes = yield* Effect.promise(() => readFile(join(root, "log.md")));
				assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
				const text = bytes.subarray(3).toString("utf8");
				assert.isTrue(text.startsWith("# Log\n"), "exactly one BOM, then the heading");
				assert.isTrue(text.includes("* Added Fresh"));
				assert.isTrue(text.endsWith(OLD.slice("# Log\n\n".length)));
			}),
		),
	);

	it.effect("a BOM log.md that already matches the merge is unchanged", () =>
		withRealBundle(files, (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const before = yield* Effect.promise(() => readFile(join(root, "log.md")));
				const result = yield* syncLog(bundle, new Map(), false);
				assert.deepStrictEqual(result.unchanged, ["log.md"]);
				assert.isTrue(before.equals(yield* Effect.promise(() => readFile(join(root, "log.md")))));
			}),
		),
	);
});

describe("syncLog line endings (#505)", () => {
	const MOD = (title: string) => `---\ntype: Module\ntitle: ${title}\n---\n\n# ${title}\n`;
	const CRLF_LOG = "# Log\r\n\r\n## 2026-09-05\r\n\r\n* Added Newer\r\n\r\n## 2026-09-01\r\n\r\n* Added Old\r\n";
	const bareLf = /(?<!\r)\n/;
	const readText = (root: string) => Effect.promise(() => readFile(join(root, "log.md"), "utf8"));
	const files = (log: string) => ({
		"newer.md": MOD("Newer"),
		"fresh.md": MOD("Fresh"),
		"fresh2.md": MOD("Fresh2"),
		"log.md": log,
	});
	const provenanceFor = (entries: ReadonlyArray<readonly [string, string]>) =>
		new Map(
			entries.map(([file, iso]) => [Option.getOrThrow(ConceptId.normalize(file)), committed(iso, true)] as const),
		);

	it.effect("keeps CRLF when it appends to the last and a non-last group (#505)", () =>
		withRealBundle(files(CRLF_LOG), (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const provenance = provenanceFor([
					["fresh.md", "2026-09-05T00:00:00Z"],
					["fresh2.md", "2026-09-01T00:00:00Z"],
				]);
				const result = yield* syncLog(bundle, provenance, false, "2026-09-01");
				assert.deepStrictEqual(result.written, ["log.md"]);
				const text = yield* readText(root);
				assert.isFalse(bareLf.test(text), "no bare LF");
				assert.strictEqual(
					text,
					"# Log\r\n\r\n## 2026-09-05\r\n\r\n* Added Newer\r\n* Added Fresh\r\n\r\n## 2026-09-01\r\n\r\n* Added Old\r\n* Added Fresh2\r\n",
				);
			}),
		),
	);

	it.effect("a dry run plans CRLF contents for a CRLF log.md (#505)", () =>
		withRealBundle(files(CRLF_LOG), (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const provenance = provenanceFor([["fresh.md", "2026-09-05T00:00:00Z"]]);
				const pending: Array<PendingWrite> = [];
				const result = yield* syncLog(bundle, provenance, true, "2026-09-01", pending);
				assert.deepStrictEqual(result.written, ["log.md"]);
				assert.strictEqual(pending.length, 1);
				const planned = pending[0]?.contents ?? "";
				assert.include(planned, "* Added Fresh\r\n");
				assert.isFalse(bareLf.test(planned), "no bare LF in the plan");
				assert.strictEqual(yield* readText(root), CRLF_LOG, "a dry run writes nothing");
			}),
		),
	);

	it.effect("a CRLF log.md with nothing to add is unchanged (#505)", () =>
		withRealBundle(files(CRLF_LOG), (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const result = yield* syncLog(bundle, new Map(), false);
				assert.deepStrictEqual(result.unchanged, ["log.md"]);
				assert.strictEqual(yield* readText(root), CRLF_LOG);
			}),
		),
	);

	it.effect("a mixed-ending log.md with nothing to add keeps its bytes", () =>
		withRealBundle(files("# Log\n\n## 2026-09-05\r\n\r\n* Added Newer\r\n"), (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const result = yield* syncLog(bundle, new Map(), false);
				assert.deepStrictEqual(result.unchanged, ["log.md"]);
				assert.strictEqual(yield* readText(root), "# Log\n\n## 2026-09-05\r\n\r\n* Added Newer\r\n");
			}),
		),
	);

	it.effect("a mixed-ending log.md that must be rewritten follows its first newline (#505)", () =>
		withRealBundle(files("# Log\n\n## 2026-09-05\r\n\r\n* Added Newer\r\n"), (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const provenance = provenanceFor([["fresh.md", "2026-09-05T00:00:00Z"]]);
				yield* syncLog(bundle, provenance, false);
				assert.strictEqual(yield* readText(root), "# Log\n\n## 2026-09-05\n\n* Added Newer\n* Added Fresh\n");
			}),
		),
	);

	it.effect("control: an LF log.md is still written LF", () =>
		withRealBundle(files("# Log\n\n## 2026-09-05\n\n* Added Newer\n"), (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const provenance = provenanceFor([["fresh.md", "2026-09-05T00:00:00Z"]]);
				yield* syncLog(bundle, provenance, false);
				assert.isFalse((yield* readText(root)).includes("\r"));
			}),
		),
	);
});

/** #523: hand-written text before the first `## <date>` group is not text sync wrote, so it survives a rewrite. */
describe("log.md preamble before the first date group (#523)", () => {
	const MOD = (title: string) => `---\ntype: Module\ntitle: ${title}\n---\n\n# ${title}\n`;
	const PREAMBLE = "Hand prose preamble.\n\nSecond paragraph, with a [link](project.md).\n";
	const LOG = `# Log\n\n${PREAMBLE}\n## 2026-09-01\n\n* Added Old\n`;
	const mergeOf = (source: string, additions: ReadonlyArray<LogAddition>) => {
		const doc = LogDocument.make({
			path: "log.md",
			dir: "",
			title: "Log",
			groups: source.includes("## 2026-09-01") ? [group(source, "2026-09-01", ["Added Old"])] : [],
			source,
		});
		return mergeLog({ doc, source }, additions);
	};
	const added: ReadonlyArray<LogAddition> = [{ date: "2026-09-05", title: "Fresh", added: true }];

	it.effect("keeps the title and the prose between it and the first group, verbatim", () =>
		Effect.sync(() => {
			assert.strictEqual(
				mergeOf(LOG, added),
				`# Log\n\n${PREAMBLE}\n## 2026-09-05\n\n* Added Fresh\n\n## 2026-09-01\n\n* Added Old\n`,
			);
		}),
	);

	it.effect("keeps the prose of a log with no group yet, and adds the first group after it", () =>
		Effect.sync(() => {
			assert.strictEqual(
				mergeOf(`# Log\n\n${PREAMBLE}`, added),
				`# Log\n\n${PREAMBLE}\n## 2026-09-05\n\n* Added Fresh\n`,
			);
			assert.strictEqual(mergeOf(`# Log\n\n${PREAMBLE}`, []), `# Log\n\n${PREAMBLE}`);
		}),
	);

	it.effect("control: a log with only its title still merges to the same text as before", () =>
		Effect.sync(() => {
			assert.strictEqual(
				mergeOf("# Log\n\n## 2026-09-01\n\n* Added Old\n", []),
				"# Log\n\n## 2026-09-01\n\n* Added Old\n",
			);
			assert.strictEqual(mergeLog(undefined, []), "# Log\n");
		}),
	);

	const files = (log: string) => ({ "fresh.md": MOD("Fresh"), "old.md": MOD("Old"), "log.md": log });
	const provenance = new Map([
		[Option.getOrThrow(ConceptId.normalize("fresh.md")), committed("2026-09-05T00:00:00Z", true)],
	]);

	for (const [name, eol] of [
		["LF", "\n"],
		["CRLF", "\r\n"],
	] as const) {
		it.effect(`syncLog on a ${name} log.md writes the new entry and keeps the preamble`, () =>
			withRealBundle(files(LOG.replaceAll("\n", eol)), (root) =>
				Effect.gen(function* () {
					const bundle = yield* Bundle.load({ root });
					const result = yield* syncLog(bundle, provenance, false);
					assert.deepStrictEqual(result.written, ["log.md"]);
					const text = yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8"));
					assert.strictEqual(
						text,
						`# Log\n\n${PREAMBLE}\n## 2026-09-05\n\n* Added Fresh\n\n## 2026-09-01\n\n* Added Old\n`.replaceAll(
							"\n",
							eol,
						),
					);
				}),
			),
		);
	}
});

/**
 * A `## ` section whose heading is not a `YYYY-MM-DD` date is an author's text: `mergeLog` keeps it verbatim, right after
 * the dated group it followed (before the first dated group it is part of the text under the title), and never reorders or
 * rewrites it. The dated groups around it are merged and sorted as before.
 */
describe("log.md sections whose heading is not a date", () => {
	const A = "## 2026-09-03\n\n* Added A\n\n";
	const NOTES = "## Notes\n\nSome hand-written notes, with a [link](project.md).\n\n* not a log entry\n\n";
	const B = "## 2026-09-01\n\n* Added B\n";
	const add = (date: string, title: string): LogAddition => ({ date, title, added: true });
	/** The log as `Bundle.load` parses it (real group ranges), merged with `additions`. */
	const mergeText = (source: string, additions: ReadonlyArray<LogAddition>) =>
		withRealBundle({ "log.md": source }, (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const doc = bundle.logs.get("");
				if (doc === undefined) return yield* Effect.die("the log did not parse");
				return mergeLog({ doc, source }, additions);
			}),
		);

	it.effect("a section between two dated groups survives untouched, with no additions", () =>
		mergeText(`# Log\n\n${A}${NOTES}${B}`, []).pipe(
			Effect.map((text) => assert.strictEqual(text, `# Log\n\n${A}${NOTES}${B}`)),
		),
	);

	it.effect("it stays after the group it followed when additions land above it, below it and in both groups", () =>
		mergeText(`# Log\n\n${A}${NOTES}${B}`, [
			add("2026-09-05", "Newest"),
			add("2026-09-03", "Fresh1"),
			add("2026-09-01", "Fresh2"),
			add("2026-08-01", "Oldest"),
		]).pipe(
			Effect.map((text) =>
				assert.strictEqual(
					text,
					`# Log\n\n## 2026-09-05\n\n* Added Newest\n\n## 2026-09-03\n\n* Added A\n* Added Fresh1\n\n${NOTES}## 2026-09-01\n\n* Added B\n* Added Fresh2\n\n## 2026-08-01\n\n* Added Oldest\n`,
				),
			),
		),
	);

	it.effect(
		"a new date between the two groups goes after the section, which stays right after the group above it",
		() =>
			mergeText(`# Log\n\n${A}${NOTES}${B}`, [add("2026-09-02", "Between")]).pipe(
				Effect.map((text) => assert.strictEqual(text, `# Log\n\n${A}${NOTES}## 2026-09-02\n\n* Added Between\n\n${B}`)),
			),
	);

	it.effect("a section at the top, before every group, stays in place and new groups follow it", () =>
		mergeText(`# Log\n\n${NOTES}${A}${B}`, [add("2026-09-05", "Newest")]).pipe(
			Effect.map((text) => assert.strictEqual(text, `# Log\n\n${NOTES}## 2026-09-05\n\n* Added Newest\n\n${A}${B}`)),
		),
	);

	it.effect("a section at the end stays after the last dated group, and an addition to that group lands above it", () =>
		mergeText(`# Log\n\n${A}${B}\n${NOTES.trimEnd()}\n`, [
			add("2026-09-01", "Fresh"),
			add("2026-09-05", "Newest"),
		]).pipe(
			Effect.map((text) =>
				assert.strictEqual(
					text,
					`# Log\n\n## 2026-09-05\n\n* Added Newest\n\n${A}## 2026-09-01\n\n* Added B\n* Added Fresh\n\n${NOTES.trimEnd()}\n`,
				),
			),
		),
	);

	it.effect("several sections, one at each place, all survive in order, and a second merge changes nothing", () => {
		const TOP = "## Top\n\nIntro prose.\n\n";
		const END = "## Archive\n\nOld things.\n";
		const source = `# Log\n\n${TOP}${A}${NOTES}${B}\n${END}`;
		return Effect.gen(function* () {
			const once = yield* mergeText(source, [add("2026-09-03", "Fresh")]);
			for (const section of [TOP, NOTES, END]) assert.include(once, section.trimEnd());
			assert.isBelow(once.indexOf("## Top"), once.indexOf("## 2026-09-03"));
			assert.isBelow(once.indexOf("## 2026-09-03"), once.indexOf("## Notes"));
			assert.isBelow(once.indexOf("## Notes"), once.indexOf("## 2026-09-01"));
			assert.isBelow(once.indexOf("## 2026-09-01"), once.indexOf("## Archive"));
			// The same document merged again with nothing to add is unchanged.
			const twice = yield* mergeText(once, []);
			assert.strictEqual(twice, once);
			// And so is merging the same addition again: the item is already there, so the caller asks for no addition; with
			// none, the text is the same.
			const thrice = yield* mergeText(twice, []);
			assert.strictEqual(thrice, once);
		});
	});

	it.effect("control: with no non-date section the merge is what it always was", () =>
		mergeText(`# Log\n\n${A}${B}`, [add("2026-09-05", "Newest")]).pipe(
			Effect.map((text) => assert.strictEqual(text, `# Log\n\n## 2026-09-05\n\n* Added Newest\n\n${A}${B}`)),
		),
	);

	it.effect("syncLog keeps the sections in a CRLF log.md, in its own line endings", () => {
		const source = `# Log\n\n${A}${NOTES}${B}`.replaceAll("\n", "\r\n");
		const mod = "---\ntype: Module\ntitle: Fresh\n---\n\n# Fresh\n";
		return withRealBundle({ "fresh.md": mod, "log.md": source }, (root) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root });
				const result = yield* syncLog(
					bundle,
					new Map([[Option.getOrThrow(ConceptId.normalize("fresh.md")), committed("2026-09-05T00:00:00Z", true)]]),
					false,
				);
				assert.deepStrictEqual(result.written, ["log.md"]);
				const text = yield* Effect.promise(() => readFile(join(root, "log.md"), "utf8"));
				assert.strictEqual(
					text,
					`# Log\n\n## 2026-09-05\n\n* Added Fresh\n\n${A}${NOTES}${B}`.replaceAll("\n", "\r\n"),
				);
			}),
		);
	});
});
