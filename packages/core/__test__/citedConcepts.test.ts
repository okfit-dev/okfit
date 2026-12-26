import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Path } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { ConceptId } from "../src/ConceptId.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { Graph } from "../src/Graph.js";
import { PROFILE_MAY_DEFAULT } from "../src/LintTable.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { CHECK_NOW } from "./utils/checkRun.js";

const CODE = "cited-concept-missing";
const concept = (body: string): string => `---\ntype: Note\n---\n\n# Note\n\n${body}\n`;

/** What the check gives for a concept `modules/a.md` with this body, in a bundle that also has the `extra` files. */
const lint = (body: string, extra: Readonly<Record<string, string>> = {}) =>
	Effect.gen(function* () {
		const files = {
			"modules/a.md": concept(body),
			"decisions/real.md": concept("Real."),
			"decisions/area/deep.md": concept("Deep."),
			"notes/plain.md": "No frontmatter.\n",
			...extra,
		};
		const seed = Object.fromEntries(Object.entries(files).map(([path, text]) => [`/b/${path}`, text]));
		const bundle = yield* Bundle.load({ root: "/b" }).pipe(
			Effect.provide(Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer)),
		);
		const loaded = bundle.concepts.get("modules/a" as ConceptId);
		return yield* CoreChecks.citedConceptMissing.run({
			root: "/b",
			file: "modules/a.md",
			values: {
				document: { file: "modules/a.md", diagnostics: [], ...(loaded === undefined ? {} : { concept: loaded }) },
				targets: Graph.linkTargets(bundle),
			},
			now: CHECK_NOW,
		});
	});

const silent = (bodies: ReadonlyArray<string>, extra?: Readonly<Record<string, string>>) =>
	Effect.forEach(bodies, (body) =>
		Effect.map(lint(body, extra), (found) =>
			assert.deepStrictEqual(
				found.map(({ message }) => message),
				[],
				body,
			),
		),
	);

describe(CODE, () => {
	it("is off by default, and a profile may set it", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, CODE), "off");
		assert.isTrue(PROFILE_MAY_DEFAULT.cited_concept_missing);
	});

	it.effect("names the id that has no file, on its code span, with or without .md", () =>
		Effect.gen(function* () {
			const body = "See `decisions/missing-name` and\n`decisions/gone.md`.";
			const text = concept(body);
			const found = yield* lint(body);
			assert.deepStrictEqual(
				found.map(({ code, file, range }) => [
					code,
					file,
					text.slice(range?.offset, (range?.offset ?? 0) + (range?.length ?? 0)),
				]),
				[
					[CODE, "modules/a.md", "`decisions/missing-name`"],
					[CODE, "modules/a.md", "`decisions/gone.md`"],
				],
			);
			assert.include(found[0]?.message, '"decisions/missing-name"');
			assert.include(found[0]?.message, '"decisions/missing-name.md"');
			assert.include(found[1]?.message, '"decisions/gone.md"');
		}),
	);

	it.effect("reports each span, wherever the prose holds it, and an id below a subdirectory", () =>
		Effect.gen(function* () {
			const found = yield* lint(
				"## `decisions/x`\n\n- `decisions/x`\n\n| a |\n| - |\n| `decisions/area/y` |\n\n> **`decisions/x`**",
			);
			assert.lengthOf(found, 4);
		}),
	);

	it.effect("says nothing of an id that has a file, one that is no concept included", () =>
		silent(
			["`decisions/real` `decisions/real.md` `decisions/area/deep` `modules/a`", "`decisions/raw` `decisions/area`"],
			{
				"decisions/raw.md": "No frontmatter.\n",
			},
		),
	);

	it.effect("says nothing of an ordinary code span", () =>
		silent([
			"`missing-name` `pnpm build` `a/b` `packages/core` `src/index.ts` `application/json`",
			"`/decisions/x` `./decisions/x` `../decisions/x` `decisions/` `decisions//x` `decisions/x/`",
			"`decisions/*.md` `decisions/<name>` `decisions/{a,b}` `decisions/...` `decisions/x.png` `decisions/x.ts`",
			"`decisions/x#heading` `decisions/x.md#heading` `see decisions/x` `kit:decisions/x` `Decisions/x`",
			"`decisions/index` `decisions/index.md` `decisions/log.md`",
		]),
	);

	it.effect("leaves the text of a link, a code block and plain prose alone", () =>
		silent([
			"[`decisions/x`](../decisions/x.md) and [`decisions/x`][ref]\n\n[ref]: ../decisions/x.md",
			"```\ndecisions/x\n```\n\n    `decisions/x`",
			"decisions/x and \\`decisions/x\\`",
		]),
	);

	it.effect("takes only a top-level directory that holds a concept, itself or below it", () =>
		Effect.gen(function* () {
			yield* silent(["`notes/x` `assets/x`"], { "assets/pic.png": "" });
			const found = yield* lint("`guides/x`", { "guides/start/one.md": concept("One.") });
			assert.lengthOf(found, 1);
		}),
	);

	it.effect("shows a hidden character of the id as a marker", () =>
		Effect.gen(function* () {
			const [found] = yield* lint("`decisions/a\u3164b`");
			assert.include(found?.message, "a<U+3164>b");
			assert.notInclude(JSON.stringify(found), "\u3164");
		}),
	);
});
