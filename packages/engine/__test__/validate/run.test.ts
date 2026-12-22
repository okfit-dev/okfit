import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { NodeCrypto, NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { CommitLogEntry } from "@effected/git";
import { Git, GitStamp, TreeIdentity } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { ActorPattern, BundleRootNotFoundError, OkfitConfig } from "@okfit/core";
import { GitHistory, PathHistoryEntry } from "@okfit/profiles";
import { DateTime, Effect, FileSystem, Layer, Option, Schema } from "effect";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { Now, run } from "../../src/validate/run.js";
import { V03_PROJECT } from "../fixtures/bundles.js";
import { DIGEST, bindFixtures } from "../utils/binding.js";
import {
	ROOT,
	SEED,
	linkOutOnSecondOpen,
	mountProject,
	recordCalls,
	sessionConfig,
	sessionPlatform,
} from "../utils/bundle.js";
import { TestPlatform } from "../utils/platform.js";
import { softwareProject, softwareProjectConfig } from "../utils/profiles.js";
import { ConsumerTrust } from "../utils/trust.js";

// K-44: no CLI-owned fixtures. Profiles' clean bundle is read IN PLACE, by
// absolute path; this suite only loads and validates, it never writes.
const PROFILES_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "profiles", "__test__", "fixtures");
/**
 * Real disk, read-only static fixtures (precedent: PROFILES/__test__/SoftwareProject.check.test.ts).
 * `run` now also requires `Git | GitHistory` (contract §10.1, S-16) for its
 * `generated-at-drift` git tier — real layers over `TestPlatform`'s
 * `ChildProcessSpawner`, since this fixture tree lives inside the real
 * okfit git repository and the drift lint genuinely walks it.
 */
// These runs read the consumer's own repository (the profiles fixture inside this one): granted its trust.
const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer, ConsumerTrust).pipe(
	Layer.provideMerge(TestPlatform),
);
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, softwareProjectConfig);
/**
 * This suite is about `run`'s own tier/profile-check plumbing, not the
 * `generated-at-drift` or `source-resource-missing` lints themselves. The
 * `software-project` fixture's `project.md` genuinely drifts against this
 * repository's real git history (its `generated.at` records a rounded
 * clock time, not the actual commit's author instant), so
 * `generated_at_drift` is turned `"off"` here to keep this suite's
 * assertions independent of that fixture fact and of the real git history
 * it walks. The fixture is repo-shaped (its bundle is `okf/`, with the
 * placeholder files its `resource:` paths name as siblings), so the
 * `source-resource-missing` lint (issue #106) stays at the profile's
 * default and reports nothing here.
 */
const mergedNoDrift = OkfitConfig.merge(merged, {
	extensions: {},
	lint: { generated_at_drift: "off" },
});

describe("run", () => {
	it.effect("loads, runs both tiers and the profile check, and collects into one RunResult", () =>
		Effect.gen(function* () {
			const profile = yield* softwareProject;
			const root = resolve(PROFILES_FIXTURES, "software-project", "okf");
			const result = yield* run({
				root,
				projectRoot: dirname(root),
				config: mergedNoDrift,
				profile: Option.some(profile),
				now,
			});
			assert.strictEqual(result.bundle.root, root);
			assert.deepStrictEqual(result.report.conformance, []);
			assert.deepStrictEqual(result.report.lint, []);
			assert.deepStrictEqual(result.profileDiagnostics, []);
		}).pipe(Effect.provide(platform)),
	);

	it.effect("profile None yields an empty profileDiagnostics array without calling any check", () =>
		Effect.gen(function* () {
			const root = resolve(PROFILES_FIXTURES, "software-project", "okf");
			const result = yield* run({
				root,
				projectRoot: dirname(root),
				config: mergedNoDrift,
				profile: Option.none(),
				now,
			});
			assert.deepStrictEqual(result.profileDiagnostics, []);
		}).pipe(Effect.provide(platform)),
	);

	it.effect("a bundle root that does not exist fails with BundleRootNotFoundError before any profile check runs", () =>
		Effect.gen(function* () {
			const profile = yield* softwareProject;
			const root = resolve(PROFILES_FIXTURES, "does-not-exist");
			const error = yield* Effect.flip(
				run({ root, projectRoot: dirname(root), config: merged, profile: Option.some(profile), now }),
			);
			if (!(error instanceof BundleRootNotFoundError)) return assert.fail("expected a BundleRootNotFoundError");
			assert.strictEqual(error.root, root);
		}).pipe(Effect.provide(platform)),
	);
});

