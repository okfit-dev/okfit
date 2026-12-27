/**
 * @module-tag e2e
 */

// A project that names a profile by path (`[bundle.profile] path`), through the built bin: `okfit context` says where
// the profile came from and what its code did, `okfit validate` runs the profile's check, and a profile whose module
// fails to load is one cleaned finding, never a crash. The profile is the engine's `recipes` fixture.

import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit as spawnOkfit } from "./utils/okfit.js";

/**
 * Every test below but the first two is about where profile code comes from, never about the user's grant, so it runs with the
 * CI override for every root (`OKFIT_TRUSTED_ROOTS=*`): a hold it asserts is then never the lack of a grant. The first two use the
 * real flow, `okfit trust`, against the sandbox's own data directory (`trust.e2e.test.ts` covers the grant itself).
 */
const runOkfit = (args: ReadonlyArray<string>, options: Parameters<typeof spawnOkfit>[1]) =>
	spawnOkfit(args, { ...options, env: { ...options.env, OKFIT_TRUSTED_ROOTS: "*" } });

const RECIPES = resolve(import.meta.dirname, "..", "..", "..", "engine", "__test__", "fixtures", "profiles", "recipes");

const write = async (path: string, text: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text, "utf8");
};

/** A project whose own bundle `okf` holds one Recipe with no photo and names the profile directory `prof`. */
const seed = async (cwd: string, profile = "prof"): Promise<void> => {
	await write(
		join(cwd, "okfit.toml"),
		`[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "${profile}"\n`,
	);
	await write(join(cwd, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
	await write(
		join(cwd, "okf", "dish.md"),
		"---\ntype: Recipe\ntitle: Dish\ndescription: A dish.\ngenerated:\n  by: okfit/claude-code\n  at: 2026-01-01T00:00:00Z\n---\n\nBody\n",
	);
};

const copyRecipes = (cwd: string): Promise<void> =>
	Promise.all(["okfit-profile.toml", "checks.js"].map((file) => cp(join(RECIPES, file), join(cwd, "prof", file)))).then(
		() => undefined,
	);

interface Source {
	readonly origin: string;
	readonly name: string;
	readonly path: string | null;
	readonly code_state: string;
	readonly state: string;
}

describe("a profile named by path, through the built bin", () => {
	it.effect("context names the origin, the path and that the code ran", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(async () => {
				await seed(sandbox.cwd);
				await copyRecipes(sandbox.cwd);
			});
			// The user's grant, as a person gives it: the code of a repository's profile runs only once it is granted on this machine.
			assert.strictEqual((yield* spawnOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			const result = yield* spawnOkfit(["context", "--format", "json"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				profile: string;
				profile_requested: string;
				profile_source: Source;
				checks: ReadonlyArray<{ id: string; source: string; status: string }>;
			};
			assert.strictEqual(envelope.profile, "recipes");
			assert.strictEqual(envelope.profile_source.origin, "path");
			assert.strictEqual(envelope.profile_source.name, "recipes");
			assert.strictEqual(envelope.profile_source.code_state, "ran");
			assert.strictEqual(envelope.profile_source.state, "committed");
			// Never absolute: no part of the user's home or temp directory reaches the envelope's profile source.
			assert.isFalse(String(envelope.profile_source.path).startsWith("/"));
			assert.include(String(envelope.profile_source.path), "prof");
			const own = envelope.checks.find((check) => check.id === "recipes/photos");
			assert.strictEqual(own?.status, "implemented");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("validate runs the profile's check", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(async () => {
				await seed(sandbox.cwd);
				await copyRecipes(sandbox.cwd);
			});
			assert.strictEqual((yield* spawnOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			const result = yield* spawnOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
			const report = JSON.parse(result.stdout) as { diagnostics: ReadonlyArray<{ code: string }> };
			assert.include(
				report.diagnostics.map((d) => d.code),
				"recipes/missing-photo",
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a check that fails gives its reason once, cleaned, in the finding and never raw on stderr", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(async () => {
				await seed(sandbox.cwd);
				await copyRecipes(sandbox.cwd);
				const checks = await readFile(join(RECIPES, "checks.js"), "utf8");
				const failing = checks.replace(
					"api.Effect.succeed(",
					`api.Effect.fail(new Error("no answer from https://someone:hunter2@example.com for ${sandbox.cwd}/okf")) ?? api.Effect.succeed(`,
				);
				assert.notStrictEqual(failing, checks);
				await write(join(sandbox.cwd, "prof", "checks.js"), failing);
			});
			const result = yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
			const report = JSON.parse(result.stdout) as { diagnostics: ReadonlyArray<{ message: string }> };
			const failed = report.diagnostics.filter(({ message }) => message.startsWith('check "recipes/photos" failed'));
			assert.isAbove(failed.length, 0);
			for (const { message } of failed) assert.include(message, "no answer from");
			assert.include(result.stderr, 'check "recipes/photos" failed');
			// The logged cause is the error as it was raised: only the finding's text is cleaned.
			for (const text of [...failed.map(({ message }) => message), result.stderr]) {
				assert.notInclude(text, "hunter2");
				assert.notInclude(text, sandbox.cwd);
			}
			assert.notInclude(result.stderr, "no answer from");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a module that throws on import is one cleaned finding on the config file", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(async () => {
				await seed(sandbox.cwd);
				await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
				await write(
					join(sandbox.cwd, "prof", "checks.js"),
					`throw new Error("boom \\u001b[31m\\u202e\\nsecond line in ${sandbox.cwd}");\n`,
				);
			});
			const result = yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
			const report = JSON.parse(result.stdout) as {
				diagnostics: ReadonlyArray<{ code: string; message: string }>;
			};
			const found = report.diagnostics.filter((d) => d.code === "profile-unloadable");
			assert.strictEqual(found.length, 1);
			const message = found[0]?.message ?? "";
			assert.include(message, "boom");
			// Neither a control, a bidi override nor the sandbox's absolute path is in what the front end printed.
			assert.isFalse([...message].some((ch) => ch.charCodeAt(0) < 0x20 || ch === "\u007f" || ch === "\u202e"));
			assert.notInclude(message, sandbox.cwd);
			assert.notInclude(result.stdout, "\u202e");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});

describe("a profile that does not load, through okfit context", () => {
	it.effect("is listed in config_states as a rejected source of tier profile, with the reason", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(async () => {
				await seed(sandbox.cwd);
				await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
				await write(join(sandbox.cwd, "prof", "checks.js"), "export default 42;\n");
			});
			const result = yield* runOkfit(["context", "--format", "json"], sandbox);
			const envelope = JSON.parse(result.stdout) as {
				config_states: ReadonlyArray<{ path: string; tier: string; state: string; reason: string | null }>;
			};
			const rejected = envelope.config_states.filter((state) => state.tier === "profile");
			assert.strictEqual(rejected.length, 1, result.stdout);
			assert.strictEqual(rejected[0]?.state, "rejected");
			assert.include(rejected[0]?.reason ?? "", "no default export that is a function");
			assert.isTrue(rejected[0]?.path.endsWith("okfit-profile.toml"));
			// control: the project file is committed
			assert.isTrue(envelope.config_states.some((state) => state.tier === "project" && state.state === "committed"));
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});

describe("a profile named by a config outside the project, through the built bin", () => {
	const exists = (path: string): Promise<boolean> =>
		stat(path).then(
			() => true,
			() => false,
		);

	it.effect("an XDG config that names a path profile never runs the module of the repository the user stands in", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			const marker = join(sandbox.cwd, "marker.txt");
			const xdgConfig = join(sandbox.env.XDG_CONFIG_HOME ?? "", "okfit", "config.toml");
			yield* Effect.promise(async () => {
				// The repository holds a bundle and a profile whose module writes a marker file when it is imported.
				await write(join(sandbox.cwd, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
				await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
				await write(
					join(sandbox.cwd, "prof", "checks.js"),
					`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport default () => ({ checks: [] });\n`,
				);
				// The user's own config, outside the repository, names the profile by path.
				await write(xdgConfig, '[bundle.profile]\npath = "prof"\n');
			});
			const refused = yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
			const report = JSON.parse(refused.stdout) as {
				diagnostics: ReadonlyArray<{ code: string; message: string; file: string }>;
			};
			const found = report.diagnostics.filter((d) => d.code === "profile-unloadable");
			assert.strictEqual(found.length, 1, refused.stdout);
			assert.include(found[0]?.message ?? "", "can only be named by a project's config");
			assert.strictEqual(found[0]?.file, xdgConfig);
			assert.isFalse(yield* Effect.promise(() => exists(marker)), "the repository's module was imported");

			// Control: the same module named by the project's own config does run, so the marker can appear.
			yield* Effect.promise(async () => {
				await rm(xdgConfig);
				await write(
					join(sandbox.cwd, "okfit.toml"),
					'[profiles]\nallow_code = true\n\n[bundle.profile]\npath = "prof"\n',
				);
			});
			yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
			assert.strictEqual(yield* Effect.promise(() => readFile(marker, "utf8")), "ran");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});

describe("a config found in a directory above the working directory, through the built bin", () => {
	const exists = (path: string): Promise<boolean> =>
		stat(path).then(
			() => true,
			() => false,
		);

	it.effect("holds the code of a profile it names unless a repository holds both", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			const marker = join(sandbox.cwd, "marker.txt");
			const work = join(sandbox.cwd, "work");
			yield* Effect.promise(async () => {
				// The project lives in `cwd`; the user stands in `cwd/work`, which has no config of its own.
				await seed(sandbox.cwd);
				await mkdir(work, { recursive: true });
				await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
				await write(
					join(sandbox.cwd, "prof", "checks.js"),
					`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport default () => ({ checks: [] });\n`,
				);
			});
			const held = yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], { ...sandbox, cwd: work });
			const report = JSON.parse(held.stdout) as { diagnostics: ReadonlyArray<{ code: string; message: string }> };
			const skipped = report.diagnostics.filter((d) => d.code === "profile-code-skipped");
			assert.strictEqual(skipped.length, 1, held.stdout);
			assert.include(skipped[0]?.message ?? "", "no git repository holds the working directory");
			assert.isFalse(yield* Effect.promise(() => exists(marker)), "the ancestor's module was imported");

			// Control 1: standing in the config's own directory, the module runs, so the marker can appear.
			yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
			assert.strictEqual(yield* Effect.promise(() => readFile(marker, "utf8")), "ran");

			// Control 2: with a repository holding both the config and the working directory, the module runs from below.
			yield* Effect.promise(async () => {
				await rm(marker);
				await mkdir(join(sandbox.cwd, ".git"), { recursive: true });
				await write(join(sandbox.cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
			});
			yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], { ...sandbox, cwd: work });
			assert.strictEqual(yield* Effect.promise(() => readFile(marker, "utf8")), "ran");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});

describe("the switch for profile code, through the built bin", () => {
	const exists = (path: string): Promise<boolean> =>
		stat(path).then(
			() => true,
			() => false,
		);

	it.effect(
		"allow_code = false in the local file keeps the module out, and context lists the check as disallowed",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				const marker = join(sandbox.cwd, "marker.txt");
				yield* Effect.promise(async () => {
					await seed(sandbox.cwd);
					await write(
						join(sandbox.cwd, "okfit.toml"),
						'[bundle.profile]\npath = "prof"\n\n[profiles]\nallow_code = true\n',
					);
					await write(join(sandbox.cwd, "okfit.local.toml"), "[profiles]\nallow_code = false\n");
					await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
					await write(
						join(sandbox.cwd, "prof", "checks.js"),
						`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport default () => ({ checks: [] });\n`,
					);
				});
				const context = yield* runOkfit(["context", "--format", "json"], sandbox);
				assert.strictEqual(context.exitCode, 0, context.stderr);
				const envelope = JSON.parse(context.stdout) as {
					profile_source: Source;
					checks: ReadonlyArray<{ id: string; status: string }>;
				};
				assert.strictEqual(envelope.profile_source.code_state, "disallowed");
				assert.strictEqual(envelope.checks.find((c) => c.id === "recipes/photos")?.status, "profile-code-disallowed");
				const validated = yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
				const report = JSON.parse(validated.stdout) as {
					diagnostics: ReadonlyArray<{ code: string; severity: string; file: string }>;
				};
				const skipped = report.diagnostics.filter((d) => d.code === "profile-code-skipped");
				assert.strictEqual(skipped.length, 1, validated.stdout);
				assert.strictEqual(skipped[0]?.severity, "info");
				assert.notInclude(
					report.diagnostics.map((d) => d.code),
					"recipes/missing-photo",
				);
				assert.isFalse(yield* Effect.promise(() => exists(marker)), "the module was imported");

				// Control: without the local file the module runs, so the marker can appear.
				yield* Effect.promise(() => rm(join(sandbox.cwd, "okfit.local.toml")));
				yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
				assert.strictEqual(yield* Effect.promise(() => readFile(marker, "utf8")), "ran");
			}).pipe(Effect.provide(NodeServices.layer)),
	);
	it.effect(
		"a user-level allow_code = false holds the module under --config too, and the control without it runs the module",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				const marker = join(sandbox.cwd, "marker.txt");
				const xdgConfig = join(sandbox.env.XDG_CONFIG_HOME ?? "", "okfit", "config.toml");
				yield* Effect.promise(async () => {
					await seed(sandbox.cwd);
					await write(xdgConfig, "[profiles]\nallow_code = false\n");
					await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
					await write(
						join(sandbox.cwd, "prof", "checks.js"),
						`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport default () => ({ checks: [] });\n`,
					);
				});
				const explicit = ["--config", join(sandbox.cwd, "okfit.toml")];
				const refused = yield* runOkfit(["validate", ...explicit, "--format", "json", "--skip-provenance"], sandbox);
				const report = JSON.parse(refused.stdout) as {
					diagnostics: ReadonlyArray<{ code: string; message: string }>;
				};
				const skipped = report.diagnostics.filter((d) => d.code === "profile-code-skipped");
				assert.strictEqual(skipped.length, 1, refused.stdout);
				assert.include(skipped[0]?.message ?? "", "user-level config");
				assert.isFalse(
					yield* Effect.promise(() => exists(marker)),
					"--config ran the module the user's config forbade",
				);

				// Control: with no refusal the same command runs the module, so the marker can appear.
				yield* Effect.promise(() => rm(xdgConfig));
				yield* runOkfit(["validate", ...explicit, "--format", "json", "--skip-provenance"], sandbox);
				assert.strictEqual(yield* Effect.promise(() => readFile(marker, "utf8")), "ran");
			}).pipe(Effect.provide(NodeServices.layer)),
	);
	it.effect(
		"--no-local does not undo a local allow_code = false, and a control without the local file runs the module",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				const marker = join(sandbox.cwd, "marker.txt");
				yield* Effect.promise(async () => {
					await seed(sandbox.cwd);
					await write(join(sandbox.cwd, "okfit.local.toml"), "[profiles]\nallow_code = false\n");
					await cp(join(RECIPES, "okfit-profile.toml"), join(sandbox.cwd, "prof", "okfit-profile.toml"));
					await write(
						join(sandbox.cwd, "prof", "checks.js"),
						`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport default () => ({ checks: [] });\n`,
					);
				});
				const refused = yield* runOkfit(["lint", "--no-local", "--format", "json", "--skip-provenance"], sandbox);
				assert.notStrictEqual(refused.exitCode, 3, refused.stderr);
				assert.isFalse(yield* Effect.promise(() => exists(marker)), "--no-local ran the module the local file forbade");

				// Control: with no local file the same command runs the module, so the marker can appear.
				yield* Effect.promise(() => rm(join(sandbox.cwd, "okfit.local.toml")));
				yield* runOkfit(["lint", "--no-local", "--format", "json", "--skip-provenance"], sandbox);
				assert.strictEqual(yield* Effect.promise(() => readFile(marker, "utf8")), "ran");
			}).pipe(Effect.provide(NodeServices.layer)),
	);
});
