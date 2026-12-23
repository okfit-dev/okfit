import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CheckStatusName } from "@okfit/engine";
import { Effect, FileSystem, Schema } from "effect";
import type { DescribeVocabularyFound } from "../src/index.js";
import { DescribeVocabularySuccess } from "../src/schema/tools.js";
import { copyFixtureProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

const call = (fixture: "project" | "broken-config" | "missing-bundle", args: Record<string, unknown> = {}) =>
	Effect.gen(function* () {
		const root = yield* copyFixtureProject(fixture);
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		const result = yield* harness.callTool("describe_vocabulary", args);
		return { root, result };
	});

describe("describe_vocabulary", () => {
	it.effect("still answers the vocabulary when the own bundle is declared but its directory is absent", () =>
		Effect.gen(function* () {
			for (const args of [{}, { bundle: "no-such-bundle" }]) {
				const { result } = yield* call("missing-bundle", args);
				assert.notOk(result.isError, JSON.stringify(args));
				const data = result.structuredContent as DescribeVocabularyFound;
				assert.strictEqual(data.bundle, "no-such-bundle");
				assert.isArray(data.types);
				assert.isArray(data.tags);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("returns the fixture project root, bundle root, config path, profile, agent, types and tags", () =>
		Effect.gen(function* () {
			const { root, result } = yield* call("project");
			assert.notOk(result.isError);
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.strictEqual(data.project_root, root);
			assert.ok(data.bundle_root.endsWith("/bundle"));
			assert.ok(data.config_path?.endsWith(".config/okfit.toml"));
			assert.strictEqual(data.agent, "okfit/claude-code");
			assert.deepStrictEqual(
				data.types.map((type) => type.name),
				["Attested Computation", "BigQuery Table", "Dashboard", "Metric", "Policy", "Skill"],
			);
			assert.strictEqual(data.tags.length, 13);
		}).pipe(Effect.scoped),
	);

	it.effect('profile is null and profile_requested is "none" when the config sets bundle.profile = "none"', () =>
		Effect.gen(function* () {
			const { result } = yield* call("project");
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.strictEqual(data.profile, null);
			assert.strictEqual(data.profile_requested, "none");
		}).pipe(Effect.scoped),
	);

	it.effect("lists the secrets check as unavailable, with the reason, where no scanner can be made", () =>
		Effect.gen(function* () {
			const { result } = yield* call("project");
			const { checks } = result.structuredContent as DescribeVocabularyFound;
			const secrets = checks.find((check) => check.id === "secrets");
			assert.deepStrictEqual(
				[secrets?.status, secrets?.reason, secrets?.severity],
				["unavailable", "the Betterleaks SDK is not installed", "error"],
			);
		}).pipe(Effect.scoped),
	);

	it.effect("lists every check with its status and every config file read as committed", () =>
		Effect.gen(function* () {
			const { root, result } = yield* call("project");
			assert.notOk(result.isError);
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.isAbove(data.checks.length, 20);
			// Each check once, with its own declaration.
			assert.strictEqual(new Set(data.checks.map((check) => check.id)).size, data.checks.length);
			const links = data.checks.find((check) => check.id === "broken-links");
			assert.deepStrictEqual(links?.codes, ["broken-links"]);
			assert.strictEqual(links?.status, "implemented");
			assert.isTrue(data.checks.every((check) => check.last_run === undefined));
			// The fixture's own config file is the one source the call read.
			assert.deepStrictEqual(data.config_states, [
				{ path: `${root}/.config/okfit.toml`, tier: "project", state: "committed", reason: null },
			]);
		}).pipe(Effect.scoped),
	);

	it.effect("its result schema carries every check status, and an unavailable one only with its reason", () =>
		Effect.gen(function* () {
			const { result } = yield* call("project");
			const data = result.structuredContent as DescribeVocabularyFound;
			const decode = Schema.decodeUnknownEffect(DescribeVocabularySuccess);
			for (const status of CheckStatusName.literals) {
				const check = { ...data.checks[0], status, ...(status === "unavailable" ? { reason: "no scanner" } : {}) };
				const decoded = (yield* decode({ ...data, checks: [check] })) as DescribeVocabularyFound;
				assert.deepStrictEqual(decoded.checks, [check], status);
			}
			const bare = { ...data.checks[0], status: "unavailable" };
			assert.strictEqual((yield* Effect.flip(decode({ ...data, checks: [bare] })))._tag, "SchemaError");
		}).pipe(Effect.scoped),
	);

	it.effect("types and tags are sorted by name", () =>
		Effect.gen(function* () {
			const { result } = yield* call("project");
			const data = result.structuredContent as DescribeVocabularyFound;
			const typeNames = data.types.map((type) => type.name);
			const tagNames = data.tags.map((tag) => tag.name);
			assert.deepStrictEqual(typeNames, typeNames.toSorted());
			assert.deepStrictEqual(tagNames, tagNames.toSorted());
		}).pipe(Effect.scoped),
	);

	// A typed tool failure (`failureMode: "error"`, the default and the only
	// mode this contract uses) never reaches the wire with `structuredContent`:
	// `McpServer`'s own `registerToolkit` catches the raw failure and always
	// returns `{ isError: true, content: [{ type: "text", text: error.message }] }`
	// — the `_tag`/`remediation` shape lives only in the failed `Effect`'s
	// typed error, not in what `tools/call` serializes
	// (`ai/McpServer.ts:1782-1786,1854-1858`, verified by running this
	// exact case and reading its raw response). This is a fact the brief itself
	// asked this task to discover and record (Step 17). The controller's fix
	// round (progress.md, "Ruling (B1, binds every C task)") resolved it by
	// composing the remediation hint into every `McpToolError` member's own
	// `message` at construction, through `@effected/mcp-kit`'s
	// `ToolFailure.message(raw, remediation)` (`errors.ts`'s doc comment), so
	// the hint still reaches the wire even though `structuredContent` doesn't
	// carry it — asserted here directly against the response text.
	it.effect("fails ConfigError for a malformed config file, with the remediation hint in the wire message", () =>
		Effect.gen(function* () {
			const { result } = yield* call("broken-config");
			assert.ok(result.isError);
			assert.strictEqual(result.content.length, 1);
			assert.strictEqual(result.content[0]?.type, "text");
			const text = result.content[0]?.text ?? "";
			assert.ok(text.length > 0);
			assert.ok(
				text.includes(
					"Check the project's .okfit.toml, okfit.toml, or .config/okfit.toml for a syntax or schema error; remove it to fall back to defaults.",
				),
			);
			assert.ok(text.includes("Try describe_vocabulary."));
		}).pipe(Effect.scoped),
	);
});

describe("describe_vocabulary docs_presets", () => {
	it.effect("returns the four docs presets with snake_case keys under the software-project profile", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("project");
			const fs = yield* FileSystem.FileSystem;
			const configPath = `${root}/.config/okfit.toml`;
			const text = yield* fs.readFileString(configPath);
			yield* fs.writeFileString(configPath, text.replace('profile = "none"', 'profile = "software-project"'));
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const result = yield* harness.callTool("describe_vocabulary", {});
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.strictEqual(data.profile, "software-project");
			assert.deepStrictEqual(data.docs_presets.map((p) => p.name).sort(), [
				"monorepo-router",
				"monorepo-shared-docs",
				"npm-package",
				"site",
			]);
			assert.deepStrictEqual(
				data.docs_presets.filter((p) => p.additive).map((p) => p.name),
				["site"],
			);
			for (const preset of data.docs_presets) {
				assert.isAbove(preset.surfaces.length, 0);
				for (const s of preset.surfaces) {
					assert.strictEqual(s.frontmatter.type, "Surface");
					assert.strictEqual(s.frontmatter.status, "draft");
				}
			}
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);

	it.effect("returns no docs_presets when the profile is none", () =>
		Effect.gen(function* () {
			const { result } = yield* call("project");
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.strictEqual(data.profile, null);
			assert.deepStrictEqual(data.docs_presets, []);
		}).pipe(Effect.scoped),
	);

	it.effect("lists a profile whose manifest is refused as a rejected config source of tier profile", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = yield* copyFixtureProject("project");
			yield* fs.makeDirectory(`${root}/prof`);
			yield* fs.writeFileString(`${root}/prof/okfit-profile.toml`, "[profile\nname = broken\n");
			const config = `${root}/.config/okfit.toml`;
			const text = yield* fs.readFileString(config);
			yield* fs.writeFileString(config, text.replace('profile = "none"', '[bundle.profile]\npath = "prof"'));
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const result = yield* harness.callTool("describe_vocabulary", {});
			assert.notOk(result.isError);
			const data = result.structuredContent as DescribeVocabularyFound;
			const rejected = data.config_states.filter((state) => state.tier === "profile");
			assert.strictEqual(rejected.length, 1);
			assert.strictEqual(rejected[0]?.state, "rejected");
			assert.include(rejected[0]?.reason ?? "", "not valid TOML");
			assert.isTrue(rejected[0]?.path.endsWith("/prof/okfit-profile.toml"));
			// control: the config files the call read are still committed
			assert.isTrue(
				data.config_states.filter((state) => state.tier !== "profile").every((s) => s.state === "committed"),
			);
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);
});