/**
 * `generated-at-drift` (S-16) exercised over a temp on-disk bundle (one
 * concept, real `Bundle.load`) and SCRIPTED `Git`/`GitHistory` doubles —
 * never this repository's own history. `Git.layerTest`/`GitHistory.layerTest`
 * mirror the exact double shape `packages/profiles/__test__/Provenance.test.ts`
 * already uses; not imported from there (test utils never cross packages,
 * S-17) — this suite scripts its own minimal `Git`/`GitHistory` layers
 * directly. Every OTHER lint code is turned `off` so `report.lint`'s
 * length reflects only `generated-at-drift`, not incidental
 * `unknown-type`/`missing-index` noise from a deliberately minimal
 * one-file bundle.
 */
const ONLY_DRIFT_LINT: OkfitConfig["lint"] = {
	broken_links: "off",
	missing_index: "off",
	unknown_type: "off",
	required_key_missing: "off",
	field_value_unknown: "off",
	require_verified_unmet: "off",
	family_invalid: "off",
	computation_runtime_missing: "off",
	footnote_source_unknown: "off",
	log_frontmatter: "off",
	actor_prefix_unknown: "off",
	legacy_timestamp: "off",
	config_unknown_key: "off",
	stale: "off",
	walk_unreadable: "off",
	generated_at_drift: "info",
};
const driftConfig: OkfitConfig = { ...OkfitConfig.DEFAULTS, types: { Module: {} }, lint: ONLY_DRIFT_LINT };

const REL = "project.md";
const SHA = "1f0f58d1234567890abcdef1234567890abcdef";
const AUTHORED_AT = "2026-01-05T12:00:00Z";

const fileText = (generatedAt: string) =>
	`---\ntype: Module\ngenerated:\n  by: human:okfit-test\n  at: ${generatedAt}\n---\n\n# Thing\n\nBody text.\n`;

/**
 * One committed, single-entry history whose body-at-HEAD equals `body` verbatim: the repository is `root`, `HEAD` never
 * moves, there is no index file, and the file has one commit at {@link AUTHORED_AT}. The git tier of `generated-at-drift`
 * is a check over the kit's `Git`, so the history is scripted here (and, for any caller of the older coarse path, in
 * {@link scriptedHistory}).
 */
const scriptedGit = (root: string, body: string): Layer.Layer<Git> =>
	Git.layerTest({
		repoRoot: () => Effect.succeed(root),
		treeIdentity: () => Effect.succeed(Option.some(TreeIdentity.make({ toplevel: root, commonDir: `${root}/.git` }))),
		stamp: () => Effect.succeed(GitStamp.make({ head: SHA })),
		show: (_cwd, ref) => (ref === "HEAD" ? Effect.succeed(Option.some(body)) : Effect.succeed(Option.none())),
		log: (_cwd, options) =>
			Effect.succeed([
				{
					sha: SHA,
					authoredAt: DateTime.makeUnsafe(AUTHORED_AT),
					committedAt: DateTime.makeUnsafe(AUTHORED_AT),
					authorName: "Ada Lovelace",
					authorEmail: "ada@example.com",
					paths: options?.paths ?? [],
				},
			] as unknown as ReadonlyArray<CommitLogEntry>),
	});

