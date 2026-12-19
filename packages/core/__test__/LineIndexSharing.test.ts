import { assert, describe, it } from "@effect/vitest";
import { LineIndex } from "@effected/source";
import { Effect, Result } from "effect";
import { vi } from "vitest";
import { Bundle } from "../src/Bundle.js";
import { DiagnosticRange } from "../src/Diagnostic.js";
import type { LinkTargets } from "../src/Graph.js";
import { Graph } from "../src/Graph.js";

/** Runs `use`, and returns how many times `LineIndex.make` ran during it; the spy is restored whatever happens. */
const countIndexBuilds = <A>(use: () => A): Effect.Effect<{ readonly builds: number; readonly value: A }> =>
	Effect.acquireUseRelease(
		Effect.sync(() => vi.spyOn(LineIndex, "make")),
		(spy) =>
			Effect.sync(() => {
				const value = use();
				return { builds: spy.mock.calls.length, value };
			}),
		(spy) => Effect.sync(() => spy.mockRestore()),
	);

const logOf = (entries: number): string =>
	`# Log\n\n## 2026-01-01\n\n${Array.from({ length: entries }, (_, at) => `- entry ${at}\n`).join("")}`;

const indexOf = (entries: number): string =>
	`# Notes\n\n${Array.from({ length: entries }, (_, at) => `- [Note ${at}](note-${at}.md) - about ${at}\n`).join("")}`;

const conceptWithLinks = (links: number): string =>
	`---\ntype: Note\n---\n\n${Array.from({ length: links }, (_, at) => `[l${at}](other-${at}.md)\n\n`).join("")}`;

/**
 * The builds the kit's own parse makes over `text`: `parseFile` builds an index through `Bundle.parseDocument`, and
 * okfit's reserved-file parsers add none to it, whatever the entry count. The baseline must be above zero, or a spy
 * that saw nothing would satisfy every `builds === baseline` assertion below.
 */
const parseBaseline = (text: string): Effect.Effect<number> =>
	Effect.map(
		countIndexBuilds(() => Bundle.parseDocument(text)),
		({ builds }) => {
			assert.isAbove(builds, 0);
			return builds;
		},
	);

describe("one line index per document", () => {
	it.effect("the spy counts a `fromOffset` call as one build, so a count of zero means no build", () =>
		Effect.gen(function* () {
			const { builds, value } = yield* countIndexBuilds(() => DiagnosticRange.fromOffset("a\nb\n", 2, 1));
			assert.strictEqual(builds, 1);
			assert.strictEqual(value.line, 1);
		}),
	);

	for (const entries of [5, 600]) {
		it.effect(`parseFile of a log with ${entries} entries builds no index beyond the kit's own parse`, () =>
			Effect.gen(function* () {
				const text = logOf(entries);
				const baseline = yield* parseBaseline(text);
				const { builds, value } = yield* countIndexBuilds(() => Bundle.parseFile("log.md", text));
				assert.strictEqual(builds, baseline);
				assert.strictEqual(value.log?.groups[0]?.items.length, entries);
			}),
		);
	}

	it.effect("parseFile of an index with 200 entries builds no index beyond the kit's own parse", () =>
		Effect.gen(function* () {
			const text = indexOf(200);
			const baseline = yield* parseBaseline(text);
			const { builds, value } = yield* countIndexBuilds(() => Bundle.parseFile("index.md", text));
			assert.strictEqual(builds, baseline);
			assert.strictEqual(value.index?.sections[0]?.entries.length, 200);
		}),
	);

	it.effect("documentEdges over a concept with 50 links builds no index beyond the parse's", () =>
		Effect.gen(function* () {
			const parsed = Bundle.parseFile("concept.md", conceptWithLinks(50));
			const concept = parsed.concept;
			if (concept === undefined) return assert.fail("the sample must load as a concept");
			const targets: LinkTargets = {
				files: new Set(Array.from({ length: 50 }, (_, at) => `other-${at}.md`)),
				concepts: new Set(),
				rootFallback: false,
				slugs: new Map(),
			};
			const { builds, value } = yield* countIndexBuilds(() => Graph.documentEdges(concept, targets));
			assert.isAbove(value.length, 0);
			assert.strictEqual(builds, 0);
		}),
	);

	it.effect("forFrontmatterPath and forFrontmatterKey over one parsed document build no index", () =>
		Effect.gen(function* () {
			const parsed = Bundle.parseDocument("---\ntype: Note\ntitle: A\n---\n\nbody\n");
			if (Result.isFailure(parsed)) return assert.fail("the sample must parse");
			const document = parsed.success;
			const { builds, value } = yield* countIndexBuilds(() => [
				DiagnosticRange.forFrontmatterPath(document, ["type"]),
				DiagnosticRange.forFrontmatterPath(document, ["title"]),
				DiagnosticRange.forFrontmatterKey(document, ["title"]),
			]);
			assert.strictEqual(value.filter((range) => range !== undefined).length, 3);
			assert.strictEqual(builds, 0);
		}),
	);
});
