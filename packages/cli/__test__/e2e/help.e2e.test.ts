/**
 * @module-tag e2e
 */

// Contract §6.2 `bin-version.e2e.test.ts` row's --help mentions, and §3.2's
// help-text table for `validate --help`/`init --help`. Each help invocation
// exits 0 with the help document on stdout and nothing on stderr.

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, removeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";

const withSandbox = (args: ReadonlyArray<string>, assertOn: (stdout: string) => void) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		try {
			const result = yield* runOkfit(args, sandbox);
			assert.strictEqual(result.exitCode, 0);
			assert.strictEqual(result.stderr, "");
			assertOn(result.stdout);
		} finally {
			yield* Effect.promise(() => removeSandbox(sandbox));
		}
	}).pipe(Effect.provide(NodeServices.layer));

describe("okfit --help", () => {
	it.effect("mentions all five subcommands (K-33, contract §9.5)", () =>
		withSandbox(["--help"], (stdout) => {
			assert.isTrue(stdout.includes("validate"));
			assert.isTrue(stdout.includes("init"));
			assert.isTrue(stdout.includes("context"));
			assert.isTrue(stdout.includes("verify"));
			assert.isTrue(stdout.includes("sync"));
			assert.isTrue(stdout.includes("query"));
			assert.isTrue(stdout.includes("bundles"));
		}),
	);
});

describe("okfit style --help and okfit context --help", () => {
	it.effect("say that the command answers for one bundle, the project's own by default", () =>
		Effect.gen(function* () {
			for (const command of ["style", "context"]) {
				yield* withSandbox([command, "--help"], (stdout) => {
					const line = stdout.split("\n").find((one) => one.includes("--bundle ")) ?? "";
					assert.include(line, "answer for this bundle (default: the project's own bundle)", command);
				});
			}
			// control: a command that runs over several says so
			yield* withSandbox(["validate", "--help"], (stdout) => assert.include(stdout, "default: every present bundle"));
		}),
	);
});

describe("okfit bundles --help", () => {
	it.effect("says the list changes nothing and runs no network command without --fetch", () =>
		withSandbox(["bundles", "--help"], (stdout) => {
			for (const text of ["--fetch", "--root", "--config", "--no-local", "--format", "mount", "update"]) {
				assert.isTrue(stdout.includes(text), text);
			}
			assert.isTrue(stdout.includes("changes nothing"));
			assert.isTrue(stdout.includes("no network command unless --fetch"));
			assert.isFalse(stdout.includes("--bundle"));
		}),
	);

	it.effect("mount: makes declared checkouts present, never moves a pin, never discards work", () =>
		withSandbox(["bundles", "mount", "--help"], (stdout) => {
			assert.isTrue(stdout.includes("never moves a pin"));
			assert.isTrue(stdout.includes("never discarded"));
			assert.isTrue(stdout.includes('kind = "submodule" or "clone"'));
			assert.isFalse(stdout.includes("--fetch"));
			assert.isFalse(stdout.includes("--bundle"));
		}),
	);

	it.effect("update: fast-forwards, stages a submodule's new pin without committing, never discards work", () =>
		withSandbox(["bundles", "update", "--help"], (stdout) => {
			assert.isTrue(stdout.includes("Fast-forward"));
			assert.isTrue(stdout.includes("staged"));
			assert.isTrue(stdout.includes("never committed"));
			assert.isTrue(stdout.includes("never discarded"));
			assert.isTrue(stdout.includes('kind = "submodule" or "clone"'));
			assert.isFalse(stdout.includes("--fetch"));
		}),
	);
});

describe("okfit bundles add --help", () => {
	it.effect("says what it writes, the flags it takes, and that a refusal writes nothing", () =>
		withSandbox(["bundles", "add", "--help"], (stdout) => {
			for (const text of [
				"<repo>",
				"--name",
				"--path",
				"--kind",
				"--url",
				"--branch",
				"--bundles",
				"--access",
				"--purpose",
				"--local",
				"--no-mount",
				"--root",
				"--config",
				"--format",
				"[checkouts.<name>]",
				"every other byte",
				"Nothing is written when",
			]) {
				assert.isTrue(stdout.includes(text), text);
			}
			assert.isFalse(stdout.includes("--no-local"), "add has no --no-local flag");
			assert.isFalse(stdout.includes("--fetch"));
		}),
	);
});

describe("okfit validate --help", () => {
	it.effect("mentions --root, --config, --format, human, and json (contract §3.2)", () =>
		withSandbox(["validate", "--help"], (stdout) => {
			assert.isTrue(stdout.includes("--root"));
			assert.isTrue(stdout.includes("--config"));
			assert.isTrue(stdout.includes("--format"));
			assert.isTrue(stdout.includes("human"));
			assert.isTrue(stdout.includes("json"));
		}),
	);

	it.effect("lists the migration flags --target, --fix, --only and --dry-run", () =>
		withSandbox(["validate", "--help"], (stdout) => {
			for (const flag of ["--target", "--fix", "--only", "--dry-run"]) assert.isTrue(stdout.includes(flag), flag);
		}),
	);
});

describe("okfit init --help", () => {
	it.effect("mentions --root, --config, and --profile (contract §3.2)", () =>
		withSandbox(["init", "--help"], (stdout) => {
			assert.isTrue(stdout.includes("--root"));
			assert.isTrue(stdout.includes("--config"));
			assert.isTrue(stdout.includes("--profile"));
		}),
	);
});

describe("okfit context --help", () => {
	it.effect("mentions --root, --config, --format, human, and json; never --profile (contract §9.5)", () =>
		withSandbox(["context", "--help"], (stdout) => {
			assert.isTrue(stdout.includes("--root"));
			assert.isTrue(stdout.includes("--config"));
			assert.isTrue(stdout.includes("--format"));
			assert.isTrue(stdout.includes("human"));
			assert.isTrue(stdout.includes("json"));
			assert.isFalse(stdout.includes("--profile"));
		}),
	);
});

describe("okfit sync --help", () => {
	it.effect("mentions --root, --config, --only, --dry-run, --format, human, and json (contract §4.1)", () =>
		withSandbox(["sync", "--help"], (stdout) => {
			assert.isTrue(stdout.includes("--root"));
			assert.isTrue(stdout.includes("--config"));
			assert.isTrue(stdout.includes("--only"));
			assert.isTrue(stdout.includes("--dry-run"));
			assert.isTrue(stdout.includes("--format"));
			assert.isTrue(stdout.includes("human"));
			assert.isTrue(stdout.includes("json"));
		}),
	);
});

describe("okfit --help --format json", () => {
	it.effect("prints help on stdout and no envelope", () =>
		withSandbox(["validate", "--help", "--format", "json"], (stdout) => {
			assert.isTrue(stdout.includes("--format"));
			assert.isFalse(stdout.includes('"exit_code"'));
		}),
	);
});