const scriptedHistory: Layer.Layer<GitHistory> = GitHistory.layerTest({
	[REL]: [
		PathHistoryEntry.make({
			sha: SHA,
			authoredAt: DateTime.makeUnsafe(AUTHORED_AT),
			committedAt: DateTime.makeUnsafe(AUTHORED_AT),
			authorName: "Ada Lovelace",
			authorEmail: "ada@example.com",
			path: REL,
		}),
	],
});

const nodePlatform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeCrypto.layerDigest);

describe("run — generated-at-drift lint (scripted history)", () => {
	it.effect("appends one generated-at-drift diagnostic when the recorded at differs from the derived instant", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-drift-")));
			try {
				const text = fileText("2020-01-01T00:00:00Z"); // deliberately not AUTHORED_AT
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config: driftConfig,
					profile: Option.none(),
					now,
				}).pipe(Effect.provide(Layer.mergeAll(scriptedGit(root, text), scriptedHistory)));
				assert.strictEqual(result.report.lint.length, 1);
				assert.strictEqual(result.report.lint[0]?.code, "generated-at-drift");
				assert.strictEqual(result.report.lint[0]?.file, REL);
				assert.include(result.report.lint[0]?.message ?? "", "generated.at is 2020-01-01T00:00:00Z");
				assert.include(result.report.lint[0]?.message ?? "", AUTHORED_AT);
				assert.include(result.report.lint[0]?.message ?? "", SHA.slice(0, 7));
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect("appends no diagnostic when the recorded at already matches the derived instant", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-nodrift-")));
			try {
				const text = fileText(AUTHORED_AT); // matches the scripted entry's authoredAt exactly
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config: driftConfig,
					profile: Option.none(),
					now,
				}).pipe(Effect.provide(Layer.mergeAll(scriptedGit(root, text), scriptedHistory)));
				assert.deepStrictEqual(result.report.lint, []);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect(
		"skipProvenance: true skips the git tier even at a non-off severity, with no Git/GitHistory call at all",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-skip-provenance-")));
				try {
					// deliberately drifted -- if `run` ran the git tier despite
					// `skipProvenance`, this would append a diagnostic AND the dying
					// Git/GitHistory doubles below would blow up the effect first.
					const text = fileText("2020-01-01T00:00:00Z");
					yield* Effect.promise(() => writeFile(join(root, REL), text));
					const result = yield* run({
						root,
						projectRoot: dirname(root),
						config: driftConfig,
						profile: Option.none(),
						now,
						tier: "edit",
					}).pipe(
						// Every member of Git/GitHistory dies on any call (S-16/S-28's
						// own "die by default" posture) -- proving this scenario never
						// reaches the git tier.
						Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))),
					);
					assert.deepStrictEqual(result.report.lint, []);
				} finally {
					yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
				}
			}).pipe(Effect.provide(nodePlatform)),
	);
});

describe("run — generated-at-drift lint, skipProvenance narrowed to tier 2 only (S-31)", () => {
	const REL_DIGEST = "digested.md";
	const REL_LEGACY = "legacy.md";
	const STALE_DIGEST = "0".repeat(64);

	const digestedText = `---\ntype: Module\ngenerated:\n  by: human:okfit-test\n  body_sha256: "${STALE_DIGEST}"\n---\n\n# Digested\n\nBody text.\n`;
	const legacyText = fileText("2020-01-01T00:00:00Z"); // no body_sha256 -- tier 2, deliberately drifted

	it.effect(
		"tier-1 diagnostics still appear; the tier-2 concept contributes nothing, with no Git/GitHistory call",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-skip-tier2-")));
				try {
					yield* Effect.promise(() => writeFile(join(root, REL_DIGEST), digestedText));
					yield* Effect.promise(() => writeFile(join(root, REL_LEGACY), legacyText));
					const result = yield* run({
						root,
						projectRoot: dirname(root),
						config: driftConfig,
						profile: Option.none(),
						now,
						tier: "edit",
					}).pipe(
						// Every member of Git/GitHistory dies on any call -- proving tier 2
						// (the only tier that would ever call either) never runs for
						// `legacy.md`, while tier 1 still runs, unaffected, for `digested.md`.
						Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))),
					);
					assert.strictEqual(result.report.lint.length, 1);
					assert.strictEqual(result.report.lint[0]?.code, "generated-at-drift");
					assert.strictEqual(result.report.lint[0]?.file, REL_DIGEST);
					assert.include(
						result.report.lint[0]?.message ?? "",
						"the body has changed since generated.at was last stamped",
					);
				} finally {
					yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
				}
			}).pipe(Effect.provide(nodePlatform)),
	);
});

