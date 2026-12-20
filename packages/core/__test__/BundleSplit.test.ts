import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Option } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { ConceptId } from "../src/ConceptId.js";
import { bundleSnapshot, parseEntries } from "./utils/bundleSnapshot.js";
import {
	BAD_BUNDLES,
	MOUNT,
	OKF_BUNDLES,
	badBundleAtRootPlatform,
	okfBundleAtRootPlatform,
	platform,
} from "./utils/fixtures.js";
import { platformWithFaults } from "./utils/memPlatform.js";

/** What `Bundle.load` does, spelled out in its three steps. */
const splitLoad = (root: string) =>
	Effect.gen(function* () {
		const read = yield* Bundle.read({ root });
		return Bundle.assemble(read, parseEntries(read));
	});

describe("load equals assemble over read and parseFile", () => {
	for (const name of OKF_BUNDLES) {
		it.effect(`vendored bundle ${name}`, () =>
			Effect.gen(function* () {
				const loaded = yield* Bundle.load({ root: MOUNT });
				const split = yield* splitLoad(MOUNT);
				assert.deepStrictEqual(bundleSnapshot(split), bundleSnapshot(loaded));
				assert.isAbove(loaded.concepts.size, 0);
			}).pipe(Effect.provide(okfBundleAtRootPlatform(name))),
		);
	}
	for (const name of BAD_BUNDLES) {
		it.effect(`non-conformant bundle ${name}`, () =>
			Effect.gen(function* () {
				const loaded = yield* Bundle.load({ root: MOUNT });
				const split = yield* splitLoad(MOUNT);
				assert.deepStrictEqual(bundleSnapshot(split), bundleSnapshot(loaded));
			}).pipe(Effect.provide(badBundleAtRootPlatform(name))),
		);
	}
});

describe("Bundle.read", () => {
	it.effect("lists every surviving file and one entry per Markdown file in file order", () =>
		Effect.gen(function* () {
			const read = yield* Bundle.read({ root: MOUNT });
			assert.deepStrictEqual(read.files, ["a.md", "b.md", "data.json"]);
			assert.deepStrictEqual(
				read.entries.map((entry) => entry.file),
				["a.md", "b.md"],
			);
			assert.deepStrictEqual(read.entries[0], { file: "a.md", text: "---\ntype: Note\n---\n" });
			assert.deepStrictEqual(read.walk, []);
		}).pipe(
			Effect.provide(
				platform({
					[`${MOUNT}/a.md`]: "---\ntype: Note\n---\n",
					[`${MOUNT}/b.md`]: "no frontmatter\n",
					[`${MOUNT}/data.json`]: "{}",
				}),
			),
		),
	);
});

describe("a refused read keeps its finding in file order", () => {
	const text = { a: "no frontmatter\n", b: "---\ntype: Note\n---\n", c: "---\nnever closed\n" };
	const swap = MemoryFileSystem.interleave(
		(fs) =>
			Effect.gen(function* () {
				yield* fs.remove(`${MOUNT}/b.md`);
				yield* fs.writeFileString(`${MOUNT}/b.md`, "---\ntype: Note\n---\n\nSWAPPED\n");
			}),
		{ path: `${MOUNT}/b.md`, at: "after" },
	);
	const layer = platformWithFaults(
		{ [`${MOUNT}/a.md`]: text.a, [`${MOUNT}/b.md`]: text.b, [`${MOUNT}/c.md`]: text.c },
		{ open: swap },
	);
	it.effect("the read-changed finding sits between a.md's and c.md's parse findings, and b.md drops out", () =>
		Effect.gen(function* () {
			const read = yield* Bundle.read({ root: MOUNT });
			assert.strictEqual(swap.ran, 1, "the swap must have run");
			const refused = read.entries[1];
			assert.isTrue(refused !== undefined && "refused" in refused && refused.refused.code === "read-changed");
			const assembled = Bundle.assemble(read, parseEntries(read));
			assert.deepStrictEqual(
				assembled.diagnostics.map((d) => [d.file, d.code]),
				[
					["a.md", "frontmatter-missing"],
					["b.md", "read-changed"],
					["c.md", "frontmatter-unclosed"],
				],
			);
			assert.deepStrictEqual(assembled.files, ["a.md", "c.md"]);
			assert.deepStrictEqual([...assembled.concepts.keys()], []);
		}).pipe(Effect.provide(layer)),
	);
});

