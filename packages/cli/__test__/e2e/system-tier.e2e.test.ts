/**
 * @module-tag e2e
 */

// The system config tier (`/etc/okfit/config.toml`) under `--config`, through the built bin. The bin always asks the real
// path and offers no way to move it, so the tier is put there by a preload the test owns (`utils/systemTier.mjs`).

import { join, resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox, removeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { seedPluginProject } from "./utils/plugins.js";

const PRELOAD = resolve(import.meta.dirname, "utils", "systemTier.mjs");
const SYSTEM_FILE = "/etc/okfit/config.toml";

interface Finding {
	readonly code: string;
	readonly file: string;
	readonly message: string;
	readonly severity: string;
}

/** The findings `okfit validate --config okfit.toml` prints. */
const findings = (sandbox: Sandbox, options: { readonly tier?: string; readonly nodeArgs?: ReadonlyArray<string> }) =>
	runOkfit(["validate", "--config", join(sandbox.cwd, "okfit.toml"), "--format", "json", "--skip-provenance"], {
		cwd: sandbox.cwd,
		env: {
			...sandbox.env,
			...(options.tier === undefined ? {} : { OKFIT_TEST_SYSTEM_TIER: options.tier }),
		},
		nodeArgs: options.nodeArgs ?? ["--import", PRELOAD],
	}).pipe(
		Effect.map((run) => (JSON.parse(run.stdout) as { readonly diagnostics: ReadonlyArray<Finding> }).diagnostics),
	);

const withSystemTier = <E, R>(text: string, body: (sandbox: Sandbox, tier: string) => Effect.Effect<void, E, R>) =>
	Effect.acquireUseRelease(
		Effect.promise(() => makeSandbox("okfit-system-")),
		(sandbox) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await seedPluginProject(sandbox.cwd);
					await writeSeedInto(join(sandbox.cwd, ".."), { "system/config.toml": text });
				});
				yield* body(sandbox, resolve(sandbox.cwd, "..", "system"));
			}),
		(sandbox) => Effect.promise(() => removeSandbox(sandbox)),
	).pipe(Effect.provide(NodeServices.layer));

const codesOf = (found: ReadonlyArray<Finding>) => found.map((finding) => finding.code);

// Windows has no `/etc`, and the tier does not exist there.
describe.skipIf(process.platform === "win32")("the system tier under --config", () => {
	it.effect("its load_plugins = false keeps the project's plugins off, and the finding names the tier", () =>
		withSystemTier("load_plugins = false\n", (sandbox, tier) =>
			Effect.gen(function* () {
				const held = yield* findings(sandbox, { tier });
				assert.notInclude(codesOf(held), "recipes/missing-photo");
				const skipped = held.filter((finding) => finding.code === "plugin-not-loaded");
				assert.lengthOf(skipped, 1);
				assert.include(
					skipped[0]?.message ?? "",
					"load_plugins is false in the system config, which holds on this whole machine",
				);
				// control: the same project with no system tier runs its plugin's check
				assert.include(codesOf(yield* findings(sandbox, {})), "recipes/missing-photo");
			}),
		),
	);

	it.effect("its older allow_code = false is obeyed too, and is told what to write now on that file", () =>
		withSystemTier("[profiles]\nallow_code = false\n", (sandbox, tier) =>
			Effect.gen(function* () {
				const found = yield* findings(sandbox, { tier });
				assert.notInclude(codesOf(found), "recipes/missing-photo");
				const told = found.filter((finding) => finding.code === "config-unknown-key");
				assert.lengthOf(told, 1);
				assert.isTrue(told[0]?.file.endsWith(SYSTEM_FILE), told[0]?.file);
				assert.include(told[0]?.message, "load_plugins = false");
			}),
		),
	);

	it.effect("nothing in the environment moves it: without the preload the same variable is not read", () =>
		withSystemTier("load_plugins = false\n", (sandbox, tier) =>
			Effect.gen(function* () {
				const found = yield* findings(sandbox, { tier, nodeArgs: [] });
				assert.include(codesOf(found), "recipes/missing-photo");
			}),
		),
	);
});
