import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyFixtureProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

const open = () =>
	Effect.gen(function* () {
		const root = yield* copyFixtureProject("project");
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		return harness;
	});

const TOOL_NAMES = [
	"apply_generated_stamps",
	"apply_lint_fixes",
	"apply_migration_fixes",
	"concept_neighbors",
	"describe_vocabulary",
	"find_style_rules",
	"get_concept",
	"lint_text",
	"list_bundles",
	"list_concepts",
	"stale_report",
	"validate_bundle",
] as const;

/**
 * Recursively assert that every node whose `type` is `"object"` declares
 * `additionalProperties` explicitly, and that any object with declared
 * `properties` is closed (`false`), descending properties, items,
 * prefixItems, anyOf, oneOf, allOf and $defs. One structural test, not six
 * hand-written ones.
 */
const walkClosed = (node: unknown, path: string, seen: Set<unknown>): void => {
	if (typeof node !== "object" || node === null) return;
	if (seen.has(node)) return;
	seen.add(node);
	if (Array.isArray(node)) {
		node.forEach((child, index) => {
			walkClosed(child, `${path}[${index}]`, seen);
		});
		return;
	}
	const record = node as Record<string, unknown>;
	if (record.type === "object") {
		assert.isBoolean(record.additionalProperties, `${path} is an object without an explicit additionalProperties`);
		if (record.properties !== undefined) {
			assert.strictEqual(record.additionalProperties, false, `${path} declares properties but is not closed`);
		}
	}
	for (const key of ["properties", "items", "prefixItems", "anyOf", "oneOf", "allOf", "$defs"]) {
		const child = record[key];
		if (child === undefined) continue;
		if (key === "properties" || key === "$defs") {
			for (const [name, value] of Object.entries(child as Record<string, unknown>)) {
				walkClosed(value, `${path}.${key}.${name}`, seen);
			}
		} else {
			walkClosed(child, `${path}.${key}`, seen);
		}
	}
};

