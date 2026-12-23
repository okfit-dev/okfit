/**
 * @module-tag e2e
 */

// The end-to-end scenario of multi-bundle slice 1: a project with its own `[bundle]`, a checkout whose root config
// discovers two bundles, and a local file adding a third. Spawns the built bin; each run builds its own temp copy.

import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo } from "./utils/repo.js";
import { note, setProject, withoutSetKeys } from "./utils/set.js";

interface Report {
	readonly exit_code: number;
	readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string; readonly concepts: number }>;
	readonly diagnostics: ReadonlyArray<{
		readonly code: string;
		readonly severity: string;
		readonly file: string;
		readonly message: string;
		readonly bundle?: string;
	}>;
}

/** The scenario, with a warning in kit's own content (a broken link) so "the same findings" has something to compare. */
const seed = { ...setProject(), "bundles/shared/kit/x.md": note("", "See [nothing](./missing.md).\n") };

const scenario = Effect.gen(function* () {
	const sandbox = yield* Effect.promise(() => makeSandbox());
	yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
	return sandbox;
}).pipe(Effect.provide(TestPlatform));

const validateJson = (cwd: string, env: Record<string, string>, args: ReadonlyArray<string> = []) =>
	Effect.gen(function* () {
		const result = yield* runOkfit(["validate", "--format", "json", ...args], { cwd, env });
		return { result, report: JSON.parse(result.stdout) as Report };
	}).pipe(Effect.provide(TestPlatform));

