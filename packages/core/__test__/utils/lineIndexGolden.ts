// The ranges core reports for the reserved files and the link graph, as plain data. The same function runs over the
// implementation under test and, once, over the implementation before the shared line index, so a stored golden
// pins what that change must not alter. It imports types only: the caller passes `Bundle` and `Graph`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Bundle } from "../../src/Bundle.js";
import type { DiagnosticRange } from "../../src/Diagnostic.js";
import type { Graph } from "../../src/Graph.js";
import { FIXTURES_DIR } from "./fixtures.js";

/** The fixture directory: texts with CRLF, a byte-order mark, an astral character and frontmatter, stored byte exact. */
export const LINE_INDEX_FIXTURES_DIR = join(FIXTURES_DIR, "line-index");

/** Bundle-relative file name to its fixture file, in load order (the root index first). */
export const LINE_INDEX_FILES: ReadonlyArray<readonly [string, string]> = [
	["index.md", "index.txt"],
	["log.md", "log.txt"],
	["sub/index.md", "sub-index.txt"],
	["sub/log.md", "sub-log.txt"],
	["concept-crlf.md", "concept-crlf.txt"],
	["concept-lf.md", "concept-lf.txt"],
	["other.md", "other.txt"],
];

/** The fixture texts, read byte exact (`utf8` keeps a leading byte-order mark). */
export const readLineIndexTexts = (): ReadonlyArray<readonly [string, string]> =>
	LINE_INDEX_FILES.map(([file, fixture]) => [file, readFileSync(join(LINE_INDEX_FIXTURES_DIR, fixture), "utf8")]);

/** The stored golden: produced by the implementation before the shared line index. */
export const LINE_INDEX_GOLDEN_PATH = join(LINE_INDEX_FIXTURES_DIR, "golden.json");

type Span = readonly [offset: number, length: number, line: number, character: number];

const spanOf = (range: DiagnosticRange | undefined): Span | null =>
	range === undefined ? null : [range.offset, range.length, range.line, range.character];

/** The reserved-file, diagnostic and edge ranges of the fixtures, as JSON-safe plain data. */
export const lineIndexGolden = (
	api: { readonly Bundle: typeof Bundle; readonly Graph: typeof Graph },
	texts: ReadonlyArray<readonly [string, string]>,
) => {
	const { Bundle: B, Graph: G } = api;
	const parsed = new Map(texts.map(([file, text]) => [file, B.parseFile(file, text)] as const));
	const files = [...parsed].map(([file, one]) => ({
		file,
		diagnostics: one.diagnostics.map((d) => ({
			code: d.code,
			severity: d.severity,
			message: d.message,
			range: spanOf(d.range),
		})),
		log: one.log?.groups.map((group) => ({
			date: group.date,
			range: spanOf(group.range),
			items: group.items.map((item) => ({ text: item.text, range: spanOf(item.range) })),
		})),
		index: one.index?.sections.map((section) => ({
			heading: section.heading,
			range: spanOf(section.range),
			entries: section.entries.map((entry) => ({
				title: entry.title,
				target: entry.target,
				description: entry.description,
				range: spanOf(entry.range),
			})),
		})),
	}));
	const bundle = B.assemble(
		{
			root: "/okf",
			files: texts.map(([file]) => file),
			walk: [],
			entries: texts.map(([file, text]) => ({ file, text })),
		},
		parsed,
	);
	const targets = G.linkTargets(bundle);
	const edges = [...bundle.concepts.values()].flatMap((concept) =>
		G.documentEdges(concept, targets).map((edge) => ({
			from: edge.from,
			to: edge.to,
			kind: edge.kind,
			source: edge.data.source,
			field: edge.data.field,
			raw: edge.data.raw,
			position: spanOf(edge.data.position),
		})),
	);
	// `JSON` drops the `undefined` of an absent description or field, as the stored file does.
	return JSON.parse(JSON.stringify({ files, edges })) as unknown;
};