describe("run — source-resource-missing lint (issue #106)", () => {
	const ONLY_RESOURCE_LINT: OkfitConfig["lint"] = {
		...ONLY_DRIFT_LINT,
		generated_at_drift: "off",
		source_resource_missing: "warn",
	};
	const resourceConfig: OkfitConfig = { ...OkfitConfig.DEFAULTS, types: { Module: {} }, lint: ONLY_RESOURCE_LINT };

	it.effect("appends a source-resource-missing diagnostic for a resource path that does not exist", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-resource-missing-")));
			try {
				const text = "---\ntype: Module\nresource: ../nope.yml\n---\n\n# Thing\n\nBody text.\n";
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config: resourceConfig,
					profile: Option.none(),
					now,
				}).pipe(Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))));
				assert.strictEqual(result.report.lint.length, 1);
				assert.strictEqual(result.report.lint[0]?.code, "source-resource-missing");
				assert.strictEqual(result.report.lint[0]?.file, REL);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect("appends no diagnostic when every resource path exists", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-resource-ok-")));
			try {
				yield* Effect.promise(() => writeFile(join(root, "package.json"), "{}\n"));
				const text = "---\ntype: Module\nresource: package.json\n---\n\n# Thing\n\nBody text.\n";
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config: resourceConfig,
					profile: Option.none(),
					now,
					tier: "edit", // #279's git-backed lint is skipped; this suite scripts no Git
				}).pipe(Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))));
				assert.deepStrictEqual(result.report.lint, []);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);
});

describe("Now", () => {
	it.effect("is a Context.Service carrying a DateTime.Utc, providable with Effect.provideService", () =>
		Effect.gen(function* () {
			const read = yield* Now;
			assert.strictEqual(DateTime.formatIso(read), "2026-09-05T00:00:00.000Z");
		}).pipe(Effect.provideService(Now, now)),
	);
});