describe("the bundle set, end to end", () => {
	it.effect("validates the own bundle, both checkout bundles and the local one, and a kit: reference resolves", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			const { result, report } = yield* validateJson(sandbox.cwd, sandbox.env);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.deepStrictEqual(
				report.bundles.map((b) => [b.name, b.state, b.concepts]),
				[
					["okf", "present", 1],
					["private", "present", 1],
					["kit", "present", 1],
					["patterns", "present", 1],
				],
			);
			// the reference from okf/idea.md into kit resolved: nothing about it, in any bundle
			assert.deepStrictEqual(
				report.diagnostics.filter((d) => d.code.startsWith("reference-")),
				[],
			);
			// control: the same reference to a root nobody declared is reported, so the empty list above means "resolved"
			const other = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(other.cwd, { ...seed, "okf/idea.md": note("resource: zz:x.md\n") }));
			const bad = yield* validateJson(other.cwd, other.env);
			assert.include(
				bad.report.diagnostics.map((d) => d.code),
				"reference-undeclared",
			);
		}),
	);

	it.effect("deleting the checkout turns the reference into one reference-not-mounted info and exit 0", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			yield* Effect.promise(() => rm(join(sandbox.cwd, "bundles", "shared"), { recursive: true }));
			const { result, report } = yield* validateJson(sandbox.cwd, sandbox.env);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const notMounted = report.diagnostics.filter((d) => d.code === "reference-not-mounted");
			assert.strictEqual(notMounted.length, 1);
			assert.strictEqual(notMounted[0]?.severity, "info");
			assert.strictEqual(notMounted[0]?.bundle, "okf");
			assert.strictEqual(notMounted[0]?.file, "idea.md");
			assert.deepStrictEqual(
				report.bundles.map((b) => b.name),
				["okf", "private"],
			);
		}),
	);

	it.effect("from inside shared/kit the bundle validates alone, with the same findings for its own content", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			const inSet = yield* validateJson(sandbox.cwd, sandbox.env, ["--bundle", "kit"]);
			const kitDir = join(sandbox.cwd, "bundles", "shared", "kit");
			const alone = yield* validateJson(kitDir, sandbox.env);
			assert.deepStrictEqual(
				alone.report.bundles.map((b) => b.name),
				["kit"],
			);
			const own = inSet.report.diagnostics.filter((d) => d.bundle === "kit");
			assert.isAbove(own.length, 0, "the scenario has a finding to compare");
			assert.deepStrictEqual(withoutSetKeys(alone.report.diagnostics), withoutSetKeys(own));
			assert.strictEqual(alone.result.exitCode, inSet.result.exitCode);
		}),
	);

	it.effect("at the checkout's root both of its bundles validate, and no bundle of its own is loaded", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			const root = join(sandbox.cwd, "bundles", "shared");
			const { result, report } = yield* validateJson(root, sandbox.env);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.deepStrictEqual(
				report.bundles.map((b) => b.name),
				["kit", "patterns"],
			);
		}),
	);

	it.effect("a root inside a declared checkout gets one stderr note, and the same stdout and exit code", () =>
		Effect.gen(function* () {
			const { cwd, env } = yield* scenario;
			// `stale --format json` prints the time it ran at.
			const sandbox = { cwd, env: { ...env, OKFIT_NOW: "2026-09-02T00:00:00.000Z" } };
			const expected =
				'note: bundles/shared/kit lies inside checkout "shared", declared by okfit.toml; okfit treats it as its own project\n';
			const args = ["--root", "bundles/shared/kit"];
			const commands = [["validate"], ["validate", "--format", "json"], ["stale"], ["stale", "--format", "json"]];
			const inside: Array<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> = [];
			for (const command of commands) {
				const run = yield* runOkfit([...command, ...args], sandbox).pipe(Effect.provide(TestPlatform));
				// The note comes first, once; what follows is the command's own stderr (`validate`'s text summary).
				assert.isTrue(run.stderr.startsWith(expected), `${command.join(" ")}: ${run.stderr}`);
				inside.push({ stdout: run.stdout, stderr: run.stderr.slice(expected.length), exitCode: run.exitCode });
			}
			// The same tree with nothing declaring the checkout: no note, and nothing else differs.
			yield* Effect.promise(async () => {
				await rm(join(sandbox.cwd, "okfit.toml"));
				await rm(join(sandbox.cwd, "okfit.local.toml"));
			});
			for (const [index, command] of commands.entries()) {
				const run = yield* runOkfit([...command, ...args], sandbox).pipe(Effect.provide(TestPlatform));
				assert.deepStrictEqual(
					{ stdout: run.stdout, stderr: run.stderr, exitCode: run.exitCode },
					inside[index],
					command.join(" "),
				);
			}
		}),
	);

	it.effect(
		"the declaring project itself gets no note, and --no-local leaves out a checkout only the local file declares",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* scenario;
				const own = yield* runOkfit(["validate"], sandbox).pipe(Effect.provide(TestPlatform));
				assert.notInclude(own.stderr, "lies inside checkout");
				yield* Effect.promise(async () => {
					await rename(join(sandbox.cwd, "okfit.toml"), join(sandbox.cwd, "okfit.local.toml"));
				});
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, { "okfit.toml": 'repo = "acme/app"\n' }));
				const args = ["validate", "--root", "bundles/shared/kit"];
				const local = yield* runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform));
				assert.include(local.stderr, "declared by okfit.local.toml");
				const without = yield* runOkfit([...args, "--no-local"], sandbox).pipe(Effect.provide(TestPlatform));
				assert.notInclude(without.stderr, "lies inside checkout");
			}),
	);

	it.effect("from inside the checkout the note names the root as . and the config by its absolute path", () =>
		Effect.gen(function* () {
			const { cwd, env } = yield* scenario;
			const run = yield* runOkfit(["bundles"], { cwd: join(cwd, "bundles", "shared", "kit"), env }).pipe(
				Effect.provide(TestPlatform),
			);
			assert.strictEqual(
				run.stderr,
				`note: . lies inside checkout "shared", declared by ${join(cwd, "okfit.toml")}; okfit treats it as its own project\n`,
			);
		}),
	);

	it.effect("context reports the checkout around the project, in JSON and in text, and only there", () =>
		Effect.gen(function* () {
			const { cwd, env } = yield* scenario;
			const at = (dir: string, ...args: ReadonlyArray<string>) =>
				runOkfit(["context", ...args], { cwd: dir, env }).pipe(Effect.provide(TestPlatform));
			const kit = join(cwd, "bundles", "shared", "kit");
			const inside = JSON.parse((yield* at(kit, "--format", "json")).stdout);
			assert.deepStrictEqual(inside.enclosing_checkout, {
				name: "shared",
				path: join(cwd, "bundles", "shared"),
				access: "read-write",
				config: join(cwd, "okfit.toml"),
				read_only: [],
				own_config: true,
				sources: [join(cwd, "okfit.toml"), join(cwd, "okfit.local.toml")],
			});
			const line = `inside checkout: shared  read-write  (declared in ${join(cwd, "okfit.toml")})`;
			assert.include((yield* at(kit)).stdout.split("\n"), line);
			assert.notProperty(JSON.parse((yield* at(cwd, "--format", "json")).stdout), "enclosing_checkout");
			assert.notInclude((yield* at(cwd)).stdout, "inside checkout:");
		}),
	);

	it.effect("every command that reads prints the note once", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			for (const command of [
				["validate"],
				["lint"],
				["context"],
				["graph"],
				["query", "list"],
				["query", "get", "x"],
				["query", "neighbors", "x"],
				["stale"],
				["bundles"],
			]) {
				const run = yield* runOkfit([...command, "--root", "bundles/shared/kit"], sandbox).pipe(
					Effect.provide(TestPlatform),
				);
				assert.strictEqual(run.exitCode, 0, `${command.join(" ")}: ${run.stderr}`);
				assert.strictEqual(run.stderr.split("lies inside checkout").length, 2, command.join(" "));
			}
		}),
	);

	it.effect("every command that writes prints the note once, first", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			// `sync` reads git history, so the project is a committed repository.
			yield* Effect.promise(() => initRepo(sandbox.cwd, sandbox.env));
			yield* Effect.promise(() =>
				commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env),
			);
			const add = ["bundles", "add", "acme/other", "--url", join(sandbox.cwd, "no-such-repository")];
			// The exit code pins how far each command got. Refused: `new` (the bundle declares no type) and `trust` (code is
			// off). `bundles add` runs at the checkout's root, and with a mount resolves three times (its URL names nothing: a row, exit 0).
			const commands: ReadonlyArray<readonly [ReadonlyArray<string>, number]> = [
				[["sync", "--dry-run"], 0],
				[["mv", "x", "y", "--dry-run"], 0],
				[["new", "Note", "--dry-run"], 64],
				[["verify", "x", "--dry-run"], 0],
				[["trust", "--yes"], 64],
				[["untrust"], 0],
				[["bundles", "mount"], 0],
				[["bundles", "update"], 0],
				[["bundles", "settle"], 0],
				[["bundles", "submit", "--topic", "t", "--title", "feat: t", "--check"], 0],
				[[...add, "--name", "one", "--local", "--no-mount"], 0],
				[[...add, "--name", "two", "--local"], 0],
			];
			for (const [command, exitCode] of commands) {
				const root = command[1] === "add" ? "bundles/shared" : "bundles/shared/kit";
				const run = yield* runOkfit([...command, "--root", root], sandbox).pipe(Effect.provide(TestPlatform));
				assert.strictEqual(run.exitCode, exitCode, `${command.join(" ")}: ${run.stderr}`);
				assert.isTrue(run.stderr.startsWith(`note: ${root} lies inside checkout`), command.join(" "));
				assert.strictEqual(run.stderr.split("lies inside checkout").length, 2, command.join(" "));
			}
		}),
	);

	it.effect(
		"a write into a checkout declared read-only is refused from the project, and noted from a root inside it",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject({ sharedAccess: "read" })));
				const refused = yield* runOkfit(["mv", "x", "y", "--bundle", "kit"], sandbox).pipe(
					Effect.provide(TestPlatform),
				);
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				const moved = yield* runOkfit(["mv", "x", "d/y", "--root", "bundles/shared/kit"], sandbox).pipe(
					Effect.provide(TestPlatform),
				);
				assert.strictEqual(moved.exitCode, 0, moved.stderr);
				assert.include(moved.stderr, 'note: bundles/shared/kit lies inside checkout "shared", declared by okfit.toml');
			}),
	);

	it.effect("a command that fails still prints the note once, first", () =>
		Effect.gen(function* () {
			const sandbox = yield* scenario;
			const run = yield* runOkfit(["validate", "--root", "bundles/shared/kit", "--bundle", "nope"], sandbox).pipe(
				Effect.provide(TestPlatform),
			);
			assert.strictEqual(run.exitCode, 64);
			assert.isTrue(run.stderr.startsWith("note: bundles/shared/kit lies inside checkout"), run.stderr);
			assert.strictEqual(run.stderr.split("lies inside checkout").length, 2);
		}),
	);
});
