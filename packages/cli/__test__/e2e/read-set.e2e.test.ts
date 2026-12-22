/**
 * @module-tag e2e
 */

// `okfit graph`, `okfit query` and `okfit context` over a bundle set (multi-bundle slice 1, task 10). Spawns the
// built bin over the scenario of `utils/set.ts`.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { OWN_CONFIG, note, setProject } from "./utils/set.js";

const inSandbox = (seed: Record<string, string>, args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
		const result = yield* runOkfit(args, sandbox);
		return { sandbox, result };
	}).pipe(Effect.provide(TestPlatform));

interface CrossEdge {
	readonly from: { readonly bundle: string; readonly id: string };
	readonly to: { readonly bundle: string; readonly id: string };
	readonly via: string;
}

describe("okfit graph over a bundle set", () => {
	it.effect("--format json carries the bundle on every node and edge, cross_edges, bundles and config_sources", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(setProject(), ["graph", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				readonly nodes: ReadonlyArray<{ readonly id: string; readonly bundle?: string }>;
				readonly cross_edges: ReadonlyArray<CrossEdge>;
				readonly bundles: ReadonlyArray<{ readonly name: string }>;
				readonly config_sources: ReadonlyArray<{ readonly tier: string }>;
			};
			assert.deepStrictEqual(
				envelope.bundles.map((b) => b.name),
				["okf", "private", "kit", "patterns"],
			);
			assert.deepStrictEqual([...new Set(envelope.nodes.map((n) => n.bundle))].toSorted(), [
				"kit",
				"okf",
				"patterns",
				"private",
			]);
			assert.deepStrictEqual(envelope.cross_edges, [
				{ from: { bundle: "okf", id: "idea" }, to: { bundle: "kit", id: "x" }, via: "reference" },
			]);
			assert.deepStrictEqual(
				envelope.config_sources.map((s) => s.tier),
				["project", "local"],
			);
		}),
	);

	it.effect("mermaid text introduces each bundle and lists the cross-bundle edges in a section of their own", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(setProject(), ["graph"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stdout, "%% bundle okf (okf)");
			assert.include(result.stdout, "%% bundle kit (bundles/shared/kit)");
			const section = result.stdout.slice(result.stdout.indexOf("%% cross-bundle edges"));
			assert.strictEqual(section, "%% cross-bundle edges\n%% okf:idea -> kit:x (reference)\n");

			// a project with one bundle prints no cross section and no heading
			const alone = yield* inSandbox(setProject(), ["graph", "--bundle", "patterns"]);
			assert.notInclude(alone.result.stdout, "%%");
			assert.isTrue(alone.result.stdout.startsWith("flowchart"));
		}),
	);

	it.effect("--bundle okf keeps the edges that leave okf", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(setProject(), ["graph", "--bundle", "okf", "--format", "json"]);
			const envelope = JSON.parse(result.stdout) as {
				readonly nodes: ReadonlyArray<{ readonly bundle?: string }>;
				readonly cross_edges: ReadonlyArray<CrossEdge>;
			};
			assert.deepStrictEqual([...new Set(envelope.nodes.map((n) => n.bundle))], ["okf"]);
			assert.strictEqual(envelope.cross_edges.length, 1);
		}),
	);

	it.effect("a link repeated in one concept is one entry of cross_edges", () =>
		Effect.gen(function* () {
			const link = "../bundles/shared/kit/x.md";
			const seed = { ...setProject(), "okf/idea.md": note("", `See [x](${link}) and [again](${link}#why).\n`) };
			const { result } = yield* inSandbox(seed, ["graph", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as { readonly cross_edges: ReadonlyArray<CrossEdge> };
			assert.deepStrictEqual(envelope.cross_edges, [
				{ from: { bundle: "okf", id: "idea" }, to: { bundle: "kit", id: "x" }, via: "sibling" },
			]);
		}),
	);
});

