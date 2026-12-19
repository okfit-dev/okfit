import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { LineIndex } from "@effected/source";
import { DateTime, Effect, Option } from "effect";
import { vi } from "vitest";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { registerHover } from "../../src/features/hover.js";
import type { Hover, HoverParams } from "../../src/protocol/types.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import type { SessionRegistryShape } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { makeCapturingTransport } from "../utils/fakeTransport.js";
import { copyFixtureProject } from "../utils/fixture.js";
import { testPlatform } from "../utils/platform.js";

/**
 * `registerHover`'s single handler, task 6 of the phase 4 plan. Wired
 * against a fake transport that only captures the registered handler (no
 * JSON-RPC round trip), mirroring `navigation.test.ts`'s harness:
 * `session.revalidate` is called directly, exactly once per test, to
 * populate `bundle()`/`graph()`; nothing here goes through the scheduler.
 * The fixture's `.okfit.toml` is overwritten with a config declaring
 * `[types.Module]` (description, guidance) and `[types.Module.fields.kind]`
 * (an extension field description) so the type-value and field-key hover
 * cases have real vocabulary to render.
 */

const platform = testPlatform();

/** Declares `[types.Module]` (description, guidance) and `[types.Module.fields.kind]` (an extension field), over the fixture's own lint table. */
const CONFIG = `[lint]
generated_at_drift = "off"
status_missing = "off"

[types.Module]
description = "A packaged unit of code with an owner and a boundary."
guidance = "State the boundary and who owns it."

[types.Module.fields.kind]
description = "Which package shape this module is."
`;

const setup = () =>
	Effect.gen(function* () {
		const { root } = yield* copyFixtureProject();
		yield* Effect.promise(() => writeFile(join(root, ".okfit.toml"), CONFIG, "utf8"));
		const { transport, call } = makeCapturingTransport();
		const registry = yield* makeSessionRegistry({
			delay: "10 millis",
			maxWait: "10 seconds",
			onRevalidate: () => Effect.void,
			onDispose: () => Effect.void,
		});
		yield* registerHover(transport, registry, yield* makeDocumentMemory());
		yield* registry.setFolders([root]);
		return {
			root,
			registry,
			call,
			sourcePath: join(root, "okf", "modules", "alpha.md"),
			targetPath: join(root, "okf", "modules", "beta.md"),
		};
	});

/** Opens `path` with `text` on its owning session, then revalidates directly so `bundle()`/`graph()` are populated. */
const openAndRevalidate = (registry: SessionRegistryShape, path: string, text: string) =>
	Effect.gen(function* () {
		const handle = Option.getOrThrow(yield* registry.sessionFor(path));
		yield* handle.session.open(path, text, 1);
		const now = yield* DateTime.now;
		yield* handle.session.revalidate({ now, tier: "full" });
	});

const TARGET = `---
type: Module
title: Target Concept
description: A tiny synthetic concept used only by @okfit/lsp's own hover tests.
status: stable
stale_after: "1965-01-01T00:00:00Z"
verified:
  - by: "human:fixture-author"
    at: "2026-01-01T00:00:00Z"
generated:
  by: "human:fixture-author"
  at: "2026-01-01T00:00:00Z"
---

# Target Concept

Nothing here is read by production code.
`;

const SOURCE = `---
type: Module
title: Source Concept
description: A tiny synthetic concept used only by @okfit/lsp's own hover tests.
resource: beta.md
kind: primary
generated:
  by: "human:fixture-author"
  at: "2026-01-01T00:00:00Z"
---

# Source Concept

See [Target](beta.md) for detail. Plain text with nothing to hover over.
`;

/** Links to a missing target (`missing.md`, no such file) and a file-kind target (`notes.txt`, a real bundle file that is never a concept). */
const SOURCE_WITH_BROKEN_LINKS = `---
type: Module
title: Source With Broken Links
description: A tiny synthetic concept used only by @okfit/lsp's own hover tests.
generated:
  by: "human:fixture-author"
  at: "2026-01-01T00:00:00Z"
---

# Source With Broken Links

See [Missing](missing.md) and [Notes](notes.txt).
`;

