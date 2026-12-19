/**
 * @module-tag e2e
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";

// The published document, judged by the effected tool's own validator (`effected schema validate`, ajv under it): the
// instance engine the editors' language servers stand in for. The Effect side (decoding) cannot say what the document
// admits, and the document is what a user's editor reads.
const require = createRequire(import.meta.url);
const effected = join(dirname(require.resolve("@effected/plugin/package.json")), "bin", "effected.js");
const config = fileURLToPath(new URL("../lib/configs/schemastore.config.ts", import.meta.url));
const document = fileURLToPath(new URL("../../../schemas/1.0/config.json", import.meta.url));

let scratch = "";
beforeAll(() => {
	scratch = mkdtempSync(join(tmpdir(), "okfit-config-instance-"));
});
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

interface Verdict {
	readonly valid: boolean;
	readonly findings: ReadonlyArray<{ readonly path: string; readonly keyword: string }>;
}

let counter = 0;
const validate = (instance: unknown): Verdict => {
	counter += 1;
	const payload = join(scratch, `instance-${counter}.json`);
	writeFileSync(payload, JSON.stringify(instance));
	const run = spawnSync(
		process.execPath,
		[effected, "schema", "validate", payload, config, "--schema", document, "--format", "json"],
		{ encoding: "utf8" },
	);
	assert.isDefined(run.stdout, run.stderr);
	return JSON.parse(run.stdout) as Verdict;
};

describe("the published config schema, over documents a user writes in [lint]", { timeout: 60_000 }, () => {
	it("flags a misspelt core key, whatever its value", () => {
		const verdict = validate({ lint: { brokn_links: "off" } });
		assert.isFalse(verdict.valid);
		assert.deepStrictEqual(
			verdict.findings.map((finding) => finding.path),
			["/lint/brokn_links"],
		);
	});

	it("flags a core key with a level outside off, info, warn and error", () => {
		const verdict = validate({ lint: { broken_links: "oof" } });
		assert.isFalse(verdict.valid);
		assert.deepStrictEqual(
			verdict.findings.map((finding) => [finding.path, finding.keyword]),
			[["/lint/broken_links", "enum"]],
		);
	});

	it("accepts a profile's severities in [lint.<namespace>], beside the core keys", () => {
		const verdict = validate({ lint: { broken_links: "error", stale: "off", recipes: { missing_photo: "warn" } } });
		assert.deepStrictEqual(verdict.findings, []);
		assert.isTrue(verdict.valid);
	});

	it("flags a level outside the four in a namespace table", () => {
		const verdict = validate({ lint: { recipes: { missing_photo: "loud" } } });
		assert.isFalse(verdict.valid);
		assert.deepStrictEqual(
			verdict.findings.map((finding) => [finding.path, finding.keyword]),
			[["/lint/recipes/missing_photo", "enum"]],
		);
	});

	it("flags a core key that holds a table, which only a namespace may", () => {
		assert.isFalse(validate({ lint: { broken_links: { x: "off" } } }).valid);
	});
});
