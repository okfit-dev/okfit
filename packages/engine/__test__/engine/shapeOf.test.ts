import { assert, describe, it } from "@effect/vitest";
import { MarkdownEdit } from "@effected/markdown";
import { Effect, Option, Result } from "effect";
import { make as makePinned } from "../../src/engine/Engine.js";
import { SHAPE_CONFIG_TYPES, SHAPE_DOCUMENTS } from "../fixtures/shapes.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, inputsAt, pinned, validating } from "../utils/engine.js";

// `Engine.shapeOf`: a document's resolved shape and the edit that inserts each missing section, over the text the caller
// holds. The placement itself is core's (`ShapeCompare.test.ts`) and the kit's.

const FILE = "runbook-missing.md";
const TEXT = SHAPE_DOCUMENTS[FILE] ?? "";
const SEED = { [`${ROOT}/${FILE}`]: TEXT };

const inputs = (types = SHAPE_CONFIG_TYPES()) => inputsAt(ROOT, { config: { ...sessionConfig(), types } });

const pinnedEngine = Effect.gen(function* () {
	const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
	yield* committing(engine, [pinned(inputs())]);
	return engine;
});

describe("Engine.shapeOf", () => {
	it.effect("answers the type's shape and the edit of each missing section, in the words of the diagnostic", () =>
		Effect.gen(function* () {
			const engine = yield* pinnedEngine;
			const { current } = yield* validating(engine);
			const reported = (current.get(FILE) ?? []).filter((entry) => entry.code === "shape-section-missing");
			const found = Option.getOrThrow(yield* engine.shapeOf(ROOT, FILE, TEXT));
			assert.strictEqual(found.shape.type, "Runbook");
			assert.deepStrictEqual(found.shape.order, ["trigger", "steps", "observable-end-state"]);
			assert.deepStrictEqual(
				found.missing.map((entry) => [entry.section, entry.heading, entry.message]),
				[["steps", "Steps", reported[0]?.message ?? ""]],
			);
			const [steps] = found.missing;
			if (steps === undefined) return assert.fail("no missing section");
			assert.strictEqual(
				MarkdownEdit.applyAll(TEXT, [Result.getOrThrow(steps.edit)]),
				TEXT.replace("## End state", "## Steps\n\n## End state"),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reads the text it is given, not the one last validated, and needs no validation first", () =>
		Effect.gen(function* () {
			const engine = yield* pinnedEngine;
			const now = TEXT.replace("## End state", "## Steps\n\n1. Do it.\n\n## End state");
			assert.deepStrictEqual(Option.getOrThrow(yield* engine.shapeOf(ROOT, FILE, now)).missing, []);
			assert.lengthOf(Option.getOrThrow(yield* engine.shapeOf(ROOT, FILE, TEXT)).missing, 1);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("keeps the reason a section has no place", () =>
		Effect.gen(function* () {
			const engine = yield* pinnedEngine;
			const open = "---\ntype: Runbook\ntitle: R\n---\n\n# R\n\n## Trigger\n\n<!-- unfinished\n";
			const { missing } = Option.getOrThrow(yield* engine.shapeOf(ROOT, FILE, open));
			assert.deepStrictEqual(
				missing.map((entry) => [entry.section, Result.isFailure(entry.edit) ? entry.edit.failure.reason : "placed"]),
				[
					["steps", "unclosed-html-block"],
					["observable-end-state", "unclosed-html-block"],
				],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("follows the committed config", () =>
		Effect.gen(function* () {
			const engine = yield* pinnedEngine;
			yield* committing(engine, [pinned(inputs({ Runbook: { shape: false } }))]);
			assert.isTrue(Option.isNone(yield* engine.shapeOf(ROOT, FILE, TEXT)));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("is None for a type with no shape, a type named like a prototype member, no concept and no root", () =>
		Effect.gen(function* () {
			const engine = yield* pinnedEngine;
			const typed = (type: string) => TEXT.replace("type: Runbook", `type: ${type}`);
			const none = [
				[ROOT, FILE, typed("Note")],
				[ROOT, FILE, typed("Fixture")],
				[ROOT, FILE, typed("Undeclared")],
				[ROOT, FILE, typed("constructor")],
				[ROOT, FILE, "# No frontmatter\n"],
				[ROOT, FILE, "---\ntype: [\n---\n\n# Broken\n"],
				[ROOT, "index.md", TEXT],
				["/elsewhere", FILE, TEXT],
			] as const;
			for (const [root, file, text] of none) {
				assert.isTrue(Option.isNone(yield* engine.shapeOf(root, file, text)), `${root} ${file} ${text.slice(0, 40)}`);
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