describe("okfit query over a bundle set", () => {
	const duplicated = { ...setProject(), "private/x.md": setProject()["bundles/shared/kit/x.md"] ?? "" };

	it.effect("list names the bundle on every item and groups the text", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(setProject(), ["query", "list", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				readonly total: number;
				readonly items: ReadonlyArray<{ readonly id: string; readonly bundle: string }>;
				readonly bundles: ReadonlyArray<{ readonly name: string }>;
			};
			assert.strictEqual(envelope.total, 4);
			assert.deepStrictEqual(envelope.items.map((i) => `${i.bundle}:${i.id}`).toSorted(), [
				"kit:x",
				"okf:idea",
				"patterns:a",
				"private:plan",
			]);
			assert.strictEqual(envelope.bundles.length, 4);

			const text = yield* inSandbox(setProject(), ["query", "list"]);
			assert.include(text.result.stdout, "bundle kit (bundles/shared/kit)\nx  ");
			assert.include(text.result.stderr, "4 concepts in 4 bundles");

			const one = yield* inSandbox(setProject(), ["query", "list", "--bundle", "kit", "--format", "json"]);
			const only = JSON.parse(one.result.stdout) as { readonly items: ReadonlyArray<{ readonly bundle: string }> };
			assert.deepStrictEqual(
				only.items.map((i) => i.bundle),
				["kit"],
			);
		}),
	);

	it.effect("get finds the one bundle that holds an id and names it", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(setProject(), ["query", "get", "x", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				readonly concept: { readonly id: string; readonly bundle: string };
			};
			assert.strictEqual(envelope.concept.bundle, "kit");
			assert.strictEqual(envelope.concept.id, "x");
		}),
	);

	it.effect(
		"an id two bundles hold is ambiguous until --bundle names one; a path that disagrees with --bundle is refused",
		() =>
			Effect.gen(function* () {
				const ambiguous = yield* inSandbox(duplicated, ["query", "get", "x"]);
				assert.strictEqual(ambiguous.result.exitCode, 64);
				assert.include(ambiguous.result.stderr, "held by bundles private, kit; name one with --bundle");
				const named = yield* inSandbox(duplicated, ["query", "get", "x", "--bundle", "private", "--format", "json"]);
				assert.strictEqual(
					(JSON.parse(named.result.stdout) as { readonly concept: { readonly bundle: string } }).concept.bundle,
					"private",
				);
				const disagree = yield* inSandbox(duplicated, [
					"query",
					"get",
					"bundles/shared/kit/x.md",
					"--bundle",
					"private",
				]);
				assert.strictEqual(disagree.result.exitCode, 64);
				assert.include(disagree.result.stderr, "--bundle private disagrees with bundles/shared/kit/x.md");
				// control: the path alone names its bundle
				const byPath = yield* inSandbox(duplicated, ["query", "get", "bundles/shared/kit/x.md", "--format", "json"]);
				assert.strictEqual(
					(JSON.parse(byPath.result.stdout) as { readonly concept: { readonly bundle: string } }).concept.bundle,
					"kit",
				);
			}),
	);

	it.effect("neighbors lists a concept in another bundle that points here, written as <bundle>:<id>", () =>
		Effect.gen(function* () {
			const text = yield* inSandbox(setProject(), ["query", "neighbors", "x"]);
			assert.strictEqual(text.result.exitCode, 0, text.result.stderr);
			assert.include(text.result.stdout, "incoming:\n  <- okf:idea (concept)");
			const json = yield* inSandbox(setProject(), ["query", "neighbors", "x", "--format", "json"]);
			const envelope = JSON.parse(json.result.stdout) as {
				readonly bundle: string;
				readonly incoming: ReadonlyArray<{ readonly id: string; readonly bundle: string }>;
			};
			assert.strictEqual(envelope.bundle, "kit");
			assert.deepStrictEqual(
				envelope.incoming.map((n) => [n.bundle, n.id]),
				[["okf", "idea"]],
			);
		}),
	);

	it.effect(
		"list --type takes a type any bundle of the run declares, and refuses one only another bundle declares",
		() =>
			Effect.gen(function* () {
				const seed = {
					...setProject(),
					"bundles/shared/kit/okfit.toml": `${OWN_CONFIG}\n[types.Note]\n`,
					"bundles/shared/patterns/okfit.toml": `${OWN_CONFIG}\n[types.Task]\n`,
				};
				const both = ["query", "list", "--type", "Note", "--type", "Task", "--format", "json"];
				const { result } = yield* inSandbox(seed, both);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				const envelope = JSON.parse(result.stdout) as {
					readonly items: ReadonlyArray<{ readonly id: string; readonly bundle: string }>;
				};
				assert.deepStrictEqual(
					envelope.items.map((item) => `${item.bundle}:${item.id}`),
					["kit:x"],
				);
				const named = yield* inSandbox(seed, ["query", "list", "--type", "Note", "--bundle", "patterns"]);
				assert.strictEqual(named.result.exitCode, 64);
				assert.include(named.result.stderr, "Note");
			}),
	);
});

