import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { collect, provideConfig, resolveBundleSet, resolveProjectConfig, runSet, selectBundles } from "@okfit/engine";
import { DateTime, Effect, Option } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { Published } from "../utils/harness.js";
import { testPlatform } from "../utils/platform.js";
import { makeSetHarness } from "../utils/setHarness.js";

/**
 * Parity with the CLI over the `mounted-set` fixture: the findings the language server publishes for the present
 * bundles equal what `runSet` reports for them (the engine's own validation, with the named-reference lints), minus
 * the git-backed list (provenance and untracked files, which `runSet` is asked to skip) and the migration report
 * (only a `--target` run has it in the CLI). The fixture's own bundle is left out: its provenance lint needs a real
 * git repository, which this fixture is not (see `armedCheckout.int.test.ts` for the real-git tier).
 */

const OPENED = [
	["mounts/knowledge/infra/decisions/shared.md", "mounts/knowledge/infra"],
	["mounts/notes/api/endpoints/orders.md", "mounts/notes/api"],
] as const;

const keyOf = (file: string, code: unknown, severity: unknown): string => `${file}|${String(code)}|${String(severity)}`;

const SEVERITY = { error: 1, warning: 2, info: 3 } as const;

describe("the language server's findings against runSet's", () => {
	it.live(
		"are the same set for every present bundle of the project",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				for (const [file] of OPENED) yield* h.open(file);
				// Opening one file can load several bundles, so wait until every bundle has revalidated, in whatever order.
				const seen = new Set<string>();
				yield* h.nextNotification((n) => {
					const params = n.params as { rootUri?: string; reason?: string };
					if (n.method === "okfit/bundleChanged" && params.reason === "revalidated") {
						for (const [, bundleRoot] of OPENED) if (params.rootUri === h.uriOf(bundleRoot)) seen.add(bundleRoot);
					}
					return seen.size === OPENED.length;
				}, "30 seconds");
				// The last publish of a URI is its whole current set.
				const published = new Map<string, Published>();
				for (const publish of yield* h.drainPublished) published.set(publish.uri, publish);
				const roots = OPENED.map(([, bundleRoot]) => bundleRoot).map((relative) => join(h.root, relative));
				const served = [...published.values()].flatMap((publish) => {
					const path = LspUri.toPath(publish.uri, URI_OPTIONS);
					if (Option.isNone(path) || !roots.some((root) => path.value.startsWith(`${root}/`))) return [];
					return publish.diagnostics
						.filter((diagnostic) => (diagnostic.data as { source?: string } | undefined)?.source !== "migrate")
						.map((diagnostic) => keyOf(path.value, diagnostic.code, diagnostic.severity));
				});

				const expected = yield* Effect.gen(function* () {
					const config = yield* resolveProjectConfig({
						pathArg: Option.none(),
						explicitConfigPath: Option.none(),
						cwd: h.root,
					}).pipe(provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: h.root }));
					const set = yield* resolveBundleSet(config);
					const bundles = yield* selectBundles(set, Option.none());
					const out = yield* runSet({
						set,
						bundles,
						now: DateTime.makeUnsafe("2030-01-01T00:00:00Z"),
						tier: "edit",
					});
					return out.runs.flatMap((run) =>
						Option.isNone(run.result) || !roots.includes(run.entry.root)
							? []
							: collect(
									run.result.value.report.conformance,
									run.result.value.report.lint,
									run.result.value.profileDiagnostics,
									[],
									run.entry.name,
								).map((finding) =>
									keyOf(
										finding.file === "" ? join(run.entry.root, "index.md") : join(run.entry.root, finding.file),
										finding.code,
										SEVERITY[finding.severity],
									),
								),
					);
				}).pipe(Effect.provide(testPlatform()));

				assert.isAbove(expected.length, 0, "control: the CLI side reports something over the fixture");
				assert.deepStrictEqual([...served].sort(), [...expected].sort());
			}).pipe(Effect.scoped),
		60_000,
	);
});
