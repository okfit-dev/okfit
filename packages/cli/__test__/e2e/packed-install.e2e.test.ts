/**
 * @module-tag e2e
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it, layer } from "@effect/vitest";
import { Workspaces } from "@effected/workspaces";
import type { PackedInstallOptions } from "@effected/workspaces/testing";
import { PackedInstall } from "@effected/workspaces/testing";
import { Duration, Effect, FileSystem, Layer } from "effect";
import { withoutTelemetryEnv } from "./utils/env.js";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");

const Live = Workspaces.layer({ cwd: ROOT }).pipe(Layer.provideMerge(NodeServices.layer));

/**
 * `@okfit/cli` installed ON ITS OWN, not through the `@okfit/plugin` carrier
 * (that is `packages/plugin/__test__/e2e/packed-install.e2e.test.ts`): the
 * package is the carrier here and the sole declarer of `okfit`. A smoke test
 * only; the many-case suites in this directory stay on the dev dist.
 */
const RUN: PackedInstallOptions = {
	carrier: "@okfit/cli",
	closure: "auto",
	// While a dogfood loop links an unreleased sibling build (`file:` overrides in pnpm-workspace.yaml), the
	// consumers get that build too; with no such override this reads nothing.
	workspaceOverrides: true,
	// The kit supports npm, pnpm and bun (it dropped yarn in @effected/workspaces 0.48); CI provisions all three (root devEngines).
	managers: ["npm", "pnpm", "bun"],
	bins: ["okfit"],
	// FORCE_COLOR beats NO_COLOR and the TTY check since @effected/cli-kit 0.11 (okfit #232).
	env: { ...withoutTelemetryEnv(process.env), FORCE_COLOR: "0", NO_COLOR: "1" },
	// A missing manager fails in CI; locally any one that is installed is enough.
	require: process.env.CI ? "all" : "any",
	installTimeout: "3 minutes",
	packTimeout: "30 seconds",
};

// Module evaluation, before `describe` runs. PackedInstall packs `dist/prod/npm/pkg` (the release
// artifact): with it absent the suite skips locally and FAILS under CI (a silent skip would stop
// proving the published tarballs). The gate reads `CI` through `Config`.
const GATE = await Effect.runPromise(
	PackedInstall.preflight(RUN).pipe(Effect.flatMap(PackedInstall.gate), Effect.provide(Live)),
);
// PackedInstall is POSIX-only.
const RUNNABLE = GATE.action === "run" && process.platform !== "win32";

const PACKED = RUNNABLE
	? await Effect.runPromise(PackedInstall.closure(RUN.carrier, RUN).pipe(Effect.provide(Live)))
	: [];
const BUDGET = PackedInstall.timeoutBudget({
	managers: RUN.managers,
	installTimeout: RUN.installTimeout,
	packTimeout: RUN.packTimeout,
	packages: PACKED,
	perConsumer: "2 minutes",
});

describe.runIf(GATE.action === "fail")("packed install (@okfit/cli) prod build", () => {
	it("dist/prod exists (run `pnpm build` before the tests)", () => {
		assert.fail(GATE.message);
	});
});

/** What writes the profile-code grants, which only the CLI's trust commands may use: nothing in them checks who asks. */
const GRANT_WRITERS = ["applyTrust", "planTrust", "pruneGrants", "recordGrant", "removeAllGrants", "removeGrant"];

describe.skipIf(!RUNNABLE)("the published declarations of @okfit/engine", () => {
	it("offer no grant writer, though the CLI imports them from the same package", () => {
		const pkg = resolve(ROOT, "packages/engine/dist/prod/npm/pkg");
		const exported = (file: string) => {
			const text = readFileSync(resolve(pkg, file), "utf8");
			return GRANT_WRITERS.filter((name) =>
				new RegExp(`(?:\\b(?:const|function) ${name}\\b|^export (?:type )?\\{[^}]*\\b${name}\\b)`, "mu").test(text),
			);
		};
		assert.deepStrictEqual(exported("index.js"), GRANT_WRITERS);
		assert.deepStrictEqual(
			exported("index.d.ts"),
			[],
			"an embedder must not be offered a way to grant profile code without the CLI's refusal of an agent: tag the export @internal in packages/engine/src/index.ts",
		);
	});
});

describe.skipIf(!RUNNABLE)("packed install (@okfit/cli)", () => {
	layer(Live, { excludeTestServices: true })((it) => {
		it.effect(
			"okfit from the packed tarballs runs under every available manager",
			() =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const result = yield* PackedInstall.run(RUN);
					assert.deepStrictEqual(Object.keys(result.tarballs), [...PACKED]);
					assert.isAbove(result.consumers.length, 0);
					const env = { XDG_DATA_HOME: `${result.scratch}/xdg`, XDG_STATE_HOME: `${result.scratch}/xdg-state` };
					for (const consumer of result.consumers) {
						const label = consumer.manager;
						const version = yield* consumer.runBin("okfit", ["--version"], { env });
						assert.strictEqual(version.exitCode, 0, `${label}: ${version.stderr}`);
						// Installed directly, not through the carrier: no `via` suffix.
						assert.match(
							version.stdout.trim(),
							/^okfit \d+\.\d+\.\d+ \(engine \d+\.\d+\.\d+, okf 0\.3, config-schema 1\.0\)$/,
							label,
						);
						assert.strictEqual(version.stderr, "", label);

						// A bundle-less directory takes the error-envelope path; a direct install reports no distribution.
						const cwd = `${result.scratch}/empty-${label}`;
						yield* fs.makeDirectory(cwd, { recursive: true });
						const validate = yield* consumer.runBin("okfit", ["validate", "--format", "json"], { env, cwd });
						const envelope = JSON.parse(validate.stdout) as { readonly distribution: unknown };
						assert.strictEqual(envelope.distribution, null, label);

						// The packed engine still exports the grant writers to the CLI (an absent export fails the whole module), and the
						// refusal an agent gets is in force: nothing is granted, and the scratch data directory holds no grants file.
						const agent = yield* consumer.runBin("okfit", ["trust", "--yes", "--agent"], { env, cwd });
						assert.strictEqual(agent.exitCode, 64, `${label}: ${agent.stderr}`);
						assert.include(agent.stderr, "only the user grants profile code", label);
						const removed = yield* consumer.runBin("okfit", ["untrust", "--all"], { env, cwd });
						assert.strictEqual(removed.exitCode, 0, `${label}: ${removed.stderr}`);
						assert.isFalse(yield* fs.exists(`${env.XDG_DATA_HOME}/okfit/profile-grants.json`), label);

						// The sole declarer owns the slot where a symlink is written (pnpm writes shims).
						const provenance = yield* consumer.binProvenance("okfit");
						assert.strictEqual(provenance?.package, label === "pnpm" ? undefined : "@okfit/cli", label);
					}
				}).pipe(Effect.scoped, Effect.timeout(BUDGET)),
			Duration.toMillis(BUDGET) + 60_000,
		);
	});
});
