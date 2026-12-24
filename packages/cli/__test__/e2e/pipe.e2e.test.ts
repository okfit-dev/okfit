/** @module-tag e2e */

// A report read through a real shell pipe. A process that ends with `process.exit` before the pipe has taken everything
// loses the rest, which only a failing run did, and only over the 64 KB a pipe holds. On Linux a pipe is written
// synchronously, so there these tests hold the exit codes and the early reader; on macOS they hold the bytes too.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, beforeAll, describe, it } from "@effect/vitest";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox } from "./utils/fixtures.js";
import { BIN, SIBLINGS_IMPORT } from "./utils/okfit.js";

const CONCEPTS = 1200;
let sandbox: Sandbox;

beforeAll(async () => {
	sandbox = await makeSandbox();
	mkdirSync(join(sandbox.cwd, "okf"));
	for (let index = 0; index < CONCEPTS; index++) {
		writeFileSync(
			join(sandbox.cwd, "okf", `a-concept-with-a-long-name-${index}.md`),
			`---\ntype: Idea\ntitle: T\n---\n\n# T\n\none \n\ntwo \n`,
		);
	}
	writeConfig("error");
});

const writeConfig = (level: "warn" | "error") =>
	writeFileSync(
		join(sandbox.cwd, "okfit.toml"),
		`[bundle]\npath = "okf"\nprofile = "none"\n\n[lint.markdown]\nno_trailing_spaces = "${level}"\n`,
	);

/** Runs the bin with stdout and stderr sent through `reader`, and answers what it read, the bin's exit code and the rest. */
const through = (args: ReadonlyArray<string>, reader: string, streams: "out" | "both" = "out") => {
	const code = join(sandbox.cwd, "code");
	const errors = join(sandbox.cwd, "errors");
	writeFileSync(errors, "");
	const run = spawnSync(
		"sh",
		["-c", `{ "$@" ${streams === "both" ? "2>&1" : '2>"$ERRORS"'}; echo $? >"$CODE"; } | ${reader}`, "sh"].concat([
			process.execPath,
			...SIBLINGS_IMPORT,
			BIN,
			...args,
		]),
		{
			cwd: sandbox.cwd,
			env: { FORCE_COLOR: "0", ...sandbox.env, CODE: code, ERRORS: errors },
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
			timeout: 60_000,
		},
	);
	assert.isNull(run.signal, "the run did not end");
	return { read: run.stdout, code: readFileSync(code, "utf8").trim(), errors: readFileSync(errors, "utf8") };
};

const SLOW = "{ sleep 1; cat; }";
const isTrace = (text: string) => /EPIPE|\n\s+at |Unhandled|node:/.test(text);

describe("a report through a pipe", () => {
	for (const level of ["error", "warn"] as const) {
		const expected = level === "error" ? "1" : "0";

		it(`gives a slow reader all of it, with exit ${expected}`, () => {
			writeConfig(level);
			const json = through(["lint", "--format", "json"], SLOW);
			assert.isAbove(json.read.length, 200 * 1024);
			const { diagnostics } = JSON.parse(json.read) as {
				readonly diagnostics: ReadonlyArray<{ readonly code: string }>;
			};
			assert.lengthOf(
				diagnostics.filter(({ code }) => code === "markdown/no-trailing-spaces"),
				CONCEPTS * 2,
			);
			assert.strictEqual(json.code, expected);
			const human = through(["lint"], SLOW);
			assert.isAbove(human.read.length, 200 * 1024);
			assert.lengthOf(human.read.match(/no-trailing-spaces/g) ?? [], CONCEPTS * 2);
			assert.strictEqual(human.code, expected);
			// The summary is the last thing said, on stderr.
			const both = through(["lint"], SLOW, "both");
			assert.match(both.read, new RegExp(`in ${CONCEPTS} concepts`));
		});

		it(`ends quietly when the reader stops early, with exit ${expected}`, () => {
			writeConfig(level);
			for (const args of [["lint", "--format", "json"], ["lint"]]) {
				const run = through(args, "head -c 5");
				assert.lengthOf(run.read, 5);
				assert.strictEqual(run.code, expected);
				assert.isFalse(isTrace(run.errors), run.errors);
			}
			assert.isFalse(isTrace(through(["lint"], "head -n 1", "both").read));
		});
	}

	it("keeps the code of a failure that is no finding", () => {
		const refused = through(["lint", "--no-such-flag"], "true", "both");
		assert.strictEqual(refused.code, "64");
	});
});