describe("run — publication-drift lint", () => {
	it.effect("appends a publication-drift diagnostic for a stale Publication", () =>
		Effect.gen(function* () {
			const profile = yield* softwareProject;
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-publication-drift-")));
			try {
				yield* Effect.promise(() =>
					writeFile(join(root, "source.md"), "---\ntype: Module\n---\n\n# Source\n\nBody.\n"),
				);
				yield* Effect.promise(() => writeFile(join(root, "surface.md"), "---\ntype: Surface\n---\n\n# Surface\n"));
				yield* Effect.promise(() =>
					writeFile(
						join(root, "pub.md"),
						`---\ntype: Publication\nx-okfit-surface: surface\nx-okfit-renders:\n  - path: source\n    body_sha256: "${"0".repeat(64)}"\n---\n\n# Pub\n`,
					),
				);
				const config: OkfitConfig = {
					...OkfitConfig.DEFAULTS,
					types: { Module: {}, Surface: {}, Publication: {} },
					lint: {
						...ONLY_DRIFT_LINT,
						generated_at_drift: "off",
						"software-project": { publication_drift: "warn", publication_orphan: "off" },
						surface_unmatched: "off",
					},
				};
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config,
					profile: Option.some(profile),
					now,
				}).pipe(Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))));
				// A profile's finding is the run's `profileDiagnostics` and not core's `lint` (report source `profile`).
				assert.deepStrictEqual(result.report.lint, []);
				// (The bundle has no Project either, which the profile's other check reports; this test is about the drift.)
				const drift = result.profileDiagnostics.filter(({ code }) => code.startsWith("software-project/publication-"));
				assert.deepStrictEqual(
					drift.map(({ code, file }) => [code, file]),
					[["software-project/publication-drift", "pub.md"]],
				);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect("runs no publication lint when the profile is not software-project", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-publication-gated-")));
			try {
				yield* Effect.promise(() =>
					writeFile(join(root, "source.md"), "---\ntype: Module\n---\n\n# Source\n\nBody.\n"),
				);
				yield* Effect.promise(() =>
					writeFile(
						join(root, "pub.md"),
						`---\ntype: Publication\nx-okfit-surface: nowhere\nx-okfit-renders:\n  - path: source\n    body_sha256: "${"0".repeat(64)}"\n---\n\n# Pub\n`,
					),
				);
				const config: OkfitConfig = {
					...OkfitConfig.DEFAULTS,
					types: { Module: {}, Surface: {}, Publication: {} },
					lint: {
						...ONLY_DRIFT_LINT,
						generated_at_drift: "off",
						"software-project": { publication_drift: "error", publication_orphan: "error" },
						surface_unmatched: "off",
					},
				};
				const result = yield* run({ root, projectRoot: dirname(root), config, profile: Option.none(), now }).pipe(
					Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))),
				);
				assert.deepStrictEqual(result.report.lint, []);
				assert.deepStrictEqual(result.profileDiagnostics, []);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);
});

describe("run — verified-drift lint (integrity)", () => {
	const ONLY_VERIFIED_DRIFT: OkfitConfig["lint"] = {
		...ONLY_DRIFT_LINT,
		generated_at_drift: "off",
		verified_drift: "warn",
	};
	const verifiedConfig: OkfitConfig = { ...OkfitConfig.DEFAULTS, types: { Module: {} }, lint: ONLY_VERIFIED_DRIFT };

	it.effect("a human verified entry with no integrity binding yields one verified-drift warning", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-verified-drift-")));
			try {
				const text =
					"---\ntype: Module\nverified:\n  - by: human:okfit-test\n    at: 2026-01-05T12:00:00Z\n---\n\n# Thing\n\nBody text.\n";
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config: verifiedConfig,
					profile: Option.none(),
					now,
				}).pipe(
					// generated_at_drift is off, so neither double is ever called.
					Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))),
				);
				assert.strictEqual(result.report.lint.length, 1);
				assert.strictEqual(result.report.lint[0]?.code, "verified-drift");
				assert.strictEqual(result.report.lint[0]?.severity, "warning");
				assert.strictEqual(result.report.lint[0]?.file, REL);
				assert.include(result.report.lint[0]?.message ?? "", "no x-okfit-integrity.verified binding");
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect("returns every concept's signal keyed by id, computed once", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-signals-")));
			try {
				const text =
					"---\ntype: Module\nverified:\n  - by: human:okfit-test\n    at: 2026-01-05T12:00:00Z\n---\n\n# Thing\n\nBody text.\n";
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				yield* Effect.promise(() => writeFile(join(root, "plain.md"), "---\ntype: Module\n---\n\n# Plain\n"));
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config: verifiedConfig,
					profile: Option.none(),
					now,
				}).pipe(Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))));
				assert.deepStrictEqual([...result.signals.keys()].sort(), ["plain", "project"]);
				assert.strictEqual(result.signals.get("project")?.integrity, "drifted");
				assert.strictEqual(result.signals.get("plain")?.integrity, "none");
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect("a binding by an actor outside a non-empty [actors].humans reads drifted with actor-not-allowed", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-run-actors-")));
			try {
				const text = `---\ntype: Module\nverified:\n  - by: human:spencer\n    at: 2026-01-05T12:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:spencer\n    at: 2026-01-05T12:00:00Z\n    content: ${DIGEST}\n---\n\n# Thing\n\nBody text.\n`;
				yield* Effect.promise(() => writeFile(join(root, REL), text));
				yield* bindFixtures(root, [REL]);
				const config: OkfitConfig = {
					...verifiedConfig,
					actors: { humans: [Schema.decodeUnknownSync(ActorPattern)("human:ada")] },
				};
				const result = yield* run({ root, projectRoot: dirname(root), config, profile: Option.none(), now }).pipe(
					Effect.provide(Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}))),
				);
				const signal = result.signals.get("project");
				assert.strictEqual(signal?.integrity, "drifted");
				assert.strictEqual(signal?.drift?.reason, "actor-not-allowed");
				const drift = result.report.lint.filter((d) => d.code === "verified-drift");
				assert.strictEqual(drift.length, 1);
				assert.strictEqual(drift[0]?.file, REL);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(nodePlatform)),
	);

	it.effect("validate without target does not read the non-concept sources", () =>
		Effect.gen(function* () {
			const READMES = "/repo/okf/README.md";
			const reads = (target: string | undefined) => {
				const calls: Array<string> = [];
				return run({
					root: ROOT,
					projectRoot: "/repo",
					config: OkfitConfig.DEFAULTS,
					profile: Option.none(),
					now,
					tier: "edit",
					...(target === undefined ? {} : { target }),
				}).pipe(
					Effect.provide(sessionPlatform(mountProject(V03_PROJECT), recordCalls(calls))),
					Effect.map(
						() => calls.filter((call) => call === `readFileString ${READMES}` || call === `open ${READMES}`).length,
					),
				);
			};
			// The loader reads the README once (an `open`, since its reads are confined); --target reads it a second time for its links (positive control).
			assert.strictEqual(yield* reads(undefined), 1);
			assert.strictEqual(yield* reads("0.3"), 2);
		}),
	);
});

