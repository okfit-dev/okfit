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
import { seedProfileProject } from "./utils/grants.js";
import { runOkfit } from "./utils/okfit.js";

const PRELOAD = resolve(import.meta.dirname, "utils", "systemTier.mjs");
const SYSTEM_FILE = "/etc/okfit/config.toml";

interface Finding {
	readonly code: string;
	readonly file: string;
	readonly message: string;
	readonly severity: string;
}

/** The findings `okfit validate --config okfit.toml` prints, with every root granted so only the config tiers hold code back. */
const findings = (sandbox: Sandbox, options: { readonly tier?: string; readonly nodeArgs?: ReadonlyArray<string> }) =>
	runOkfit(["validate", "--config", join(sandbox.cwd, "okfit.toml"), "--format", "json", "--skip-provenance"], {
		cwd: sandbox.cwd,
		env: {
			...sandbox.env,
			OKFIT_TRUSTED_ROOTS: "*",
			...(options.tier === undefined ? {} : { OKFIT_TEST_SYSTEM_TIER: options.tier }),
		},
		nodeArgs: options.nodeArgs ?? ["--import", PRELOAD],
	}).pipe(
		Effect.map((run) => (JSON.parse(run.stdout) as { readonly diagnostics: ReadonlyArray<Finding> }).diagnostics),
	);

const withSystemTier = <E, R>(
	text: string,
	project: string | undefined,
	body: (sandbox: Sandbox, tier: string) => Effect.Effect<void, E, R>,
) =>
	Effect.acquireUseRelease(
		Effect.promise(() => makeSandbox("okfit-system-")),
		(sandbox) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await seedProfileProject(sandbox.cwd, project === undefined ? {} : { config: project });
					await writeSeedInto(join(sandbox.cwd, ".."), { "system/config.toml": text });
				});
				yield* body(sandbox, resolve(sandbox.cwd, "..", "system"));
			}),
		(sandbox) => Effect.promise(() => removeSandbox(sandbox)),
	).pipe(Effect.provide(NodeServices.layer));

const codesOf = (found: ReadonlyArray<Finding>) => found.map((finding) => finding.code);

// Windows has no `/etc`, and the tier does not exist there.
describe.skipIf(process.platform === "win32")("the system tier under --config", () => {
	it.effect("its allow_code = false holds the profile's code, and the finding names the file", () =>
		withSystemTier("[profiles]\nallow_code = false\n", undefined, (sandbox, tier) =>
			Effect.gen(function* () {
				const held = yield* findings(sandbox, { tier });
				assert.notInclude(codesOf(held), "recipes/missing-photo");
				const skipped = held.filter((finding) => finding.code === "profile-code-skipped");
				assert.lengthOf(skipped, 1);
				assert.include(skipped[0]?.message ?? "", `allow_code is false in the user-level config ${SYSTEM_FILE}`);
				// control: the same project with no system tier runs its profile's check
				assert.include(codesOf(yield* findings(sandbox, {})), "recipes/missing-photo");
			}),
		),
	);

	it.effect("its allow_code = true grants nothing and is config-misplaced-key on that file", () =>
		withSystemTier(
			"[profiles]\nallow_code = true\n",
			'[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n',
			(sandbox, tier) =>
				Effect.gen(function* () {
					const found = yield* findings(sandbox, { tier });
					assert.notInclude(codesOf(found), "recipes/missing-photo");
					const misplaced = found.filter((finding) => finding.code === "config-misplaced-key");
					assert.lengthOf(misplaced, 1);
					assert.isTrue(misplaced[0]?.file.endsWith(SYSTEM_FILE), misplaced[0]?.file);
					assert.include(misplaced[0]?.message ?? "", `"profiles" in ${SYSTEM_FILE} is ignored`);
				}),
		),
	);

	it.effect("nothing in the environment moves it: without the preload the same variable is not read", () =>
		withSystemTier("[profiles]\nallow_code = false\n", undefined, (sandbox, tier) =>
			Effect.gen(function* () {
				const found = yield* findings(sandbox, { tier, nodeArgs: [] });
				assert.include(codesOf(found), "recipes/missing-photo");
			}),
		),
	);
});