describe("okfit context over a bundle set", () => {
	const described = {
		...setProject(),
		"bundles/shared/kit/index.md": "---\ndescription: The shared kit.\n---\n\n# Index\n",
	};

	it.effect("lists every declared bundle with its state, access, description and purpose", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(described, ["context", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				readonly bundle_root: string;
				readonly bundles: ReadonlyArray<{
					readonly name: string;
					readonly state: string;
					readonly access: string;
					readonly description: string | null;
					readonly purpose: string | null;
					readonly declared_in: string;
				}>;
				readonly config_sources: ReadonlyArray<{ readonly tier: string }>;
			};
			assert.strictEqual(envelope.bundle_root, join(sandbox.cwd, "okf"));
			const kit = envelope.bundles.find((b) => b.name === "kit");
			assert.deepStrictEqual(
				[kit?.state, kit?.access, kit?.description, kit?.purpose],
				["present", "read-write", "The shared kit.", "Patterns shared across repositories."],
			);
			assert.strictEqual(envelope.bundles.find((b) => b.name === "private")?.declared_in, "local");
			assert.strictEqual(envelope.config_sources.length, 2);

			const text = yield* inSandbox(described, ["context"]);
			assert.include(text.result.stdout, "bundles:\n  okf  present  read-write  okf\n");
			assert.include(text.result.stdout, "    description: The shared kit.\n");
			assert.include(text.result.stdout, "    purpose: Patterns shared across repositories.\n");
			assert.include(text.result.stdout, "  private  present  read-write  private  (local)\n");
		}),
	);

	it.effect("lists declared checkouts in the JSON envelope and a checkouts: block; none declared omits the key", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(described, ["context", "--format", "json"]);
			const envelope = JSON.parse(result.stdout) as { readonly checkouts?: ReadonlyArray<Record<string, unknown>> };
			assert.deepStrictEqual(envelope.checkouts, [
				{
					name: "shared",
					repo: "github.com/acme/shared",
					path: "bundles/shared",
					kind: "path",
					managed: false,
					access: "read-write",
					state: "present",
					declared_in: "project",
					purpose: "Patterns shared across repositories.",
				},
			]);
			const text = yield* inSandbox(described, ["context"]);
			assert.include(
				text.result.stdout,
				"checkouts:\n  shared  present  read-write  bundles/shared\n    purpose: Patterns shared across repositories.\n",
			);
			// the block describes the project, so it stays with --bundle
			const named = yield* inSandbox(described, ["context", "--bundle", "kit"]);
			assert.include(named.result.stdout, "checkouts:\n  shared  present");
			// control: a project with no checkouts has no key at all (not an empty array) and no block
			const none = yield* inSandbox({ "okfit.toml": '[bundle]\npath = "okf"\n' }, ["context", "--format", "json"]);
			assert.notProperty(JSON.parse(none.result.stdout), "checkouts");
			const noneText = yield* inSandbox({ "okfit.toml": '[bundle]\npath = "okf"\n' }, ["context"]);
			assert.notInclude(noneText.result.stdout, "checkouts");
		}),
	);

	// A config that declares a set and no `[bundle]` of its own.
	const ownless = {
		...described,
		"okfit.toml": [
			'repo = "acme/app"',
			"[checkouts.shared]",
			'repo = "acme/shared"',
			'path = "bundles/shared"',
			'access = "read-write"',
			'purpose = "Patterns shared across repositories."',
			"",
		].join("\n"),
	};

	it.effect("a set with no bundle of its own reports no bundle: null root and index, empty vocabulary", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(ownless, ["context", "--trust", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as Record<string, unknown> & {
				readonly bundles: ReadonlyArray<{ readonly name: string }>;
			};
			assert.strictEqual(envelope.bundle_root, null);
			assert.strictEqual(envelope.index_path, null);
			assert.strictEqual(envelope.index_exists, false);
			assert.strictEqual(envelope.profile, null);
			assert.strictEqual(envelope.profile_requested, null);
			assert.deepStrictEqual([envelope.types, envelope.tags, envelope.trust], [[], [], null]);
			assert.strictEqual(envelope.project_root, sandbox.cwd);
			assert.strictEqual(envelope.config_path, join(sandbox.cwd, "okfit.toml"));
			assert.deepStrictEqual(
				envelope.bundles.map((b) => b.name),
				["private", "kit", "patterns"],
			);

			const text = yield* inSandbox(ownless, ["context"]);
			assert.include(text.result.stdout, "this project declares a bundle set with no bundle of its own\n");
			assert.notInclude(text.result.stdout, "bundle root:");
			assert.notInclude(text.result.stdout, "index.md:");
			assert.include(text.result.stdout, "bundles:\n  private  present  read-write  private  (local)\n");
			assert.isAbove(text.result.stdout.indexOf("bundles:"), text.result.stdout.indexOf("with no bundle of its own"));
		}),
	);

	it.effect("every config with a bundle of its own has strings in both fields, with --bundle too", () =>
		Effect.gen(function* () {
			for (const args of [["context"], ["context", "--bundle", "kit"]]) {
				const { result } = yield* inSandbox(described, [...args, "--format", "json"]);
				const envelope = JSON.parse(result.stdout) as { readonly bundle_root: unknown; readonly index_path: unknown };
				assert.isString(envelope.bundle_root, args.join(" "));
				assert.isString(envelope.index_path, args.join(" "));
			}
			// a single-bundle project with no bundle on disk yet still reports both as strings
			const { result } = yield* inSandbox({ "okfit.toml": '[bundle]\npath = "okf"\n' }, [
				"context",
				"--format",
				"json",
			]);
			const empty = JSON.parse(result.stdout) as { readonly bundle_root: unknown; readonly index_exists: unknown };
			assert.isString(empty.bundle_root);
			assert.strictEqual(empty.index_exists, false);
		}),
	);

	it.effect("--bundle makes that bundle the one the envelope describes; --no-local leaves the local bundle out", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(described, ["context", "--bundle", "kit", "--format", "json"]);
			const envelope = JSON.parse(result.stdout) as { readonly bundle_root: string; readonly config_path: string };
			assert.strictEqual(envelope.bundle_root, join(sandbox.cwd, "bundles", "shared", "kit"));
			assert.strictEqual(envelope.config_path, join(sandbox.cwd, "bundles", "shared", "kit", "okfit.toml"));
			const bad = yield* inSandbox(described, ["context", "--bundle", "nope"]);
			assert.strictEqual(bad.result.exitCode, 64);
			const noLocal = yield* inSandbox(described, ["context", "--no-local", "--format", "json"]);
			const names = (
				JSON.parse(noLocal.result.stdout) as { readonly bundles: ReadonlyArray<{ readonly name: string }> }
			).bundles.map((b) => b.name);
			assert.deepStrictEqual(names, ["okf", "kit", "patterns"]);
		}),
	);
});

