/**
 * @module-tag e2e
 */

// How a bundle set's failures reach a person and a script (multi-bundle slice 1, task 10): the exit code each gets
// under `tooling:decisions/cli-exit-codes`, the message on stderr and the envelope under `--format json`.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { OWN_CONFIG, note } from "./utils/set.js";

const inSandbox = (
	seed: Record<string, string>,
	args: ReadonlyArray<string>,
	prepare?: (cwd: string) => Promise<void>,
) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(async () => {
			await writeSeedInto(sandbox.cwd, seed);
			await prepare?.(sandbox.cwd);
		});
		const result = yield* runOkfit(args, sandbox);
		return { sandbox, result };
	}).pipe(Effect.provide(TestPlatform));

const BASE = { "okf/index.md": "# Index\n", "okf/idea.md": note() };

interface ErrorEnvelope {
	readonly exit_code: number;
	readonly error: { readonly tag: string; readonly message: string };
}

describe("an invalid config names the offending key", () => {
	it.effect("a one-letter bundle name, in text and in json", () =>
		Effect.gen(function* () {
			const seed = { ...BASE, "okfit.toml": '[bundle]\npath = "okf"\n\n[bundles.x]\npath = "one"\n' };
			const { sandbox, result } = yield* inSandbox(seed, ["validate"]);
			assert.strictEqual(result.exitCode, 3);
			assert.include(result.stderr, `malformed config ${join(sandbox.cwd, "okfit.toml")}: bundles.x: `);
			assert.include(result.stderr, "^[a-z][a-z0-9-]{1,31}$");
			assert.notInclude(result.stderr, "Config validation failed");
			const json = yield* inSandbox(seed, ["validate", "--format", "json"]);
			const envelope = JSON.parse(json.result.stdout) as ErrorEnvelope;
			assert.strictEqual(envelope.exit_code, 3);
			assert.strictEqual(envelope.error.tag, "ConfigMalformedError");
			assert.include(envelope.error.message, "bundles.x: ");
		}),
	);

	it.effect("a reserved reference name, from the local file too", () =>
		Effect.gen(function* () {
			const reserved = { ...BASE, "okfit.toml": '[bundle]\npath = "okf"\n\n[references.http]\nrepo = "o/n"\n' };
			const project = yield* inSandbox(reserved, ["validate"]);
			assert.strictEqual(project.result.exitCode, 3);
			assert.include(project.result.stderr, "references.http: Expected a name that is not a reserved URL scheme");
			const local = yield* inSandbox(
				{ ...BASE, "okfit.toml": '[bundle]\npath = "okf"\n', "okfit.local.toml": '[references.file]\nrepo = "o/n"\n' },
				["validate"],
			);
			assert.strictEqual(local.result.exitCode, 3);
			assert.include(
				local.result.stderr,
				`malformed config ${join(local.sandbox.cwd, "okfit.local.toml")}: references.file: `,
			);
			// --no-local never reads the file, so the same project validates
			const skipped = yield* inSandbox(
				{
					...BASE,
					"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n',
					"okfit.local.toml": '[references.file]\nrepo = "o/n"\n',
				},
				["validate", "--no-local"],
			);
			assert.strictEqual(skipped.result.exitCode, 0, skipped.result.stderr);
		}),
	);
});

describe("a bundle set that cannot exist is a refused request", () => {
	const twice = {
		...BASE,
		"one/okfit.toml": OWN_CONFIG,
		"one/index.md": "# Index\n",
		"okfit.toml": '[bundle]\npath = "okf"\n\n[bundles.aa]\npath = "one"\n\n[bundles.bb]\npath = "one"\n',
	};

	it.effect("two bundles in one directory exit 64 and name both declarations, in text and in json", () =>
		Effect.gen(function* () {
			const text = yield* inSandbox(twice, ["validate"]);
			assert.strictEqual(text.result.exitCode, 64);
			assert.include(text.result.stderr, "bundles share one directory");
			assert.include(text.result.stderr, "[bundles.aa]");
			assert.include(text.result.stderr, "[bundles.bb]");
			const json = yield* inSandbox(twice, ["validate", "--format", "json"]);
			const envelope = JSON.parse(json.result.stdout) as ErrorEnvelope;
			assert.strictEqual(envelope.exit_code, 64);
			assert.strictEqual(envelope.error.tag, "BundleSetConfigError");
		}),
	);

	it.effect("a bundle inside another exits 64 and names both declarations, whatever the access", () =>
		Effect.gen(function* () {
			const nested = {
				"okfit.toml":
					'[bundle]\npath = "."\nprofile = "none"\n\n[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\naccess = "read"\nbundles = ["kit"]\n',
				"index.md": "# Index\n",
				"bundles/shared/kit/okfit.toml": OWN_CONFIG,
				"bundles/shared/kit/index.md": "# Index\n",
			};
			for (const args of [["validate"], ["sync"], ["validate", "--format", "json"]]) {
				const { result } = yield* inSandbox(nested, args);
				assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stderr}`);
				if (!args.includes("json")) {
					assert.include(result.stderr, "bundles may not be nested");
					assert.include(result.stderr, "move one of them");
					assert.include(result.stderr, "[bundle]");
					assert.include(result.stderr, "[checkouts.shared]");
				} else {
					assert.strictEqual((JSON.parse(result.stdout) as ErrorEnvelope).error.tag, "BundleSetConfigError");
				}
			}
		}),
	);

	it.effect("one name declared twice exits 64 for every command that reads config", () =>
		Effect.gen(function* () {
			const seed = {
				...BASE,
				"okfit.toml": '[bundle]\npath = "okf"\nname = "aa"\n\n[bundles.aa]\npath = "one"\n',
			};
			for (const args of [["validate"], ["graph"], ["context"], ["sync"], ["query", "list"], ["lint"]]) {
				const { result } = yield* inSandbox(seed, args);
				assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stderr}`);
				assert.include(result.stderr, 'bundle name "aa" is declared more than once');
			}
		}),
	);
});

describe("a local config file that cannot be read is an infrastructure failure naming the file", () => {
	it.effect("a directory in its place exits 3 and names it", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(
				{ ...BASE, "okfit.toml": '[bundle]\npath = "okf"\n' },
				["validate"],
				(cwd) => mkdir(join(cwd, "okfit.local.toml")),
			);
			assert.strictEqual(result.exitCode, 3, result.stderr);
			assert.include(result.stderr, join(sandbox.cwd, "okfit.local.toml"));
			assert.notInclude(result.stderr, "Please report");
		}),
	);
});