describe("Bundle.parseFile", () => {
	it("is synchronous and matches today's messages for unparseable YAML", () => {
		const parsed = Bundle.parseFile("a.md", "---\nkey: [\n---\n");
		assert.strictEqual(parsed.file, "a.md");
		assert.deepStrictEqual(
			parsed.diagnostics.map((d) => [
				d.file,
				d.code,
				d.severity,
				d.message,
				d.range?.offset,
				d.range?.length,
				d.range?.line,
				d.range?.character,
			]),
			// The values `Bundle.load` gave before the split (probed on the unsplit loader).
			[["a.md", "frontmatter-unparseable", "error", "Unclosed flow sequence (missing `]`)", 9, 1, 1, 5]],
		);
		assert.isUndefined(parsed.concept);
	});

	it("returns a concept with the legacy computation reading", () => {
		const parsed = Bundle.parseFile(
			"c.md",
			"---\ntype: Attested Computation\nruntime: bigquery\n---\n\n# Computation\n\nbody\n\n## Computation\n\n```sql\nSELECT 1\n```\n",
		);
		assert.deepStrictEqual(parsed.diagnostics, []);
		assert.strictEqual(parsed.concept?.id, "c" as ConceptId);
		assert.isTrue(Option.isSome(parsed.concept?.computationBody ?? Option.none()));
	});

	it("returns a reserved index and a log as documents, not concepts", () => {
		const index = Bundle.parseFile("index.md", '---\nokf_version: "0.3"\n---\n\n# Index\n');
		assert.isDefined(index.index);
		assert.isUndefined(index.concept);
		const log = Bundle.parseFile("log.md", "# Log\n\n## 2026-01-01\n\n- did a thing\n");
		assert.isDefined(log.log);
	});
});

describe("Bundle.assemble", () => {
	const seed = {
		[`${MOUNT}/index.md`]: '---\nokf_version: "0.3"\n---\n\n# Index\n',
		[`${MOUNT}/h2.md`]:
			"---\ntype: Attested Computation\nruntime: bigquery\n---\n\n# Revenue\n\n## Computation\n\nprose\n\n```sql\nSELECT 1\n```\n",
	};
	it.effect("applies the current computation reading when the root index declares okf_version 0.3", () =>
		Effect.gen(function* () {
			const read = yield* Bundle.read({ root: MOUNT });
			const parsed = parseEntries(read);
			// per file, the legacy reading: no depth-1 Computation section
			assert.deepStrictEqual(parsed.get("h2.md")?.concept?.computationBody, Option.none());
			const bundle = Bundle.assemble(read, parsed);
			const body = bundle.concepts.get("h2" as ConceptId)?.computationBody ?? Option.none();
			assert.deepStrictEqual(
				Option.map(body, (code) => code.trim()),
				Option.some("SELECT 1"),
			);
		}).pipe(Effect.provide(platform(seed))),
	);
	it.effect("keeps the legacy reading when the root index declares no version", () =>
		Effect.gen(function* () {
			const read = yield* Bundle.read({ root: MOUNT });
			const bundle = Bundle.assemble(read, parseEntries(read));
			assert.deepStrictEqual(bundle.concepts.get("h2" as ConceptId)?.computationBody, Option.none());
		}).pipe(Effect.provide(platform({ [`${MOUNT}/h2.md`]: seed[`${MOUNT}/h2.md`] }))),
	);

	it.effect("assemble parses an entry it has no parse for", () =>
		Effect.gen(function* () {
			const read = yield* Bundle.read({ root: MOUNT });
			const loaded = yield* Bundle.load({ root: MOUNT });
			// Control: the partial map really leaves a file out.
			const kept = parseEntries(read);
			const partial = new Map([...kept].filter(([file]) => file === "index.md"));
			assert.isAbove(kept.size, partial.size);
			// `h2.md` has no parse in `partial`: assemble parses it, and the bundle is what `load` gave for the same read.
			assert.deepStrictEqual(bundleSnapshot(Bundle.assemble(read, partial)), bundleSnapshot(loaded));
			assert.deepStrictEqual(bundleSnapshot(Bundle.assemble(read, new Map())), bundleSnapshot(loaded));
			assert.isTrue(Bundle.assemble(read, new Map()).concepts.has("h2" as ConceptId));
		}).pipe(Effect.provide(platform(seed))),
	);
});