const positionOf = (text: string, needle: string): { readonly line: number; readonly character: number } => {
	const offset = text.indexOf(needle);
	const before = text.slice(0, offset);
	const line = before.split("\n").length - 1;
	const character = offset - before.lastIndexOf("\n") - 1;
	return { line, character };
};

/** `hover.contents` narrowed to `{ kind, value }`; fails the test outright when `hover` is `null`. */
const contentsOf = (hover: Hover | null): { readonly kind: string; readonly value: string } => {
	if (hover === null) throw new Error("expected a non-null hover result");
	return hover.contents as { readonly kind: string; readonly value: string };
};

describe("registerHover", () => {
	it.effect("a body link renders the target's title, type, status, trust tier and staleness", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath, targetPath } = yield* setup();
			yield* openAndRevalidate(registry, targetPath, TARGET);
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "[Target]");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});

			const { kind, value } = contentsOf(hover);
			assert.strictEqual(kind, "markdown");
			assert.include(value, "Target Concept");
			assert.include(value, "`Module`");
			assert.include(value, "`stable`");
			assert.include(value, "`human-reviewed`");
			assert.include(value, "`stale`");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("a body link to a target with an unreadable stale_after renders `staleness: malformed`", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath, targetPath } = yield* setup();
			const malformedTarget = TARGET.replace('stale_after: "1965-01-01T00:00:00Z"', "stale_after: next tuesday");
			assert.notStrictEqual(malformedTarget, TARGET);
			yield* openAndRevalidate(registry, targetPath, malformedTarget);
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "[Target]");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});

			const { value } = contentsOf(hover);
			assert.include(value, "- staleness: `malformed`");
			// control: the readable past stale_after is `stale`, not `malformed` (previous test)
			assert.notInclude(value, "`stale`");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("a body link to a human-verified, unbound target renders `integrity: drifted (unbound)`", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath, targetPath } = yield* setup();
			yield* openAndRevalidate(registry, targetPath, TARGET);
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "[Target]");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});

			const { value } = contentsOf(hover);
			assert.include(value, "- integrity: `drifted (unbound)`");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("a target with no human verification renders `integrity: none`", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath, targetPath } = yield* setup();
			yield* openAndRevalidate(registry, targetPath, TARGET.replace(/verified:\n {2}- by[^\n]*\n {4}at[^\n]*\n/, ""));
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "[Target]");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});

			assert.include(contentsOf(hover).value, "- integrity: `none`");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("a frontmatter resource edge renders the same target facts", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath, targetPath } = yield* setup();
			yield* openAndRevalidate(registry, targetPath, TARGET);
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "beta.md\nkind");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});

			const { value } = contentsOf(hover);
			assert.include(value, "Target Concept");
			assert.include(value, "`Module`");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect(
		"hover on a missing-kind edge answers null; hover on a file-kind edge (a link to a non-concept file) answers null (positive control above)",
		() =>
			Effect.gen(function* () {
				const { root, registry, call } = yield* setup();
				yield* Effect.promise(() => writeFile(join(root, "okf", "modules", "notes.txt"), "not a concept\n", "utf8"));
				const brokenPath = join(root, "okf", "modules", "broken.md");
				yield* openAndRevalidate(registry, brokenPath, SOURCE_WITH_BROKEN_LINKS);

				const missingPosition = positionOf(SOURCE_WITH_BROKEN_LINKS, "[Missing]");
				const missingHover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
					textDocument: { uri: LspUri.fromPath(brokenPath, URI_OPTIONS) },
					position: { line: missingPosition.line, character: missingPosition.character + 1 },
				});
				assert.isNull(missingHover);

				const notesPosition = positionOf(SOURCE_WITH_BROKEN_LINKS, "[Notes]");
				const notesHover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
					textDocument: { uri: LspUri.fromPath(brokenPath, URI_OPTIONS) },
					position: { line: notesPosition.line, character: notesPosition.character + 1 },
				});
				assert.isNull(notesHover);
			}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect(
		"a field key does not fire on a nested key (generated.by) or on the type key itself; a top-level field key still fires (positive control above)",
		() =>
			Effect.gen(function* () {
				const { registry, call, sourcePath } = yield* setup();
				yield* openAndRevalidate(registry, sourcePath, SOURCE);

				const nested = positionOf(SOURCE, "by:");
				const nestedHover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
					textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
					position: nested,
				});
				assert.isNull(nestedHover);

				const typeKey = positionOf(SOURCE, "type: Module");
				const typeKeyHover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
					textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
					position: typeKey,
				});
				assert.isNull(typeKeyHover);
			}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("the type: value renders the declared type's description and guidance", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath } = yield* setup();
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "Module\ntitle");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});

			const { value } = contentsOf(hover);
			assert.include(value, "A packaged unit of code with an owner and a boundary.");
			assert.include(value, "State the boundary and who owns it.");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("a field key renders that field's own description", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath } = yield* setup();
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const line = SOURCE.split("\n").findIndex((entry) => entry.startsWith("kind:"));
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line, character: 1 },
			});

			const { value } = contentsOf(hover);
			assert.include(value, "Which package shape this module is.");
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	for (const [name, eol] of [
		["CRLF", "\r\n"],
		["bare-CR", "\r"],
	] as const) {
		it.effect(`a field key on a ${name} document is found on its own line, not by splitting on LF`, () =>
			Effect.gen(function* () {
				const { registry, call, sourcePath } = yield* setup();
				const text = SOURCE.replaceAll("\n", eol);
				yield* openAndRevalidate(registry, sourcePath, text);

				// Count line breaks the way LSP does (CRLF, CR and LF each end one line), independent of the fix.
				const line = text.slice(0, text.indexOf("kind:")).split(/\r\n|\r|\n/).length - 1;
				assert.isAbove(line, 0);
				const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
					textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
					position: { line, character: 1 },
				});

				const { value } = contentsOf(hover);
				assert.include(value, "Which package shape this module is.");
			}).pipe(Effect.provide(platform), Effect.scoped),
		);
	}

	it.effect("a hover request answers from the document's own line index and builds none", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath } = yield* setup();
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const line = SOURCE.split("\n").findIndex((entry) => entry.startsWith("kind:"));
			const position = positionOf(SOURCE, "Module\ntitle");
			const requests = [
				{ line, character: 1 },
				{ line: position.line, character: position.character + 1 },
			];
			const answers = yield* Effect.acquireUseRelease(
				Effect.sync(() => vi.spyOn(LineIndex, "make")),
				(spy) =>
					Effect.gen(function* () {
						const out: Array<string> = [];
						for (const request of requests) {
							const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
								textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
								position: request,
							});
							out.push(contentsOf(hover).value);
						}
						return { out, builds: spy.mock.calls.length };
					}),
				(spy) => Effect.sync(() => spy.mockRestore()),
			);
			// Both requests found their hover, so the path under test ran; neither scanned the text again.
			assert.include(answers.out[0], "Which package shape this module is.");
			assert.include(answers.out[1], "A packaged unit of code with an owner and a boundary.");
			assert.strictEqual(answers.builds, 0);
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("plain body text answers null (positive control above)", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath } = yield* setup();
			yield* openAndRevalidate(registry, sourcePath, SOURCE);

			const position = positionOf(SOURCE, "Plain text");
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: position.line, character: position.character + 1 },
			});
			assert.isNull(hover);
		}).pipe(Effect.provide(platform), Effect.scoped),
	);

	it.effect("null before the first revalidate (no hang)", () =>
		Effect.gen(function* () {
			const { registry, call, sourcePath } = yield* setup();
			assert.isTrue(Option.isSome(yield* registry.sessionFor(sourcePath)));
			const hover = yield* call<HoverParams, Hover | null>("textDocument/hover", {
				textDocument: { uri: LspUri.fromPath(sourcePath, URI_OPTIONS) },
				position: { line: 0, character: 0 },
			});
			assert.isNull(hover);
		}).pipe(Effect.provide(platform), Effect.scoped),
	);
});
