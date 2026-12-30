import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { copyMountedSetProject, markPrivate } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

interface Row {
	readonly name: string;
	readonly path: string;
	readonly access: string;
	readonly state: string;
	readonly declared_in: string;
	readonly purpose: string | null;
	readonly description: string | null;
	readonly concepts: number | null;
	readonly error?: string;
	readonly okf_version: string | null;
	readonly profile: string | null;
	readonly read_only_by?: ReadonlyArray<string>;
	readonly private?: boolean;
}
interface Listed {
	readonly project_root: string;
	readonly own: string | null;
	readonly bundles: ReadonlyArray<Row>;
}

const open = (root: string) =>
	Effect.gen(function* () {
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		return harness;
	});

const list = (root: string) =>
	Effect.gen(function* () {
		const harness = yield* open(root);
		const result = yield* harness.callTool("list_bundles", {});
		assert.notOk(result.isError);
		return result.structuredContent as Listed;
	});

describe("list_bundles", () => {
	it.effect("lists the five bundles in declaration order, with the engine's own state and access", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const got = yield* list(root);
			assert.strictEqual(got.own, "okf");
			const names = got.bundles.map((b) => b.name);
			assert.strictEqual(names.length, 5);
			assert.strictEqual(names[0], "okf");
			const row = (name: string) => got.bundles.find((b) => b.name === name) as Row;
			assert.strictEqual(row("infra").access, "read");
			assert.deepStrictEqual(row("infra").read_only_by, ["knowledge"]);
			assert.strictEqual(row("api").access, "read-write");
			for (const name of ["ghost", "broken"]) {
				const r = row(name);
				assert.isNull(r.concepts);
				assert.isNull(r.description);
				assert.isNull(r.okf_version);
			}
			assert.strictEqual(row("ghost").state, "not-mounted");
			assert.strictEqual(row("broken").state, "invalid");
			assert.isAbove(row("okf").concepts as number, 0);
		}).pipe(Effect.scoped),
	);

	it.effect("shares name, path, access, state, declared_in, okf_version and profile with validate_bundle all", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const harness = yield* open(root);
			const listed = (yield* harness.callTool("list_bundles", {})).structuredContent as Listed;
			const validated = (yield* harness.callTool("validate_bundle", { all: true })).structuredContent as {
				readonly bundles: ReadonlyArray<Row & { readonly concepts: number }>;
			};
			assert.strictEqual(validated.bundles.length, listed.bundles.length);
			for (const [i, v] of validated.bundles.entries()) {
				const l = listed.bundles[i] as Row;
				assert.deepStrictEqual(
					[l.name, l.path, l.access, l.state, l.declared_in, l.okf_version, l.profile],
					[v.name, v.path, v.access, v.state, v.declared_in, v.okf_version, v.profile],
				);
				// The one difference: the CLI's JsonBundle counts 0 concepts for a bundle that is not present, list_bundles says null.
				if (l.state === "present") assert.strictEqual(l.concepts, v.concepts);
				else assert.isNull(l.concepts);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("cuts a long description to one line of 500 characters with no control character", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const fs = yield* FileSystem.FileSystem;
			const body = `a\nb\u0000c\u001b[31m${"x".repeat(5000)}`;
			yield* fs.writeFileString(
				`${root}/mounts/knowledge/infra/index.md`,
				`---\ndescription: ${JSON.stringify(body)}\n---\n\n# Infra\n`,
			);
			const got = yield* list(root);
			const infra = got.bundles.find((b) => b.name === "infra") as Row;
			const description = infra.description as string;
			assert.strictEqual(description.length, 500);
			assert.isTrue(description.endsWith("…"));
			// biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for exactly these
			assert.notMatch(description, /[\u0000-\u001f\u007f]/);
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("strips zero-width, bidi-override and TAG characters from a description", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const fs = yield* FileSystem.FileSystem;
			const body = "a\u200Bb\u202Ec\u{E0041}d";
			yield* fs.writeFileString(
				`${root}/mounts/knowledge/infra/index.md`,
				`---\ndescription: ${JSON.stringify(body)}\n---\n\n# Infra\n`,
			);
			const infra = (yield* list(root)).bundles.find((b) => b.name === "infra") as Row;
			assert.strictEqual(infra.description, "abcd");
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("a present bundle that fails to load is a row with concepts null, and the other rows still come back", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const fs = yield* FileSystem.FileSystem;
			// Past Bundle.load's depth limit (256 levels): a content-based load failure that needs no permissions.
			yield* fs.makeDirectory(`${root}/mounts/notes/api/${"d/".repeat(260)}`, { recursive: true });
			const got = yield* list(root);
			const api = got.bundles.find((b) => b.name === "api") as Row;
			assert.strictEqual(api.state, "present");
			assert.isNull(api.concepts);
			assert.isNull(api.okf_version);
			// the reason, as one plain line of at most 500 characters, on that row alone
			assert.match(api.error ?? "", /descends past 256 levels/);
			assert.isAtMost((api.error ?? "").length, 500);
			assert.deepStrictEqual(
				got.bundles.filter((b) => "error" in b).map((b) => b.name),
				["api"],
			);
			assert.strictEqual(got.bundles.length, 5);
			assert.isAbove((got.bundles.find((b) => b.name === "infra") as Row).concepts as number, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("the reason a bundle fails to load names no hidden character of its files", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const fs = yield* FileSystem.FileSystem;
			// The error names the directory it stopped at, so a directory name of another repository is in it.
			yield* fs.makeDirectory(`${root}/mounts/notes/api/a\u202Eb\u200Bc\n${"/d".repeat(260)}`, { recursive: true });
			const api = (yield* list(root)).bundles.find((b) => b.name === "api") as Row;
			assert.include(api.error ?? "", "abc");
			assert.notMatch(api.error ?? "", /[\n\u202E\u200B]/u);
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("purpose is sanitized and capped like description", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const fs = yield* FileSystem.FileSystem;
			const config = `${root}/.config/okfit.toml`;
			const text = yield* fs.readFileString(config);
			const purpose = `a\u200Bb\n${"p".repeat(5000)}`;
			const edited = text.replace(
				'repo = "acme/knowledge"',
				`repo = "acme/knowledge"\npurpose = ${JSON.stringify(purpose)}`,
			);
			assert.notStrictEqual(edited, text);
			yield* fs.writeFileString(config, edited);
			const infra = (yield* list(root)).bundles.find((b) => b.name === "infra") as Row;
			const got = infra.purpose as string;
			assert.strictEqual(got.length, 500);
			assert.isTrue(got.startsWith("ab ppp"));
			assert.isTrue(got.endsWith("…"));
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("a cut never leaves half a surrogate pair or whitespace before the ellipsis", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const fs = yield* FileSystem.FileSystem;
			const describe = (body: string) =>
				fs.writeFileString(
					`${root}/mounts/knowledge/infra/index.md`,
					`---\ndescription: ${JSON.stringify(body)}\n---\n\n# Infra\n`,
				);
			yield* describe(`${"x".repeat(498)}\u{1F600}${"y".repeat(100)}`);
			const pair = ((yield* list(root)).bundles.find((b) => b.name === "infra") as Row).description as string;
			assert.strictEqual(pair, `${"x".repeat(498)}…`);
			assert.notMatch(pair, /[\ud800-\udbff](?![\udc00-\udfff])/);
			yield* describe(`${"x".repeat(498)} ${"z".repeat(100)}`);
			const space = ((yield* list(root)).bundles.find((b) => b.name === "infra") as Row).description as string;
			assert.strictEqual(space, `${"x".repeat(498)}…`);
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("okf://bundles reads back the tool's payload", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const harness = yield* open(root);
			const tool = (yield* harness.callTool("list_bundles", {})).structuredContent;
			const resource = yield* harness.readResource("okf://bundles");
			assert.strictEqual(resource.contents[0]?.mimeType, "application/json");
			assert.deepStrictEqual(JSON.parse(resource.contents[0]?.text ?? ""), tool);
		}).pipe(Effect.scoped),
	);

	it.effect("says which bundles are private, and nothing where none is", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			assert.isFalse((yield* list(root)).bundles.some((b) => "private" in b));
			yield* markPrivate(root);
			assert.deepStrictEqual(
				(yield* list(root)).bundles.flatMap((b) => (b.private === true ? [b.name] : [])),
				["infra", "ghost"],
			);
		}).pipe(Effect.scoped),
	);

	it.effect("a project with no bundle of its own has own: null", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject({ own: false });
			const got = yield* list(root);
			assert.isNull(got.own);
			assert.isAbove(got.bundles.length, 0);
		}).pipe(Effect.scoped),
	);

	it.effect("is served first of the twelve tools", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const tools = yield* (yield* open(root)).listTools;
			assert.strictEqual(tools.length, 12);
			assert.strictEqual(tools[0]?.name, "list_bundles");
		}).pipe(Effect.scoped),
	);
});
