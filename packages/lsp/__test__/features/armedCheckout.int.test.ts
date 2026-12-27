// @module-tag int
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { armCheckout, git, makeMarkerDir, ranIn, runPlainGit, scratchGitEnv } from "../utils/armedCheckout.js";
import type { Published } from "../utils/harness.js";
import { captureLogs, chainFailures } from "../utils/logs.js";
import { testPlatformWithRealGit } from "../utils/platform.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

/**
 * A checkout okfit manages whose own git config arms `core.fsmonitor` and `core.hooksPath` is refused: no program it names
 * runs, and the bundle in it carries one error finding on its root `index.md`. The own bundle still reports.
 */

const INFRA = "mounts/knowledge/infra/decisions/shared.md";
const INFRA_INDEX = "mounts/knowledge/infra/index.md";
const OWN = "okf/index.md";
const ERROR = 1;
const STAMPED =
	"---\ntype: Decision\ntitle: Stamped\ndescription: Asks git.\nstatus: stable\ngenerated: { by: human:jsmith@acme, at: 2020-01-01T00:00:00Z }\n---\n\n# Stamped\n\nBody.\n";

const DANGLING_FILE = "mounts/knowledge/infra/decisions/dangling.md";
const DANGLING =
	"---\ntype: Decision\ntitle: Dangling\ndescription: Links nowhere.\nstatus: stable\ngenerated: { by: human:jsmith@acme, at: 2020-01-01T00:00:00Z }\n---\n\n# Dangling\n\nSee [Nowhere](nowhere.md).\n";

/** Makes `knowledge`, the first checkout of the project's config, one okfit manages: its git is read under the strict list. */
const manage = (root: string) => {
	const config = join(root, ".config/okfit.toml");
	writeFileSync(config, readFileSync(config, "utf8").replace('kind = "path"', 'kind = "clone"'));
};

describe("a refused checkout in the language server", () => {
	it.live(
		"is a finding on its bundle, runs no armed program, and leaves the own bundle reporting",
		() => {
			const logs = captureLogs();
			return Effect.gen(function* () {
				yield* scratchGitEnv;
				const markers = makeMarkerDir();
				const h = yield* makeSetHarnessWith({
					platform: testPlatformWithRealGit(),
					logger: logs.layer,
					prepare: (root) =>
						Effect.sync(() => {
							manage(root);
							const checkout = join(root, "mounts", "knowledge");
							// A concept with `generated.at` and no digest: the provenance lint of a full revalidate asks git for its history.
							writeFileSync(join(checkout, "infra", "decisions", "stamped.md"), STAMPED);
							armCheckout(checkout, markers);
							// Positive control: plain git in the armed checkout does run the program.
							runPlainGit(checkout);
							assert.include(ranIn(markers), "fsmonitor");
							for (const marker of ranIn(markers)) rmSync(join(markers, marker));
						}),
				});
				assert.deepStrictEqual(ranIn(markers), []);
				yield* h.open(INFRA);
				yield* h.open(OWN);
				const finding = yield* h.drainUntil(
					(p) => p.uri === h.uriOf(INFRA_INDEX) && p.diagnostics.some((d) => d.code === "bundle-config-invalid"),
					"30 seconds",
				);
				const refused = finding.diagnostics.find((d) => d.code === "bundle-config-invalid");
				assert.strictEqual(refused?.severity, ERROR);
				assert.include(refused?.message ?? "", "core.fsmonitor");
				// The own bundle was revalidated in the same session.
				yield* h.nextNotification(
					(n) =>
						n.method === "okfit/bundleChanged" &&
						(n.params as { rootUri: string; reason: string }).rootUri === h.uriOf("okf") &&
						(n.params as { reason: string }).reason === "revalidated",
					"20 seconds",
				);
				assert.deepStrictEqual(ranIn(markers), []);
				// Disarmed, the next full revalidate clears the finding through the normal diff.
				const checkout = join(h.root, "mounts", "knowledge");
				git(checkout, ["config", "--unset", "core.fsmonitor"]);
				git(checkout, ["config", "--unset", "core.hooksPath"]);
				yield* h.watch(INFRA);
				const cleared = yield* h.drainUntil(
					(p) => p.uri === h.uriOf(INFRA_INDEX) && !p.diagnostics.some((d) => d.code === "bundle-config-invalid"),
					"30 seconds",
				);
				assert.isFalse(cleared.diagnostics.some((d) => d.code === "bundle-config-invalid"));
				assert.deepStrictEqual(chainFailures(logs.lines), []);
			}).pipe(Effect.scoped);
		},
		60_000,
	);

	it.live(
		"a refused checkout clears the bundle's other files and publishes the refusal on its index",
		() => {
			const logs = captureLogs();
			return Effect.gen(function* () {
				yield* scratchGitEnv;
				const markers = makeMarkerDir();
				const h = yield* makeSetHarnessWith({
					platform: testPlatformWithRealGit(),
					logger: logs.layer,
					prepare: (root) =>
						Effect.sync(() => {
							manage(root);
							writeFileSync(join(root, "mounts", "knowledge", "infra", "decisions", "dangling.md"), DANGLING);
						}),
				});
				yield* h.open(DANGLING_FILE);
				// Unarmed, the bundle validates and reports the dangling link.
				yield* h.drainUntil(
					(p) => p.uri === h.uriOf(DANGLING_FILE) && p.diagnostics.some((d) => d.code === "broken-links"),
					"30 seconds",
				);

				// The checkout arms its own git config; the next full revalidate refuses it.
				armCheckout(join(h.root, "mounts", "knowledge"), markers);
				const seen: Array<Published> = [];
				yield* h.watch(DANGLING_FILE);
				yield* h.drainUntil((p) => {
					seen.push(p);
					return p.uri === h.uriOf(INFRA_INDEX) && p.diagnostics.some((d) => d.code === "bundle-config-invalid");
				}, "30 seconds");
				// The bundle's other file is cleared, and before the refusal is published: no stale finding outlives it.
				const cleared = seen.findIndex((p) => p.uri === h.uriOf(DANGLING_FILE) && p.diagnostics.length === 0);
				assert.isAtLeast(cleared, 0, "the dangling file's finding was cleared");
				assert.isBelow(cleared, seen.length - 1);
				assert.deepStrictEqual(ranIn(markers), []);
				// The revalidates above ran to the end: none of their chains died.
				assert.deepStrictEqual(chainFailures(logs.lines), []);
			}).pipe(Effect.scoped);
		},
		60_000,
	);
});