describe("run — a Markdown file that links out after the load (#489)", () => {
	it.effect("--target reports it as a markdown-links-out finding instead of skipping it", () =>
		Effect.gen(function* () {
			const seed = { ...mountProject(V03_PROJECT), "/outside/x.md": "# Outside\n" };
			const swap = linkOutOnSecondOpen("/repo/okf/README.md");
			const migration = (faults: Parameters<typeof sessionPlatform>[1], target: string | undefined) =>
				Effect.gen(function* () {
					swap.arm(yield* FileSystem.FileSystem);
					const result = yield* run({
						root: ROOT,
						projectRoot: "/repo",
						config: OkfitConfig.DEFAULTS,
						profile: Option.none(),
						now,
						tier: "edit",
						...(target === undefined ? {} : { target }),
					});
					return result.migration.map((finding) => [finding.file, finding.code]);
				}).pipe(Effect.provide(sessionPlatform(seed, faults)));
			assert.deepStrictEqual(yield* migration(swap.faults, "0.3"), [["README.md", "markdown-links-out"]]);
			// Control: nothing swapped, nothing reported.
			assert.deepStrictEqual(yield* migration(undefined, "0.3"), []);
		}),
	);
});

describe("run — legacy key names (#493)", () => {
	it.effect("run lists the concepts that still use old key names (#493)", () =>
		Effect.gen(function* () {
			const old = (text: string | undefined): string =>
				(text ?? "").replace("\n---\n\n", "\nintegrity:\n  generated:\n    body: 47fef58df84c6eb2\n---\n\n");
			const seed = {
				...V03_PROJECT,
				"okf/metrics/revenue.md": old(V03_PROJECT["okf/metrics/revenue.md"]),
				"okf/metrics/margin.md": old(V03_PROJECT["okf/metrics/margin.md"]),
			};
			const options = {
				root: ROOT,
				projectRoot: "/repo",
				config: OkfitConfig.DEFAULTS,
				profile: Option.none(),
				now,
				tier: "edit" as const,
			};
			const result = yield* run(options).pipe(Effect.provide(sessionPlatform(mountProject(seed))));
			assert.deepStrictEqual(result.legacyKeys, ["metrics/margin", "metrics/revenue"]);
			// control: the migrated seed lists none
			const clean = yield* run(options).pipe(Effect.provide(sessionPlatform(mountProject(V03_PROJECT))));
			assert.deepStrictEqual(clean.legacyKeys, []);
		}),
	);
});

