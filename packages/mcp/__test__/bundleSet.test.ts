import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
	copyCheckoutBundleProject,
	copyFixtureProject,
	copyProjectWithSet,
	copySetOnlyProject,
	listTree,
} from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

/** Replaces every occurrence of a temp project root, so two copies of one fixture compare equal. */
const scrub = (value: unknown, root: string): unknown => JSON.parse(JSON.stringify(value).split(root).join("<root>"));

/** Two harnesses and a dozen tool calls each: past vitest's 5 s default when the suite runs in parallel. */
const TWO_SERVERS_TIMEOUT = 30_000;

const BUNDLE_INPUT_TOOLS = [
	"describe_vocabulary",
	"list_concepts",
	"get_concept",
	"concept_neighbors",
	"stale_report",
	"validate_bundle",
	"apply_migration_fixes",
];

const TOOL_CALLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
	["describe_vocabulary", {}],
	["list_concepts", {}],
	["get_concept", { id: "metrics/churn" }],
	["concept_neighbors", { id: "metrics/churn" }],
	["stale_report", {}],
	["validate_bundle", {}],
	["apply_migration_fixes", { target: "0.3", dry_run: true }],
];

describe("a project whose config also describes a bundle set", () => {
	it.effect(
		"serves the [bundle] bundle exactly as the same project without the set tables",
		() =>
			Effect.gen(function* () {
				const plainRoot = yield* copyFixtureProject("project");
				const setRoot = yield* copyProjectWithSet;
				const plain = yield* makeHarness(plainRoot);
				const withSet = yield* makeHarness(setRoot);
				yield* plain.initialize;
				yield* withSet.initialize;
				for (const [name, args] of TOOL_CALLS) {
					const expected = yield* plain.callTool(name, args);
					const actual = yield* withSet.callTool(name, args);
					assert.notOk(actual.isError, `${name} must not fail`);
					const scrubbedActual = scrub(actual.structuredContent, setRoot) as Record<string, unknown>;
					const scrubbedExpected = scrub(expected.structuredContent, plainRoot) as Record<string, unknown>;
					if (name === "validate_bundle") {
						// The report lists the config files it loaded, as the CLI's does: the set project's local file is one more.
						const project = { path: "<root>/.config/okfit.toml", tier: "project" };
						assert.deepStrictEqual(scrubbedExpected.config_sources, [project], "plain project's config_sources");
						assert.deepStrictEqual(
							scrubbedActual.config_sources,
							[project, { path: "<root>/.config/okfit.local.toml", tier: "local" }],
							"set project's config_sources",
						);
						delete scrubbedActual.config_sources;
						delete scrubbedExpected.config_sources;
					}
					if (name === "describe_vocabulary") {
						// The states list the config files it read, as the report does: the set project's local file is one more.
						const project = { path: "<root>/.config/okfit.toml", tier: "project", state: "committed", reason: null };
						assert.deepStrictEqual(scrubbedExpected.config_states, [project], "plain project's config_states");
						assert.deepStrictEqual(
							scrubbedActual.config_states,
							[project, { path: "<root>/.config/okfit.local.toml", tier: "local", state: "committed", reason: null }],
							"set project's config_states",
						);
						delete scrubbedActual.config_states;
						delete scrubbedExpected.config_states;
					}
					assert.deepStrictEqual(scrubbedActual, scrubbedExpected, name);
				}
				const plainResources = (yield* plain.listResources).map((r) => r.uri);
				const setResources = (yield* withSet.listResources).map((r) => r.uri);
				assert.isAbove(setResources.length, 1);
				assert.deepStrictEqual(setResources, plainResources);
			}).pipe(Effect.scoped),
		TWO_SERVERS_TIMEOUT,
	);
});

describe("a project whose config describes a bundle set with no bundle of its own", () => {
	it.effect("the tools with a bundle input answer NoBundles as data, the others refuse with the same words", () =>
		Effect.gen(function* () {
			const root = yield* copySetOnlyProject;
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			for (const [name, args] of TOOL_CALLS) {
				const result = yield* harness.callTool(name, args);
				if (BUNDLE_INPUT_TOOLS.includes(name)) {
					assert.notOk(result.isError, `${name} must answer as data`);
					const out = result.structuredContent as { readonly ok?: boolean; readonly error?: { readonly _tag: string } };
					assert.strictEqual(out.ok, false, name);
					assert.strictEqual(out.error?._tag, "NoBundles", name);
				} else {
					assert.isTrue(result.isError, `${name} must refuse`);
					assert.include(result.content[0]?.text ?? "", "no bundle is present", name);
				}
			}
		}).pipe(Effect.scoped),
	);

	it.effect(
		"boots, lists okf://index and okf://bundles, and reads okf://index as the sentence naming where the bundles are",
		() =>
			Effect.gen(function* () {
				const root = yield* copySetOnlyProject;
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				assert.deepStrictEqual(
					(yield* harness.listResources).map((r) => r.uri),
					["okf://index", "okf://bundles"],
				);
				const read = yield* harness.readResource("okf://index");
				assert.strictEqual(
					read.contents[0]?.text,
					"This project has no bundle of its own. Read okf://bundles or call list_bundles, then pass a bundle name to the tools.",
				);
			}).pipe(Effect.scoped),
	);
});

describe("the [bundle] bundle is held to the checkout boundary like the CLI's set", () => {
	it.effect("a [bundle] path through a checkout's link out is refused by every tool and nothing outside is read", () =>
		Effect.gen(function* () {
			const { root, outside } = yield* copyCheckoutBundleProject("leaves");
			const before = yield* listTree(outside);
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			for (const [name, args] of [...TOOL_CALLS, ["apply_migration_fixes", { target: "0.3" }] as const]) {
				const result = yield* harness.callTool(name, args);
				assert.isTrue(result.isError, `${name} must refuse`);
				const text = result.content[0]?.text ?? "";
				assert.include(text, "leaves the checkout", name);
				assert.include(text, 'checkout "shared"', name);
				assert.notInclude(text, "churn", name);
			}
			const read = yield* harness.sendRequest("resources/read", { uri: "okf://index" });
			assert.include(JSON.stringify(read), "leaves the checkout");
			assert.deepStrictEqual(yield* listTree(outside), before);
		}).pipe(Effect.scoped),
	);

	it.effect("a [bundle] in a read checkout is served, and the write tool refuses it unless it is a dry run", () =>
		Effect.gen(function* () {
			const { root } = yield* copyCheckoutBundleProject("read");
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const listed = yield* harness.callTool("list_concepts", {});
			assert.notOk(listed.isError, listed.content[0]?.text);
			const dry = yield* harness.callTool("apply_migration_fixes", { target: "0.3", dry_run: true });
			assert.notOk(dry.isError, dry.content[0]?.text);
			const write = yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
			assert.isTrue(write.isError);
			assert.include(write.content[0]?.text ?? "", "read-only");
			assert.include(write.content[0]?.text ?? "", "no file was written");
		}).pipe(Effect.scoped),
	);
});
