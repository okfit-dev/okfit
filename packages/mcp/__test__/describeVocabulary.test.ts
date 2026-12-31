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
			const { result } = yield* call("project", { include: ["checks"] });
			const { checks } = result.structuredContent as DescribeVocabularyFound;
			const secrets = checks?.find((check) => check.id === "secrets");
			assert.deepStrictEqual(
				[secrets?.status, secrets?.reason, secrets?.severity],
				["unavailable", "the Betterleaks SDK is not installed", "error"],
			);
		}).pipe(Effect.scoped),
	);

	it.effect("lists every check with its status and every config file read as committed", () =>
		Effect.gen(function* () {
			const { root, result } = yield* call("project", { include: ["checks"] });
			assert.notOk(result.isError);
			const data = result.structuredContent as DescribeVocabularyFound;
			const checks = data.checks ?? [];
			assert.isAbove(checks.length, 20);
			// Each check once, with its own declaration.
			assert.strictEqual(new Set(checks.map((check) => check.id)).size, checks.length);
			const links = checks.find((check) => check.id === "broken-links");
			assert.deepStrictEqual(links?.codes, ["broken-links"]);
			assert.strictEqual(links?.status, "implemented");
			assert.isTrue(checks.every((check) => check.last_run === undefined));
			// The fixture's own config file is the one source the call read.
			assert.deepStrictEqual(data.config_states, [
				{ path: `${root}/.config/okfit.toml`, tier: "project", state: "committed", reason: null },
			]);
		}).pipe(Effect.scoped),
	);

	it.effect("its result schema carries every check status, and an unavailable one only with its reason", () =>
		Effect.gen(function* () {
			const { result } = yield* call("project", { include: ["checks"] });
			const data = result.structuredContent as DescribeVocabularyFound;
			const first = data.checks?.[0];
			assert.isDefined(first);
			const decode = Schema.decodeUnknownEffect(DescribeVocabularySuccess);
			for (const status of CheckStatusName.literals) {
				const check = { ...first, status, ...(status === "unavailable" ? { reason: "no scanner" } : {}) };
				const decoded = (yield* decode({ ...data, checks: [check] })) as DescribeVocabularyFound;
				assert.deepStrictEqual(decoded.checks, [check], status);
			}
			const bare = { ...first, status: "unavailable" };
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
			const result = yield* harness.callTool("describe_vocabulary", { include: ["docs_presets"] });
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.strictEqual(data.profile, "software-project");
			const presets = data.docs_presets ?? [];
			assert.deepStrictEqual(presets.map((p) => p.name).sort(), [
				"monorepo-router",
				"monorepo-shared-docs",
				"npm-package",
				"site",
			]);
			assert.deepStrictEqual(
				presets.filter((p) => p.additive).map((p) => p.name),
				["site"],
			);
			for (const preset of presets) {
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
			const { result } = yield* call("project", { include: ["docs_presets"] });
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.strictEqual(data.profile, null);
			assert.deepStrictEqual(data.docs_presets, []);
		}).pipe(Effect.scoped),
	);

	it.effect("lists a plugin whose module is refused as a rejected config source of tier plugin", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = yield* copyFixtureProject("project");
			yield* fs.makeDirectory(`${root}/plug`);
			yield* fs.writeFileString(`${root}/plug/wp.js`, "export default 42;\n");
			const config = `${root}/.config/okfit.toml`;
			const text = yield* fs.readFileString(config);
			yield* fs.writeFileString(config, `${text}\n[plugins.wp]\npath = "plug/wp.js"\n`);
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const result = yield* harness.callTool("describe_vocabulary", {});
			assert.notOk(result.isError);
			const data = result.structuredContent as DescribeVocabularyFound;
			const rejected = data.config_states.filter((state) => state.tier === "plugin");
			assert.strictEqual(rejected.length, 1);
			assert.strictEqual(rejected[0]?.state, "rejected");
			assert.include(rejected[0]?.reason ?? "", "wp");
			assert.isTrue(rejected[0]?.path.endsWith("/plug/wp.js"));
			// control: the config files the call read are still committed
			assert.isTrue(
				data.config_states.filter((state) => state.tier !== "plugin").every((s) => s.state === "committed"),
			);
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);
});

/** A project on the software-project profile, whose vocabulary is the largest okfit ships. */
const software = Effect.gen(function* () {
	const root = yield* copyFixtureProject("project");
	const fs = yield* FileSystem.FileSystem;
	const config = `${root}/.config/okfit.toml`;
	const text = yield* fs.readFileString(config);
	yield* fs.writeFileString(config, text.replace('profile = "none"', 'profile = "software-project"'));
	const harness = yield* makeHarness(root);
	yield* harness.initialize;
	return (args: Record<string, unknown>) => harness.callTool("describe_vocabulary", args);
});

describe("describe_vocabulary's size", () => {
	// Claude Code refuses a tool result over 25,000 tokens, and the whole vocabulary was one.
	it.effect("answers software-project in brief, naming every type and how to get the rest", () =>
		Effect.gen(function* () {
			const result = yield* (yield* software)({});
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.isBelow(result.content[0]?.text?.length ?? Number.POSITIVE_INFINITY, 16_000);
			for (const part of ["type_details", "checks", "codes", "docs_presets", "markdown_rules"])
				assert.notProperty(data, part);
			const decision = data.types.find((type) => type.name === "Decision");
			assert.deepStrictEqual(Object.keys(decision ?? {}), [
				"name",
				"description",
				"required",
				"require_verified",
				"origin",
			]);
			assert.isTrue(decision?.require_verified);
			assert.include(data.more, "types:");
			assert.include(data.more, "include:");
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);

	it.effect("describes in full the types the call names, once each, and no other", () =>
		Effect.gen(function* () {
			const result = yield* (yield* software)({ types: ["Module", "Decision", "Module"] });
			const data = result.structuredContent as DescribeVocabularyFound;
			assert.deepStrictEqual(
				data.type_details?.map((type) => type.name),
				["Decision", "Module"],
			);
			const decision = data.type_details?.[0];
			assert.isString(decision?.guidance);
			assert.isNotEmpty(decision?.scaffold?.options);
			assert.isNotEmpty(decision?.shape?.sections);
			assert.isAbove(data.types.length, 10);
			assert.isBelow(result.content[0]?.text?.length ?? Number.POSITIVE_INFINITY, 24_000);
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);

	it.effect("adds only the part include names", () =>
		Effect.gen(function* () {
			const ask = yield* software;
			const parts = ["checks", "codes", "docs_presets", "markdown_rules"];
			for (const part of parts) {
				const data = (yield* ask({ include: [part] })).structuredContent as Record<string, unknown>;
				assert.isArray(data[part], part);
				assert.deepStrictEqual(
					parts.filter((other) => other in data),
					[part],
				);
			}
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);

	it.effect("refuses a type the config does not declare, naming the ones it does", () =>
		Effect.gen(function* () {
			const ask = yield* software;
			for (const name of ["Decison", "constructor"]) {
				const result = yield* ask({ types: ["Module", name] });
				assert.isTrue(result.isError, name);
				assert.include(result.content[0]?.text ?? "", `"${name}" is not a type declared by`);
				assert.include(result.content[0]?.text ?? "", "Decision");
			}
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);
});
