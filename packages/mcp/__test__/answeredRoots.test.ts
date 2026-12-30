import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyFixtureProject, copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

const NOW = "2030-01-01T00:00:00Z";

/** The roots an answer names, wherever its kind of answer has them. */
interface Roots {
	readonly project_root?: unknown;
	readonly bundle_root?: unknown;
}

const rootsOf = ({ project_root, bundle_root }: Roots) => ({ project_root, bundle_root });

interface Read {
	readonly contents: ReadonlyArray<{ readonly text: string; readonly _meta?: Roots }>;
}

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
		cwd,
		stdio: "pipe",
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
	});

const opened = (root: string) =>
	Effect.gen(function* () {
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		const answer = (tool: string, args: Record<string, unknown>) =>
			Effect.map(harness.callTool(tool, args), (result) => {
				assert.notOk(result.isError, tool);
				return result.structuredContent as Roots & { readonly ok?: boolean; readonly error?: Roots };
			});
		const read = (uri: string) =>
			Effect.map(harness.sendRequest("resources/read", { uri }), (message) => message.result as Read);
		const failed = (uri: string) =>
			Effect.map(
				harness.sendRequest("resources/read", { uri }),
				({ error }) => (error as { readonly message: string } | undefined)?.message ?? "no error",
			);
		return { answer, read, failed };
	});

/** A server started in `main`, and the worktree `linked` of the same repository, where the agent wrote `metrics/draft`. */
const twoWorktrees = Effect.gen(function* () {
	const main = yield* copyFixtureProject("project");
	git(main, "init", "-q");
	git(main, "add", "-A");
	git(main, "commit", "-qm", "start");
	const linked = join(main, ".worktrees", "lane");
	git(main, "worktree", "add", "-q", linked);
	writeFileSync(join(linked, "bundle", "metrics", "draft.md"), "---\ntype: Metric\ntitle: Draft\n---\n\n# Draft\n");
	return { linked, main, own: { project_root: main, bundle_root: join(main, "bundle") }, ...(yield* opened(main)) };
});

describe("the root an answer was read from (#686)", () => {
	for (const [tool, args] of [
		["describe_vocabulary", {}],
		["find_style_rules", { name: "simply" }],
		["list_concepts", {}],
		["get_concept", { id: "metrics/revenue" }],
		["concept_neighbors", { id: "metrics/revenue" }],
		["stale_report", { now: NOW }],
		["apply_migration_fixes", { target: "0.3", dry_run: true }],
		["apply_lint_fixes", { dry_run: true }],
		["apply_generated_stamps", { ids: ["metrics/revenue"], dry_run: true }],
		["lint_text", { text: "# T\n", path: "bundle/metrics/draft.md" }],
	] as const) {
		it.effect(`${tool} names the server's worktree, not the one the agent works in`, () =>
			Effect.gen(function* () {
				const { answer, own } = yield* twoWorktrees;
				assert.deepStrictEqual(rootsOf(yield* answer(tool, args)), own);
			}).pipe(Effect.scoped),
		);
	}

	it.effect("the reports and list_bundles name it as the CLI does", () =>
		Effect.gen(function* () {
			const { answer, main, own } = yield* twoWorktrees;
			assert.strictEqual((yield* answer("list_bundles", {})).project_root, main);
			for (const tool of ["validate_bundle", "stale_report"]) {
				const report = (yield* answer(tool, { all: true, now: NOW })) as { readonly root?: unknown };
				assert.strictEqual(report.root, own.bundle_root, tool);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("the resources name it beside their text", () =>
		Effect.gen(function* () {
			const { main, own, read } = yield* twoWorktrees;
			for (const uri of ["okf://index", "okf://concept/metrics/revenue"]) {
				const { contents } = yield* read(uri);
				assert.deepStrictEqual(rootsOf(contents[0]?._meta ?? {}), own, uri);
			}
			assert.strictEqual(JSON.parse((yield* read("okf://bundles")).contents[0]?.text ?? "").project_root, main);
		}).pipe(Effect.scoped),
	);

	it.effect("a resource read that fails names it after its message", () =>
		Effect.gen(function* () {
			const { failed, main, own } = yield* twoWorktrees;
			const named = ` (project_root: ${own.project_root}, bundle_root: ${own.bundle_root})`;
			rmSync(join(main, "bundle", "metrics", "revenue.md"));
			rmSync(join(main, "bundle", "index.md"));
			for (const uri of ["okf://concept/metrics/revenue", "okf://index"]) {
				assert.isTrue((yield* failed(uri)).endsWith(named), uri);
			}
			// An own bundle that is declared and not there is still the root that was looked for.
			rmSync(join(main, "bundle"), { recursive: true });
			for (const uri of ["okf://concept/metrics/revenue", "okf://index"]) {
				assert.isTrue((yield* failed(uri)).endsWith(named), uri);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("a concept that only the other worktree has is not found, and the answer says where it looked", () =>
		Effect.gen(function* () {
			const { answer, linked, own } = yield* twoWorktrees;
			for (const tool of ["get_concept", "concept_neighbors"]) {
				const missed = yield* answer(tool, { id: "metrics/draft" });
				assert.strictEqual(missed.ok, false, tool);
				assert.deepStrictEqual(rootsOf(missed.error ?? {}), own, tool);
			}
			// Control: a server started in the worktree finds the concept, and names the worktree.
			const there = yield* opened(linked);
			assert.deepStrictEqual(rootsOf(yield* there.answer("get_concept", { id: "metrics/draft" })), {
				project_root: linked,
				bundle_root: join(linked, "bundle"),
			});
		}).pipe(Effect.scoped),
	);

	it.effect("is the mounted bundle's own when a call names one, and the project's in a refusal to choose", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const { answer } = yield* opened(root);
			const infra = { project_root: root, bundle_root: join(root, "mounts", "knowledge", "infra") };
			assert.deepStrictEqual(rootsOf(yield* answer("list_concepts", { bundle: "infra" })), infra);
			const unknown = yield* answer("list_concepts", { bundle: "nope" });
			assert.strictEqual(unknown.error?.project_root, root);
			const outside = yield* answer("lint_text", { text: "# T\n", path: "docs/a.md" });
			assert.deepStrictEqual(rootsOf(outside), { project_root: root, bundle_root: null });
		}).pipe(Effect.scoped),
	);

	it.effect("is the project's alone for okf://index of a project with no bundle of its own", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject({ own: false });
			rmSync(join(root, "okf"), { recursive: true, force: true });
			const { contents } = yield* (yield* opened(root)).read("okf://index");
			assert.deepStrictEqual(rootsOf(contents[0]?._meta ?? {}), { project_root: root, bundle_root: null });
		}).pipe(Effect.scoped),
	);
});