describe("run configPath (#506)", () => {
	const staleSeed = {
		...SEED,
		[`${ROOT}/index.md`]: '---\nokf_version: "0.3"\n---\n\n# Index\n\n- [A](a.md)\n- [B](b.md)\n',
	};
	const staleMessage = (extra: { readonly configPath?: string | undefined }) =>
		Effect.gen(function* () {
			const result = yield* run({
				root: ROOT,
				projectRoot: "/repo",
				config: { ...sessionConfig(), okf_version: "0.2" },
				profile: Option.none(),
				now,
				tier: "edit",
				...extra,
			});
			return result.report.lint.find((d) => d.code === "config-okf-version-stale")?.message;
		}).pipe(Effect.provide(sessionPlatform(staleSeed)));

	it.effect("an undefined configPath is the same as an absent one (#506)", () =>
		Effect.gen(function* () {
			const absent = yield* staleMessage({});
			const explicit = yield* staleMessage({ configPath: undefined });
			assert.include(absent, 'okf_version in the config is "0.2"');
			assert.strictEqual(explicit, absent);
		}),
	);

	it.effect("a configPath names the file (control)", () =>
		Effect.gen(function* () {
			const named = yield* staleMessage({ configPath: "/p/okfit.toml" });
			assert.include(named, 'okf_version in /p/okfit.toml is "0.2"');
		}),
	);
});

describe("run, a misspelt [lint] key in the config file", () => {
	/** A profile that owns `recipes/missing-photo`. */
	const RECIPES: LoadedProfile = {
		name: "recipes",
		origin: "builtin",
		manifest: {
			profile: { name: "recipes", contract: 1 },
			codes: { "missing-photo": { description: "A recipe has no photo.", default: "warn" } },
		},
		config: { extensions: {} },
		checks: [],
		code: "none",
	};

	/** The `config-unknown-key` messages of a run over the config a file with the raw table `raw` decodes to. */
	const unknownKeys = (raw: Record<string, unknown>, profile: Option.Option<LoadedProfile> = Option.none()) =>
		Effect.gen(function* () {
			const decoded = yield* Schema.decodeUnknownEffect(OkfitConfig)(raw);
			const result = yield* run({
				root: ROOT,
				projectRoot: "/repo",
				config: OkfitConfig.merge(sessionConfig(), decoded),
				profile,
				now,
				tier: "edit",
			});
			return result.report.lint.filter((d) => d.code === "config-unknown-key").map((d) => d.message);
		}).pipe(Effect.provide(sessionPlatform(SEED)));

	it.effect("reports a stray core key once, as lint.<key>", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* unknownKeys({ lint: { brokn_links: "off", stale: "info" } }), [
				'Unknown config key "lint.brokn_links"',
			]);
		}),
	);

	it.effect("reports it after a top-level unknown key, each once", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* unknownKeys({ mystery: 1, lint: { brokn_links: "off" } }), [
				'Unknown config key "mystery"',
				'Unknown config key "lint.brokn_links"',
			]);
		}),
	);

	it.effect(
		"reports nothing for a correct [lint] and its profile's table, and the table when no profile is loaded",
		() =>
			Effect.gen(function* () {
				const raw = { lint: { broken_links: "off", stale: "info", recipes: { missing_photo: "off" } } };
				assert.deepStrictEqual(yield* unknownKeys(raw, Option.some(RECIPES)), []);
				assert.deepStrictEqual(yield* unknownKeys(raw), [
					'Unknown config key "lint.recipes": no profile is loaded for the bundle',
				]);
			}),
	);
});