describe("served schema", () => {
	it.effect("serves exactly the twelve okfit tools", () =>
		Effect.gen(function* () {
			const tools = yield* (yield* open()).listTools;
			assert.deepStrictEqual(tools.map((tool) => tool.name).toSorted(), [...TOOL_NAMES]);
		}).pipe(Effect.scoped),
	);

	it.effect("every tool's input schema is closed, and an unknown key is reported by name", () =>
		Effect.gen(function* () {
			// `@effected/mcp-kit`'s `McpToolkit.layer` (`server.ts`) registers every
			// unannotated tool strict by default (`strict: "all"`), restoring the
			// closed-world input contract N-15 originally asked for: core serves
			// `additionalProperties: false` on every object node of a strict
			// tool's input schema again, where the bare `McpServer.toolkit` this
			// package used before left every tool open (matching the decoder's
			// then-default `onExcessProperty: "ignore"`). Input only: an output
			// schema may legitimately carry an open record — get_concept.outputSchema's
			// `frontmatter` (`Schema.Record(Schema.String, Schema.Unknown)`) drops
			// `additionalProperties` entirely.
			const tools = yield* (yield* open()).listTools;
			for (const tool of tools) {
				walkClosed(tool.inputSchema, `${tool.name}.inputSchema`, new Set());
			}
		}).pipe(Effect.scoped),
	);

	it.effect("an unknown top-level argument is rejected naming every unknown key, not only the first", () =>
		Effect.gen(function* () {
			const harness = yield* open();
			const result = yield* harness.callTool("get_concept", { id: "metrics/revenue", bogus: 1, extra: 2 });
			assert.strictEqual(result.isError, true);
			const text = result.content[0]?.text ?? "";
			assert.include(text, "bogus");
			assert.include(text, "extra");
		}).pipe(Effect.scoped),
	);

	it.effect("describes the limit and now parameters in the input schema, not the tool description", () =>
		Effect.gen(function* () {
			const tools = yield* (yield* open()).listTools;
			const propertyOf = (tool: string, name: string): { description?: string } | undefined => {
				const schema = tools.find((t) => t.name === tool)?.inputSchema as Record<string, unknown> | undefined;
				assert.isDefined(schema, tool);
				const properties = (schema?.properties ?? {}) as Record<string, { description?: string }>;
				return properties[name];
			};
			assert.include(propertyOf("list_concepts", "limit")?.description, "default 200");
			for (const tool of ["list_concepts", "stale_report", "validate_bundle"]) {
				assert.include(propertyOf(tool, "now")?.description, "date", tool);
			}
			const target = propertyOf("validate_bundle", "target") as { description?: string; enum?: unknown } | undefined;
			assert.deepStrictEqual(target?.enum, ["0.3"], JSON.stringify(target));
			assert.ok((target?.description?.length ?? 0) > 0);
			// Control: a parameter without an annotation serves no description.
			assert.isUndefined(propertyOf("list_concepts", "offset")?.description);
		}).pipe(Effect.scoped),
	);

	it.effect("every tool but the three that write is annotated readOnly, idempotent, and closed-world", () =>
		Effect.gen(function* () {
			const tools = yield* (yield* open()).listTools;
			for (const tool of tools.filter((t) => !t.name.startsWith("apply_"))) {
				const annotations = (tool.annotations ?? {}) as Record<string, unknown>;
				assert.strictEqual(annotations.readOnlyHint, true, `${tool.name} readOnlyHint`);
				assert.strictEqual(annotations.idempotentHint, true, `${tool.name} idempotentHint`);
				assert.strictEqual(annotations.openWorldHint, false, `${tool.name} openWorldHint`);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("the three tools that write are non-read-only, non-destructive, idempotent and closed-world", () =>
		Effect.gen(function* () {
			const tools = yield* (yield* open()).listTools;
			for (const name of ["apply_migration_fixes", "apply_lint_fixes", "apply_generated_stamps"]) {
				const annotations = (tools.find((t) => t.name === name)?.annotations ?? {}) as Record<string, unknown>;
				assert.strictEqual(annotations.readOnlyHint, false, name);
				assert.strictEqual(annotations.destructiveHint, false, name);
				assert.strictEqual(annotations.idempotentHint, true, name);
				assert.strictEqual(annotations.openWorldHint, false, name);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("every tool has a title annotation and a description under 400 characters", () =>
		Effect.gen(function* () {
			const tools = yield* (yield* open()).listTools;
			for (const tool of tools) {
				const annotations = (tool.annotations ?? {}) as Record<string, unknown>;
				const title = tool.title ?? annotations.title;
				assert.ok(typeof title === "string" && title.length > 0, `${tool.name} has no title`);
				assert.ok((tool.description?.length ?? 0) > 0, `${tool.name} has no description`);
				assert.ok((tool.description?.length ?? 0) < 400, `${tool.name} description is ${tool.description?.length}`);
			}
		}).pipe(Effect.scoped),
	);

	it.effect(
		"stale_report's description says what an unreadable stale_after means and what a drifted entry carries (#582)",
		() =>
			Effect.gen(function* () {
				const tools = yield* (yield* open()).listTools;
				const description = tools.find((tool) => tool.name === "stale_report")?.description ?? "";
				assert.include(description, "never fresh");
				assert.include(description, "last editor");
			}).pipe(Effect.scoped),
	);

	it.effect("every tool serves an output schema", () =>
		Effect.gen(function* () {
			const tools = yield* (yield* open()).listTools;
			for (const tool of tools) {
				assert.ok(tool.outputSchema !== undefined, `${tool.name} has no outputSchema`);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("serves both okf resources with mimeType text/markdown", () =>
		Effect.gen(function* () {
			const harness = yield* open();
			const resources = yield* harness.listResources;
			const index = resources.find((resource) => resource.uri === "okf://index");
			assert.strictEqual(index?.mimeType, "text/markdown");
			const concept = resources.find((resource) => resource.uri?.startsWith("okf://concept/"));
			assert.strictEqual(concept?.mimeType, "text/markdown");
		}).pipe(Effect.scoped),
	);
});