describe("okfit stale over a bundle set", () => {
	const stale = (extra: Record<string, string> = {}) => ({
		...setProject(),
		"okf/idea.md": note("stale_after: 2026-01-01T00:00:00Z\n"),
		"bundles/shared/kit/x.md": note("stale_after: 2026-02-01T00:00:00Z\n"),
		...extra,
	});
	const run = (seed: Record<string, string>, args: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
			return yield* runOkfit(["stale", ...args], {
				cwd: sandbox.cwd,
				env: { ...sandbox.env, OKFIT_NOW: "2026-10-01T00:00:00Z" },
			});
		}).pipe(Effect.provide(TestPlatform));

	it.effect("runs over every present bundle: the bundle on each item, bundles and config_sources", () =>
		Effect.gen(function* () {
			const result = yield* run(stale(), ["--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				readonly items: ReadonlyArray<{ readonly id: string; readonly bundle: string }>;
				readonly bundles: ReadonlyArray<{ readonly name: string }>;
				readonly config_sources: ReadonlyArray<unknown>;
				readonly summary: { readonly stale: number; readonly concepts: number };
			};
			assert.deepStrictEqual(
				envelope.items.map((i) => `${i.bundle}:${i.id}`),
				["okf:idea", "kit:x"],
			);
			assert.strictEqual(envelope.bundles.length, 4);
			assert.strictEqual(envelope.config_sources.length, 2);
			assert.deepStrictEqual([envelope.summary.stale, envelope.summary.concepts], [2, 4]);
			// --bundle narrows it
			const one = yield* run(stale(), ["--bundle", "kit", "--format", "json"]);
			assert.deepStrictEqual(
				(JSON.parse(one.stdout) as { readonly items: ReadonlyArray<{ readonly bundle: string }> }).items.map(
					(i) => i.bundle,
				),
				["kit"],
			);
		}),
	);

	it.effect("a not-mounted bundle is listed in json and never printed on stdout", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, stale()));
			yield* Effect.promise(() => rm(join(sandbox.cwd, "private"), { recursive: true }));
			const result = yield* runOkfit(["stale", "--format", "json"], sandbox).pipe(Effect.provide(TestPlatform));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const parsed = JSON.parse(result.stdout) as {
				readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
			};
			assert.strictEqual(parsed.bundles.find((b) => b.name === "private")?.state, "not-mounted");
		}),
	);

	it.effect("text groups by bundle under headings, with one summary line per bundle", () =>
		Effect.gen(function* () {
			const result = yield* run(stale(), []);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stdout, "bundle okf (okf)\nidea  ");
			assert.include(result.stdout, "bundle kit (bundles/shared/kit)\nx  ");
			assert.strictEqual(result.stderr.split("\n").filter((l) => l.includes("stale concepts of")).length, 4);
			// a project reporting one bundle prints no heading
			const alone = yield* run(stale(), ["--bundle", "kit"]);
			assert.notInclude(alone.stdout, "bundle kit");
		}),
	);
});
