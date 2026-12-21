/**
 * @module-tag e2e
 */

// `okfit trust`'s confirm screen under a real pseudo-terminal: the answer starts at No, so a bare Enter and Esc both end as a
// declined prompt does (exit 130, nothing written), and choosing Yes grants.

import { readFile, stat } from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";
import { makeSandbox, removeSandbox } from "./utils/fixtures.js";
import { grantsFileOf, seedProfileProject } from "./utils/grants.js";
import { KEYS, ptyAvailable, runPty } from "./utils/pty.js";

const TIMEOUT = 60_000;
const exists = (file: string): Promise<boolean> =>
	stat(file).then(
		() => true,
		() => false,
	);

describe.skipIf(!ptyAvailable)("okfit trust under a pty", () => {
	it(
		"asks with No chosen: Esc and a bare Enter exit 130 with nothing written, and choosing Yes then Enter records the grant",
		async () => {
			const sandbox = await makeSandbox("okfit-trust-pty-");
			try {
				await seedProfileProject(sandbox.cwd);
				const question = "Allow this repository's profile code to run on this machine?";
				const cancelled = await runPty(["trust", "--human"], {
					cwd: sandbox.cwd,
					env: sandbox.env,
					steps: [{ waitFor: question, send: KEYS.esc }],
				});
				assert.strictEqual(cancelled.exitCode, 130, cancelled.output);
				assert.include(cancelled.output, "manifest: prof/okfit-profile.toml");
				assert.isFalse(await exists(grantsFileOf(sandbox)));
				const reflex = await runPty(["trust", "--human"], {
					cwd: sandbox.cwd,
					env: sandbox.env,
					steps: [{ waitFor: question, send: KEYS.enter }],
				});
				assert.strictEqual(reflex.exitCode, 130, reflex.output);
				assert.isFalse(await exists(grantsFileOf(sandbox)));
				const granted = await runPty(["trust", "--human"], {
					cwd: sandbox.cwd,
					env: sandbox.env,
					steps: [
						{ waitFor: question, send: "y" },
						{ waitFor: /Yes/, send: KEYS.enter },
					],
				});
				assert.strictEqual(granted.exitCode, 0, granted.output);
				const stored = JSON.parse(await readFile(grantsFileOf(sandbox), "utf8")) as { grants: ReadonlyArray<unknown> };
				assert.strictEqual(stored.grants.length, 1);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});
