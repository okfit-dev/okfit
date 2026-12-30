/**
 * @module-tag int
 */
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { DateTime, Effect, Layer, Option } from "effect";
import { selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { plainLine } from "../../src/render/plainLine.js";
import { diagnosticsOf, runSet } from "../../src/validate/runSet.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { getEntry, resultOf, setAt, writeTree } from "../utils/set.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2030-01-01T00:00:00Z");

/** A concept with `generated.at` and no digest: the provenance lint asks git for the file's history. */
const STAMPED =
	"---\ntype: Decision\ntitle: Stamped\ndescription: Asks git.\nstatus: stable\ngenerated: { by: human:jsmith@acme, at: 2020-01-01T00:00:00Z }\n---\n\n# Stamped\n\nBody.\n";

describe("runSet over a set with a refused checkout", () => {
	it.effect("reports the other bundles and names the refused checkout and its keys as a finding", () =>
		withDir("okfit-runset-refused-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.knowledge]\nrepo = "acme/knowledge"\npath = "mounts/knowledge"\nkind = "clone"\nbundles = ["infra"]\n',
					"okf/index.md": "# Index\n",
					"mounts/knowledge/infra/okfit.toml": '[bundle]\nprofile = "software-project"\n',
					"mounts/knowledge/infra/index.md": "# Index\n",
					"mounts/knowledge/infra/decisions/stamped.md": STAMPED,
				});
				const repo = join(dir, "mounts", "knowledge");
				yield* Effect.sync(() => {
					initRepo(repo);
					commit(repo, "seed", "2020-01-02T00:00:00Z");
					git(repo, ["config", "core.fsmonitor", "/bin/false"]);
				});
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const out = yield* runSet({ set, bundles, now });
				// the own bundle still ran
				assert.isDefined(resultOf(out.runs, "okf"));
				const refused = getEntry(out.runs, "infra");
				assert.isTrue(Option.isNone(refused.result));
				const findings = diagnosticsOf(refused);
				assert.strictEqual(findings.length, 1);
				assert.strictEqual(findings[0]?.code, "bundle-config-invalid");
				assert.strictEqual(findings[0]?.severity, "error");
				assert.include(findings[0]?.message ?? "", "core.fsmonitor");
				assert.include(findings[0]?.message ?? "", "infra");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect(
		"the finding's text never carries an escape, a line break or a bidi control from the checkout's config",
		() =>
			withDir("okfit-runset-refused-text-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml":
							'[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.knowledge]\nrepo = "acme/knowledge"\npath = "mounts/knowledge"\nkind = "clone"\nbundles = ["infra"]\n',
						"okf/index.md": "# Index\n",
						"mounts/knowledge/infra/okfit.toml": '[bundle]\nprofile = "software-project"\n',
						"mounts/knowledge/infra/index.md": "# Index\n",
						"mounts/knowledge/infra/decisions/stamped.md": STAMPED,
					});
					const repo = join(dir, "mounts", "knowledge");
					yield* Effect.sync(() => {
						initRepo(repo);
						commit(repo, "seed", "2020-01-02T00:00:00Z");
						git(repo, ["config", "url.a\u001b[31mred\u202Eb.insteadof", "x"]);
					});
					const set = yield* setAt(dir);
					const bundles = yield* selectBundles(set, Option.none());
					const out = yield* runSet({ set, bundles, now });
					const message = diagnosticsOf(getEntry(out.runs, "infra"))[0]?.message ?? "";
					assert.include(message, "red", "control: the refused key is named");
					assert.strictEqual(message, plainLine(message), "already one plain line");
					assert.notInclude(message, "\u001b");
					assert.notInclude(message, "\u202e");
				}).pipe(Effect.provide(platform)),
			),
	);

	for (const level of ["warn", "off"]) {
		it.effect(`a refused checkout is an error finding even with bundle-config-invalid at "${level}"`, () =>
			withDir("okfit-runset-refused-level-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n\n[lint]\nbundle_config_invalid = "${level}"\n\n[checkouts.knowledge]\nrepo = "acme/knowledge"\npath = "mounts/knowledge"\nkind = "clone"\nbundles = ["infra"]\n`,
						"okf/index.md": "# Index\n",
						"mounts/knowledge/infra/okfit.toml": '[bundle]\nprofile = "software-project"\n',
						"mounts/knowledge/infra/index.md": "# Index\n",
						"mounts/knowledge/infra/decisions/stamped.md": STAMPED,
					});
					const repo = join(dir, "mounts", "knowledge");
					yield* Effect.sync(() => {
						initRepo(repo);
						commit(repo, "seed", "2020-01-02T00:00:00Z");
						git(repo, ["config", "core.fsmonitor", "/bin/false"]);
					});
					const set = yield* setAt(dir);
					const bundles = yield* selectBundles(set, Option.none());
					const out = yield* runSet({ set, bundles, now });
					assert.isDefined(resultOf(out.runs, "okf"));
					const findings = diagnosticsOf(getEntry(out.runs, "infra"));
					assert.strictEqual(findings.length, 1);
					assert.strictEqual(findings[0]?.severity, "error");
				}).pipe(Effect.provide(platform)),
			),
		);
	}
});
