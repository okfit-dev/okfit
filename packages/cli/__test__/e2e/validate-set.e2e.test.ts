/**
 * @module-tag e2e
 */

// `okfit validate` over a bundle set (multi-bundle slice 1, task 10). Spawns the built bin over the shared
// scenario of `utils/set.ts`: the project's own `okf`, a checkout `shared` holding `kit` and `patterns`, and
// `private`, declared only in `okfit.local.toml`.

import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HOSTILE, isCleanLine } from "../utils/picker.js";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo, stage } from "./utils/repo.js";
import { OWN_CONFIG, note, setProject, tomlEscaped } from "./utils/set.js";

interface Envelope {
	readonly exit_code: number;
	readonly root: string;
	readonly bundles: ReadonlyArray<{
		readonly name: string;
		readonly path: string;
		readonly access: string;
		readonly state: string;
		readonly declared_in: string;
		readonly concepts: number;
	}>;
	readonly config_sources: ReadonlyArray<{ readonly path: string; readonly tier: string }>;
	readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly bundle?: string; readonly file: string }>;
	readonly summary: { readonly concepts: number };
}

/** The scenario with a lint error in `patterns` (a broken link at error severity) and a conformance error in `kit`. */
const failing = {
	...setProject(),
	"bundles/shared/patterns/okfit.toml": `${OWN_CONFIG}\n[lint]\nbroken_links = "error"\n`,
	"bundles/shared/patterns/a.md": note("", "See [nothing](./missing.md).\n"),
};

/** The scenario with every bundle's index declaring OKF 0.2, so `--target 0.3 --fix` has one fix to make in each. */
const v02Set = (options?: Parameters<typeof setProject>[0]) => ({
	...setProject(options),
	"okf/index.md": V02_INDEX,
	"private/index.md": V02_INDEX,
	"bundles/shared/kit/index.md": V02_INDEX,
	"bundles/shared/patterns/index.md": V02_INDEX,
});

/** The preload that logs every file a run opens; see `utils/openObserver.mjs`. */
const OPEN_OBSERVER = new URL("./utils/openObserver.mjs", import.meta.url).href;

const V02_INDEX = '---\nokf_version: "0.2"\n---\n\n# Index\n';

const read = (sandbox: Sandbox, path: string) => Effect.promise(() => readFile(join(sandbox.cwd, path), "utf8"));

const inSandbox = (seed: Record<string, string>, args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
		const result = yield* runOkfit(args, sandbox);
		return { sandbox, result };
	}).pipe(Effect.provide(TestPlatform));

describe("okfit validate over a bundle set", () => {
	it.effect("prints a heading per bundle and exits with the worst code", () =>
		Effect.gen(function* () {
			// control: the patterns bundle alone fails with the lint tier
			const alone = yield* inSandbox(failing, ["validate", "--bundle", "patterns"]);
			assert.strictEqual(alone.result.exitCode, 1, alone.result.stderr);

			// a conformance error in kit makes the worst code 2
			const seed = { ...failing, "bundles/shared/kit/x.md": "---\ntype: Note\n" };
			const { result } = yield* inSandbox(seed, ["validate"]);
			assert.strictEqual(result.exitCode, 2, result.stderr);
			for (const heading of [
				"bundle okf (okf)",
				"bundle private (private)",
				"bundle kit (bundles/shared/kit)",
				"bundle patterns (bundles/shared/patterns)",
			]) {
				assert.include(result.stdout, heading);
			}
			// each bundle's findings sit under its own heading, in the run's order
			const kit = result.stdout.indexOf("bundle kit");
			const patterns = result.stdout.indexOf("bundle patterns");
			assert.isAbove(patterns, kit);
			assert.include(result.stdout.slice(kit, patterns), "x.md");
			assert.include(result.stdout.slice(patterns), "broken-link");
			// one summary line per bundle that ran
			assert.strictEqual(result.stderr.split("\n").filter((l) => l.includes("concepts (")).length, 4);
			// Each count line names its bundle by the path its heading gives.
			const pathsOf = (text: string, line: RegExp) => [...text.matchAll(line)].map(([, path]) => path).sort();
			assert.deepStrictEqual(
				pathsOf(result.stderr, /concepts \((.+)\)$/gm),
				pathsOf(result.stdout, /^bundle \S+ \(([^)]+)\)$/gm),
			);
		}),
	);

	it.effect("--format json names the bundle on every diagnostic and lists bundles and config_sources", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(failing, ["validate", "--format", "json"]);
			assert.strictEqual(result.exitCode, 1, result.stderr);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.deepStrictEqual(
				envelope.bundles.map((b) => [b.name, b.path, b.state, b.declared_in, b.access]),
				[
					["okf", "okf", "present", "project", "read-write"],
					["private", "private", "present", "local", "read-write"],
					["kit", "bundles/shared/kit", "present", "project", "read-write"],
					["patterns", "bundles/shared/patterns", "present", "project", "read-write"],
				],
			);
			assert.deepStrictEqual(
				envelope.config_sources.map((s) => [s.path, s.tier]),
				[
					[join(sandbox.cwd, "okfit.toml"), "project"],
					[join(sandbox.cwd, "okfit.local.toml"), "local"],
				],
			);
			assert.isAbove(envelope.diagnostics.length, 0);
			for (const d of envelope.diagnostics) assert.isString(d.bundle, `${d.code} names its bundle`);
			assert.deepStrictEqual([...new Set(envelope.diagnostics.map((d) => d.bundle))], ["patterns"]);
			assert.strictEqual(
				envelope.summary.concepts,
				envelope.bundles.reduce((n, b) => n + b.concepts, 0),
			);
		}),
	);

	// A run loads the bundles it validates and the present ones their declared references point into, and no others, so a
	// named bundle with no references is validated alone, whatever another present bundle is.
	it.effect.skipIf(process.getuid?.() === 0)(
		"--bundle <name> validates a bundle with no references though another present bundle cannot be read",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
				const unreadable = join(sandbox.cwd, "bundles", "shared", "kit", "index.md");
				yield* Effect.promise(() => chmod(unreadable, 0o000));
				yield* Effect.gen(function* () {
					const named = yield* runOkfit(["validate", "--bundle", "patterns", "--format", "json"], sandbox);
					assert.strictEqual(named.exitCode, 0, named.stderr);
					const envelope = JSON.parse(named.stdout) as Envelope;
					assert.deepStrictEqual(
						envelope.bundles.map((b) => b.name),
						["patterns"],
					);
					assert.deepStrictEqual(envelope.diagnostics, []);

					// Control: `okf` declares a reference to `kit`, so it needs `kit` loaded and fails when it cannot be read.
					const referencing = yield* runOkfit(["validate", "--bundle", "okf"], sandbox);
					assert.strictEqual(referencing.exitCode, 3, referencing.stderr);
					assert.include(referencing.stderr, "kit");
					// Control: the run over every bundle reads `kit` itself and fails the same way.
					const all = yield* runOkfit(["validate"], sandbox);
					assert.strictEqual(all.exitCode, 3, all.stderr);
				}).pipe(Effect.ensuring(Effect.promise(() => chmod(unreadable, 0o644))));
				// Control: the read permission is what fails them. Restored, the run that needs `kit` succeeds.
				const restored = yield* runOkfit(["validate", "--bundle", "okf"], sandbox);
				assert.strictEqual(restored.exitCode, 0, restored.stderr);
			}).pipe(Effect.provide(TestPlatform)),
	);

	// `okf` references `kit` and nothing else, so `patterns` is no part of the run (#622).
	it.effect.skipIf(process.getuid?.() === 0)(
		"validate and lint both ignore an unreadable bundle the named one does not reference, and both fail on one it does",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
				const index = (bundle: string) => join(sandbox.cwd, "bundles", "shared", bundle, "index.md");
				const exitCodes = (bundle: string, args: ReadonlyArray<string>) =>
					Effect.gen(function* () {
						yield* Effect.promise(() => chmod(index(bundle), 0o000));
						const codes: Array<number> = [];
						for (const command of ["validate", "lint"]) {
							codes.push((yield* runOkfit([command, ...args, "--format", "json"], sandbox)).exitCode);
						}
						return codes;
					}).pipe(Effect.ensuring(Effect.promise(() => chmod(index(bundle), 0o644))));
				assert.deepStrictEqual(yield* exitCodes("patterns", ["--bundle", "okf"]), [0, 0]);
				assert.deepStrictEqual(yield* exitCodes("kit", ["--bundle", "okf"]), [3, 3]);
				// Control: over every bundle, `patterns` is selected.
				assert.deepStrictEqual(yield* exitCodes("patterns", []), [3, 3]);
			}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--bundle kit reports only kit", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(failing, ["validate", "--bundle", "kit", "--format", "json"]);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.deepStrictEqual(
				envelope.bundles.map((b) => b.name),
				["kit"],
			);
			// patterns' lint error is not in the run, so kit's run is clean
			assert.strictEqual(result.exitCode, 0);
			assert.deepStrictEqual(envelope.diagnostics, []);
			// one bundle in the run: the envelope's root is that bundle's, as for a single-bundle project
			assert.strictEqual(envelope.root, join(sandbox.cwd, "bundles", "shared", "kit"));
		}),
	);

	it.effect("--bundle nope is a refused request naming the declared bundles, in text and in json", () =>
		Effect.gen(function* () {
			const text = yield* inSandbox(setProject(), ["validate", "--bundle", "nope"]);
			assert.strictEqual(text.result.exitCode, 64);
			assert.include(text.result.stderr, 'unknown bundle "nope"; declared: okf, private, kit, patterns');
			assert.strictEqual(text.result.stdout, "");

			const json = yield* inSandbox(setProject(), ["validate", "--bundle", "nope", "--format", "json"]);
			assert.strictEqual(json.result.exitCode, 64);
			const envelope = JSON.parse(json.result.stdout) as {
				readonly exit_code: number;
				readonly error: { readonly tag: string; readonly message: string };
			};
			assert.strictEqual(envelope.exit_code, 64);
			assert.strictEqual(envelope.error.tag, "UnknownBundleError");
			assert.include(envelope.error.message, "declared: okf, private, kit, patterns");
		}),
	);

	it.effect("a not-mounted bundle is one line and exit 0", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
			yield* Effect.promise(() => rm(join(sandbox.cwd, "private"), { recursive: true }));
			const result = yield* runOkfit(["validate"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const lines = result.stdout.split("\n").filter((l) => l.includes("private"));
			assert.deepStrictEqual(lines, ["bundle private (private): not mounted: nothing is at its path"]);
			// nothing else is reported about it, and the others still ran
			assert.include(result.stdout, "bundle kit (bundles/shared/kit)");

			const named = yield* runOkfit(["validate", "--bundle", "private"], sandbox);
			assert.strictEqual(named.exitCode, 0);
			assert.strictEqual(named.stdout, "bundle private (private): not mounted: nothing is at its path\n");

			const json = yield* runOkfit(["validate", "--bundle", "private", "--format", "json"], sandbox);
			const envelope = JSON.parse(json.stdout) as Envelope;
			assert.deepStrictEqual(
				envelope.bundles.map((b) => [b.name, b.state, b.concepts]),
				[["private", "not-mounted", 0]],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--fix without --bundle fixes every writable bundle", () =>
		Effect.gen(function* () {
			const fix = yield* inSandbox(v02Set(), ["validate", "--target", "0.3", "--fix"]);
			assert.strictEqual(fix.result.exitCode, 0, fix.result.stderr);
			for (const root of ["okf", "private", "bundles/shared/kit", "bundles/shared/patterns"]) {
				assert.notInclude(yield* read(fix.sandbox, `${root}/index.md`), '"0.2"', `${root} was fixed`);
			}
		}),
	);

	it.effect("--no-local drops a bundle declared only in the local file", () =>
		Effect.gen(function* () {
			const withLocal = yield* inSandbox(setProject(), ["validate", "--format", "json"]);
			const kept = JSON.parse(withLocal.result.stdout) as Envelope;
			assert.include(
				kept.bundles.map((b) => b.name),
				"private",
			);
			const without = yield* inSandbox(setProject(), ["validate", "--no-local", "--format", "json"]);
			const dropped = JSON.parse(without.result.stdout) as Envelope;
			assert.deepStrictEqual(
				dropped.bundles.map((b) => b.name),
				["okf", "kit", "patterns"],
			);
			assert.deepStrictEqual(
				dropped.config_sources.map((s) => s.tier),
				["project"],
			);
		}),
	);

	it.effect("--verbose names every config source and its tier on stderr", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(setProject(), ["validate", "--verbose"]);
			assert.include(result.stderr, `config project ${join(sandbox.cwd, "okfit.toml")}`);
			assert.include(result.stderr, `config local ${join(sandbox.cwd, "okfit.local.toml")}`);
			const quiet = yield* inSandbox(setProject(), ["validate"]);
			assert.notInclude(quiet.result.stderr, "config project");
		}),
	);

	it.effect("a tracked local file warns config-local-tracked, and --skip-provenance skips the check", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			const { "okfit.local.toml": local = "", ...committed } = setProject();
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, committed));
			yield* Effect.promise(async () => {
				await initRepo(sandbox.cwd, sandbox.env);
				await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
			});
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, { "okfit.local.toml": local }));
			// control: committed without the local file, nothing is flagged
			const untracked = yield* runOkfit(["validate", "--format", "json"], sandbox);
			assert.notInclude(
				(JSON.parse(untracked.stdout) as Envelope).diagnostics.map((d) => d.code),
				"config-local-tracked",
			);
			yield* Effect.promise(async () => {
				await stage(sandbox.cwd, ["okfit.local.toml"], sandbox.env);
			});
			const tracked = yield* runOkfit(["validate", "--format", "json"], sandbox);
			const found = (JSON.parse(tracked.stdout) as Envelope).diagnostics.filter(
				(d) => d.code === "config-local-tracked",
			);
			assert.strictEqual(found.length, 1);
			assert.isUndefined(found[0]?.bundle);
			assert.include(found[0]?.file ?? "", "okfit.local.toml");
			assert.strictEqual(tracked.exitCode, 0, "a warning never changes the exit code");
			const text = yield* runOkfit(["validate"], sandbox);
			assert.include(text.stdout, "config-local-tracked");
			const skipped = yield* runOkfit(["validate", "--skip-provenance", "--format", "json"], sandbox);
			assert.notInclude(
				(JSON.parse(skipped.stdout) as Envelope).diagnostics.map((d) => d.code),
				"config-local-tracked",
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a positional target no bundle holds is today's error; one a bundle holds scopes the run", () =>
		Effect.gen(function* () {
			const missing = yield* inSandbox(failing, ["validate", "nothing-here.md"]);
			assert.strictEqual(missing.result.exitCode, 64);
			const scoped = yield* inSandbox(failing, ["validate", "--format", "json", "a.md"]);
			const envelope = JSON.parse(scoped.result.stdout) as Envelope;
			assert.isAbove(envelope.diagnostics.length, 0);
			for (const d of envelope.diagnostics) {
				assert.strictEqual(d.bundle, "patterns");
				assert.strictEqual(d.file, "a.md");
			}
		}),
	);
	it.effect(
		"a finding of the set itself prints under a project heading before the bundles and counts toward the exit code",
		() =>
			Effect.gen(function* () {
				const seed = { ...setProject(), "bundles/shared/Bad/okfit.toml": OWN_CONFIG };
				const { result } = yield* inSandbox(seed, ["validate"]);
				assert.strictEqual(result.exitCode, 1, result.stderr);
				assert.isTrue(result.stdout.startsWith("project (.)\n"), result.stdout);
				assert.isBelow(result.stdout.indexOf("bundle-config-invalid"), result.stdout.indexOf("bundle okf (okf)"));
				const json = yield* inSandbox(seed, ["validate", "--format", "json"]);
				const found = (JSON.parse(json.result.stdout) as Envelope).diagnostics.filter(
					(d) => d.code === "bundle-config-invalid",
				);
				assert.strictEqual(found.length, 1);
				assert.isUndefined(found[0]?.bundle);
				// naming a bundle asks about that bundle only, so the set's own finding is not part of it
				const named = yield* inSandbox(seed, ["validate", "--bundle", "kit"]);
				assert.strictEqual(named.result.exitCode, 0, named.result.stderr);
			}),
	);

	it.effect("a public file that names a private concept is reported without what it named, in text and JSON", () =>
		Effect.gen(function* () {
			const base = setProject();
			const secret = "merger-plan";
			const seed = {
				...base,
				"okfit.toml": `${base["okfit.toml"]}private = true\n`,
				"okfit.local.toml": `${base["okfit.local.toml"]}private = true\n`,
				[`bundles/shared/kit/${secret}.md`]: note(),
				[`private/${secret}-two.md`]: note(),
				"README.md": `# App\n\nSee [the ${secret}](bundles/shared/kit/${secret}.md).\n`,
				"docs/CLAUDE.md": `@../private/${secret}-two.md\n`,
			};
			const { sandbox, result } = yield* inSandbox(seed, ["validate", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const found = (
				JSON.parse(result.stdout) as {
					readonly diagnostics: ReadonlyArray<Record<string, unknown> & { readonly code: string }>;
				}
			).diagnostics.filter((d) => d.code === "private-concept-named");
			assert.deepStrictEqual(
				found.map((d) => [d.file, d.severity, "bundle" in d, "range" in d]),
				[
					["README.md", "warning", false, true],
					["docs/CLAUDE.md", "warning", false, true],
				],
			);
			for (const args of [["validate"], ["validate", "--verbose"], ["lint"], ["lint", "--format", "json"]]) {
				const run = yield* runOkfit(args, sandbox);
				assert.include(run.stdout, "private-concept-named", args.join(" "));
				assert.notInclude(run.stdout + run.stderr, secret, args.join(" "));
			}
			assert.notInclude(result.stdout + result.stderr, secret);
			// Asked about one bundle, or without the checks that ask git, the set's own finding is left out.
			for (const args of [
				["validate", "--bundle", "kit"],
				["validate", "--skip-provenance"],
			]) {
				const run = yield* runOkfit(args, sandbox);
				assert.notInclude(run.stdout, "private-concept-named", args.join(" "));
			}
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a target in the only bundle does not keep a finding of the set about a file of the same name", () =>
		Effect.gen(function* () {
			const seed = {
				"okfit.toml": '[bundles.kit]\npath = "kit"\nprivate = true\n',
				"kit/okfit.toml": '[bundle]\nprofile = "none"\n',
				"kit/README.md": note(),
				"kit/plan.md": note(),
				"README.md": "# App\n\n[plan](kit/plan.md)\n",
			};
			const { sandbox, result } = yield* inSandbox(seed, ["validate"]);
			assert.include(result.stdout, "private-concept-named");
			const targeted = yield* runOkfit(["validate", "kit/README.md"], sandbox);
			assert.strictEqual(targeted.exitCode, 0, targeted.stderr);
			assert.notInclude(targeted.stdout, "private-concept-named");
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("lint runs the same set but never reports conformance", () =>
		Effect.gen(function* () {
			const seed = { ...failing, "bundles/shared/kit/x.md": "---\ntype: Note\n" };
			const validate = yield* inSandbox(seed, ["validate"]);
			assert.strictEqual(validate.result.exitCode, 2);
			const lint = yield* inSandbox(seed, ["lint", "--format", "json"]);
			// patterns' lint error remains (1); kit's conformance error is not lint's to report
			assert.strictEqual(lint.result.exitCode, 1, lint.result.stderr);
			const envelope = JSON.parse(lint.result.stdout) as Envelope;
			assert.deepStrictEqual([...new Set(envelope.diagnostics.map((d) => d.bundle))], ["patterns"]);
			assert.deepStrictEqual(
				envelope.bundles.map((b) => b.name),
				["okf", "private", "kit", "patterns"],
			);
		}),
	);
	it.effect("lint --bundle X with a target of X opens each document it needs once", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
			const log = join(sandbox.cwd, "opened.log");
			for (const targets of [[], ["okf/idea.md"], ["idea"], ["idea", "okf/index.md"]]) {
				yield* Effect.promise(() => writeFile(log, ""));
				const run = yield* runOkfit(["lint", "--bundle", "okf", ...targets], {
					cwd: sandbox.cwd,
					env: { ...sandbox.env, OKFIT_TEST_OPEN_LOG: log },
					nodeArgs: ["--import", OPEN_OBSERVER],
				});
				assert.strictEqual(run.exitCode, 0, `${targets.join(" ")}: ${run.stderr}`);
				const opened = (yield* Effect.promise(() => readFile(log, "utf8")))
					.split("\n")
					.filter((path) => path.endsWith(".md"))
					.map((path) => path.split("/").slice(-2).join("/"))
					.sort();
				// `okf` references `kit`, so both are read; `patterns` and `private` are not.
				assert.deepStrictEqual(
					opened,
					["kit/index.md", "kit/x.md", "okf/idea.md", "okf/index.md"],
					`targets: ${targets.join(" ")}`,
				);
			}
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--bundle X with a target that lies in another declared bundle is a usage error naming all three", () =>
		Effect.gen(function* () {
			for (const args of [
				["validate", "--bundle", "patterns", "bundles/shared/kit/x.md"],
				["validate", "--bundle", "patterns", "x"],
				["lint", "--bundle", "patterns", "bundles/shared/kit/x.md"],
				["validate", "--bundle", "patterns", "--target", "0.3", "--fix", "bundles/shared/kit/x.md"],
			]) {
				const { result } = yield* inSandbox(setProject(), args);
				assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stderr}`);
				const target = args.at(-1) ?? "";
				assert.include(result.stderr, `--bundle patterns disagrees with ${target}, which lies in bundle kit`);
			}
			// control: the same target under the bundle that holds it is accepted
			const { result } = yield* inSandbox(setProject(), ["validate", "--bundle", "kit", "bundles/shared/kit/x.md"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			// and a target no bundle holds is still today's error
			const missing = yield* inSandbox(setProject(), ["validate", "--bundle", "patterns", "nothing-here.md"]);
			assert.strictEqual(missing.result.exitCode, 64);
			assert.notInclude(missing.result.stderr, "disagrees");
		}),
	);

	it.effect.skipIf(process.getuid?.() === 0)(
		"--bundle with targets ignores a bundle it does not need that cannot be read, and still names the bundle that holds one",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
				const index = (bundle: string) => join(sandbox.cwd, "bundles", "shared", bundle, "index.md");
				const run = (command: string, bundle: string, target: string) =>
					runOkfit([command, "--bundle", bundle, target], sandbox);
				yield* Effect.gen(function* () {
					yield* Effect.promise(() => chmod(index("patterns"), 0o000));
					for (const command of ["validate", "lint"]) {
						for (const target of ["okf/idea.md", "idea"]) {
							const held = yield* run(command, "okf", target);
							assert.strictEqual(held.exitCode, 0, `${command} ${target}: ${held.stderr}`);
						}
						const other = yield* run(command, "okf", "x");
						assert.strictEqual(other.exitCode, 64, other.stderr);
						assert.include(other.stderr, "--bundle okf disagrees with x, which lies in bundle kit");
						const missing = yield* run(command, "okf", "nothing-here.md");
						assert.strictEqual(missing.exitCode, 64, missing.stderr);
						assert.notInclude(missing.stderr, "disagrees");
						// Control: the named bundle itself must load, whatever the target: an id, a path in it, a path in another.
						for (const target of ["a", "bundles/shared/patterns/a.md", "okf/idea.md"]) {
							const unread = yield* run(command, "patterns", target);
							assert.strictEqual(unread.exitCode, 3, `${command} ${target}: ${unread.stderr}`);
							assert.include(unread.stderr, 'bundles/shared/patterns" could not be read');
						}
					}
				}).pipe(Effect.ensuring(Effect.promise(() => chmod(index("patterns"), 0o644))));
			}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect(
		"a not-mounted bundle never reaches stdout in --format json, for every command that reports (sync has its own test)",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
				yield* Effect.promise(() => rm(join(sandbox.cwd, "private"), { recursive: true }));
				for (const args of [["validate"], ["lint"], ["graph"], ["query", "list"], ["context"], ["stale"]]) {
					const result = yield* runOkfit([...args, "--format", "json"], sandbox).pipe(Effect.provide(TestPlatform));
					assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
					// one document: parsing the whole of stdout is the assertion
					const parsed = JSON.parse(result.stdout) as {
						readonly bundles?: ReadonlyArray<{ readonly name: string; readonly state: string }>;
					};
					const listed = parsed.bundles?.find((b) => b.name === "private");
					assert.strictEqual(listed?.state, "not-mounted", `${args.join(" ")} lists it as not mounted`);
				}
			}),
	);

	it.effect("a bundle with only info findings beside an unmounted one exits 0", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
			yield* Effect.promise(async () => {
				await rm(join(sandbox.cwd, "private"), { recursive: true });
				await rm(join(sandbox.cwd, "bundles", "shared"), { recursive: true });
			});
			const result = yield* runOkfit(["validate"], sandbox).pipe(Effect.provide(TestPlatform));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stdout, "reference-not-mounted");
			assert.include(result.stdout, "info");
			assert.include(result.stdout, "bundle private (private): not mounted");
		}),
	);
});

interface FixEnvelope extends Envelope {
	readonly fixes?: {
		readonly applied: ReadonlyArray<{
			readonly bundle?: string;
			readonly path: string;
			readonly fixes: ReadonlyArray<string>;
		}>;
		readonly refused: ReadonlyArray<{ readonly bundle?: string; readonly file: string }>;
		readonly drifts: ReadonlyArray<string>;
		readonly dry_run: boolean;
		readonly by_bundle?: ReadonlyArray<{
			readonly bundle: string;
			readonly applied: ReadonlyArray<{ readonly bundle?: string; readonly path: string }>;
			readonly dry_run: boolean;
			readonly failed?: {
				readonly message: string;
				readonly exit_code: number;
				readonly written: ReadonlyArray<string>;
			};
			readonly skipped?: string;
		}>;
	};
}

describe("okfit validate --fix over a bundle set", () => {
	it.effect("fixes every writable bundle, skips a read-only one with a note, and still validates it", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--target",
				"0.3",
				"--fix",
			]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			// okf and private are writable and fixed; kit and patterns are read-only and untouched
			assert.notInclude(yield* read(sandbox, "okf/index.md"), '"0.2"');
			assert.notInclude(yield* read(sandbox, "private/index.md"), '"0.2"');
			assert.include(yield* read(sandbox, "bundles/shared/kit/index.md"), '"0.2"');
			assert.include(yield* read(sandbox, "bundles/shared/patterns/index.md"), '"0.2"');
			// one note per skipped bundle, on stderr only
			assert.include(result.stderr, 'note: skipped bundle "kit": read-only (checkout "shared")');
			assert.include(result.stderr, 'note: skipped bundle "patterns": read-only (checkout "shared")');
			assert.notInclude(result.stdout, "skipped bundle");
			// the fixes are reported under the heading of the bundle they were made in, and only for the writable ones
			const okf = result.stdout.indexOf("bundle okf (okf)");
			const priv = result.stdout.indexOf("bundle private (private)");
			assert.isAbove(okf, -1);
			assert.include(result.stdout.slice(okf, priv), "Fixed 1 finding(s) in 1 file(s)");
			// the read-only bundles are still validated: their migration findings are reported
			const kit = result.stdout.indexOf("bundle kit (bundles/shared/kit)");
			assert.isAbove(kit, priv);
			assert.include(result.stdout.slice(kit), "okf-version-older");
			assert.strictEqual(result.stdout.match(/Fixed /gu)?.length, 2, result.stdout);
		}),
	);

	it.effect("--dry-run says what would change in each writable bundle and writes nothing", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(v02Set(), ["validate", "--target", "0.3", "--fix", "--dry-run"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(result.stdout.match(/Would fix 1 finding\(s\) in 1 file\(s\)/gu)?.length, 4, result.stdout);
			assert.include(yield* read(sandbox, "okf/index.md"), '"0.2"');
		}),
	);

	it.effect.skipIf(process.getuid?.() === 0)(
		"a bundle whose write fails is reported and the others are still fixed",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, v02Set()));
				const locked = join(sandbox.cwd, "bundles", "shared", "kit");
				yield* Effect.promise(() => chmod(locked, 0o555));
				const result = yield* runOkfit(["validate", "--target", "0.3", "--fix"], sandbox).pipe(
					Effect.ensuring(Effect.promise(() => chmod(locked, 0o755))),
				);
				assert.notStrictEqual(result.exitCode, 0, "the failed write sets the exit code");
				assert.strictEqual(result.exitCode, 3, result.stderr);
				assert.include(yield* read(sandbox, "bundles/shared/kit/index.md"), '"0.2"');
				for (const root of ["okf", "private", "bundles/shared/patterns"]) {
					assert.notInclude(yield* read(sandbox, `${root}/index.md`), '"0.2"', `${root} was still fixed`);
				}
				// the failure is stderr's, under the heading of its bundle; stdout holds only results
				assert.include(result.stderr, "bundle kit (bundles/shared/kit)");
				assert.notInclude(result.stdout, "bundle kit (bundles/shared/kit)\nFixed");
			}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a positional target narrows the fixes to its own bundle", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(v02Set(), [
				"validate",
				"--target",
				"0.3",
				"--fix",
				"bundles/shared/kit/index.md",
			]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.notInclude(yield* read(sandbox, "bundles/shared/kit/index.md"), '"0.2"');
			for (const root of ["okf", "private", "bundles/shared/patterns"]) {
				assert.include(yield* read(sandbox, `${root}/index.md`), '"0.2"', `${root} was not named`);
			}
			// a target no bundle holds is today's error, and nothing is written
			const missing = yield* inSandbox(v02Set(), ["validate", "--target", "0.3", "--fix", "nothing-here.md"]);
			assert.strictEqual(missing.result.exitCode, 64);
			assert.include(yield* read(missing.sandbox, "okf/index.md"), '"0.2"');
		}),
	);

	it.effect("--format json: by_bundle for several bundles, today's shape for one", () =>
		Effect.gen(function* () {
			const several = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--target",
				"0.3",
				"--fix",
				"--format",
				"json",
			]);
			assert.strictEqual(several.result.exitCode, 0, several.result.stderr);
			const envelope = JSON.parse(several.result.stdout) as FixEnvelope;
			// one entry per bundle the run covered for fixing, in set order; a read-only bundle is one that was skipped
			assert.deepStrictEqual(
				envelope.fixes?.by_bundle?.map((b) => [b.bundle, b.applied.length, b.dry_run, b.skipped ?? null]),
				[
					["okf", 1, false, null],
					["private", 1, false, null],
					["kit", 0, false, "read-only"],
					["patterns", 0, false, "read-only"],
				],
			);
			// the top-level keys are the concatenation over the bundles fixed, each item naming its bundle
			assert.deepStrictEqual(
				envelope.fixes?.applied.map((a) => [a.bundle, a.path]),
				[
					["okf", "index.md"],
					["private", "index.md"],
				],
			);
			assert.strictEqual(envelope.fixes?.dry_run, false);
			// the entries of by_bundle do not repeat the bundle on their items
			assert.isUndefined(envelope.fixes?.by_bundle?.[0]?.applied[0]?.bundle);

			const one = yield* inSandbox(v02Set(), [
				"validate",
				"--bundle",
				"okf",
				"--target",
				"0.3",
				"--fix",
				"--format",
				"json",
			]);
			const lone = JSON.parse(one.result.stdout) as FixEnvelope;
			assert.deepStrictEqual(Object.keys(lone.fixes ?? {}), ["applied", "refused", "drifts", "dry_run"]);
		}),
	);

	it.effect("a named read-only bundle is refused, exit 64, and nothing is written", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--bundle",
				"kit",
				"--target",
				"0.3",
				"--fix",
			]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(yield* read(sandbox, "bundles/shared/kit/index.md"), '"0.2"');
		}),
	);

	it.effect("a hostile mounted bundle's path and file names reach the output on clean lines", () =>
		Effect.gen(function* () {
			// The config refuses a control character in a path, so the directory and the file carry the rest of the hostile text.
			const inPath = [...HOSTILE].filter((char) => ![0x1b, 0x0a, 0x2028].includes(char.codePointAt(0) ?? 0)).join("");
			const dir = `vile${inPath}`;
			const seed = {
				...v02Set(),
				"okfit.local.toml": `[bundles.private]\npath = "private"\n\n[bundles.vile]\npath = "${tomlEscaped(dir)}"\n`,
				[`${dir}/okfit.toml`]: OWN_CONFIG,
				[`${dir}/index.md`]: V02_INDEX,
				[`${dir}/x.md`]: note(),
				[`${dir}/sub${inPath}.md`]: note("", "See [x](x.md).\n"),
			};
			for (const args of [
				["validate", "--target", "0.3", "--fix"],
				["validate", "--target", "0.3", "--fix", "--dry-run"],
			]) {
				const { result } = yield* inSandbox(seed, args);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				for (const line of `${result.stdout}\n${result.stderr}`.split("\n")) {
					assert.isTrue(isCleanLine(line), JSON.stringify(line));
				}
				// control: the hostile text did reach the output, cleaned
				assert.include(result.stdout, "vileevil");
			}
		}),
	);
});

/** A bundle declaring OKF 0.3 with nothing to fix. */
const V03_INDEX = '---\nokf_version: "0.3"\n---\n\n# Index\n';

/** A concept that links to its own path, which resolves only from the bundle root: one `root-relative-path` fix. */
const rootRelative = (path: string): string => note("", `See [self](${path}).\n`);

describe("okfit validate --fix over a bundle set, review fixes", () => {
	const lines = (text: string) => text.split("\n");

	it.effect("prints each bundle's heading once, the fix summary carrying it", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(v02Set(), ["validate", "--target", "0.3", "--fix"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			for (const [name, path] of [
				["okf", "okf"],
				["private", "private"],
				["kit", "bundles/shared/kit"],
				["patterns", "bundles/shared/patterns"],
			] as const) {
				const heading = `bundle ${name} (${path})`;
				assert.strictEqual(lines(result.stdout).filter((l) => l === heading).length, 1, result.stdout);
				assert.include(lines(result.stdout), `${heading}: Fixed 1 finding(s) in 1 file(s)`);
			}
			// the detail lines keep today's indented form under that line
			const at = lines(result.stdout).indexOf("bundle okf (okf): Fixed 1 finding(s) in 1 file(s)");
			assert.strictEqual(lines(result.stdout)[at + 1], "  index.md: okf-version");
			// one bundle keeps today's bare line
			const one = yield* inSandbox(v02Set(), ["validate", "--bundle", "okf", "--target", "0.3", "--fix"]);
			assert.include(lines(one.result.stdout), "Fixed 1 finding(s) in 1 file(s)");
			assert.notInclude(one.result.stdout, ": Fixed");
		}),
	);

	it.effect("reports the fixed bundle as it is after the fix, and a read-only one as it was", () =>
		Effect.gen(function* () {
			const { result } = yield* inSandbox(v02Set({ sharedAccess: "read" }), ["validate", "--target", "0.3", "--fix"]);
			const out = lines(result.stdout);
			const report = (name: string, path: string) => {
				const start = out.indexOf(`bundle ${name} (${path})`);
				assert.isAbove(start, -1, result.stdout);
				const next = out.findIndex((l, i) => i > start && l.startsWith("bundle "));
				return out.slice(start, next === -1 ? undefined : next).join("\n");
			};
			assert.notInclude(report("okf", "okf"), "okf-version-older");
			assert.include(report("kit", "bundles/shared/kit"), "okf-version-older");
		}),
	);

	it.effect.skipIf(process.getuid?.() === 0)(
		"--format json: a bundle whose write failed carries failed, with the files it had written, and the report is post-fix",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				// kit is the only bundle with anything to fix: two root-relative references in two directories, the second locked
				yield* Effect.promise(() =>
					writeSeedInto(sandbox.cwd, {
						...setProject(),
						"okf/index.md": V03_INDEX,
						"private/index.md": V03_INDEX,
						"bundles/shared/patterns/index.md": V03_INDEX,
						"bundles/shared/kit/index.md": V03_INDEX,
						"bundles/shared/kit/sub1/x.md": rootRelative("sub1/x.md"),
						"bundles/shared/kit/sub2/y.md": rootRelative("sub2/y.md"),
					}),
				);
				const locked = join(sandbox.cwd, "bundles", "shared", "kit", "sub2");
				yield* Effect.promise(() => chmod(locked, 0o555));
				const result = yield* runOkfit(["validate", "--target", "0.3", "--fix", "--format", "json"], sandbox).pipe(
					Effect.ensuring(Effect.promise(() => chmod(locked, 0o755))),
					Effect.provide(TestPlatform),
				);
				// stdout is exactly one document; the process exit is the failure's, the envelope's own code is the report's
				const envelope = JSON.parse(result.stdout) as FixEnvelope;
				assert.strictEqual(result.exitCode, 3, result.stderr);
				assert.strictEqual(envelope.exit_code, 0);
				const kit = envelope.fixes?.by_bundle?.find((b) => b.bundle === "kit");
				assert.strictEqual(kit?.failed?.exit_code, 3);
				assert.isAbove(kit?.failed?.message.length ?? 0, 0);
				assert.notInclude(kit?.failed?.message ?? "", "\n");
				assert.deepStrictEqual(kit?.failed?.written, ["sub1/x.md"]);
				assert.deepStrictEqual(
					envelope.fixes?.by_bundle?.map((b) => [b.bundle, b.failed === undefined ? "ok" : "failed"]),
					[
						["okf", "ok"],
						["private", "ok"],
						["kit", "failed"],
						["patterns", "ok"],
					],
				);
				// the only bundle that wrote anything is the one that failed, and the report is still post-fix:
				// sub1/x.md no longer has its finding, sub2/y.md still does
				const files = envelope.diagnostics.filter((d) => d.code === "root-relative-path").map((d) => d.file);
				assert.deepStrictEqual(files, ["sub2/y.md"]);
				assert.notInclude(yield* read(sandbox, "bundles/shared/kit/sub1/x.md"), "(sub1/x.md)");
			}),
	);

	it.effect("--dry-run plans a read-only bundle too, without a skip note", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--target",
				"0.3",
				"--fix",
				"--dry-run",
			]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(result.stdout.match(/Would fix 1 finding\(s\) in 1 file\(s\)/gu)?.length, 4, result.stdout);
			assert.notInclude(result.stderr, "skipped bundle");
			assert.include(yield* read(sandbox, "bundles/shared/kit/index.md"), '"0.2"');
			const json = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--target",
				"0.3",
				"--fix",
				"--dry-run",
				"--format",
				"json",
			]);
			const envelope = JSON.parse(json.result.stdout) as FixEnvelope;
			assert.deepStrictEqual(
				envelope.fixes?.by_bundle?.map((b) => [b.bundle, b.applied.length, b.skipped ?? null]),
				[
					["okf", 1, null],
					["private", 1, null],
					["kit", 1, null],
					["patterns", 1, null],
				],
			);
		}),
	);

	it.effect(
		"positional targets: a bundle that holds none is not fixed and not noted; the note is for a read-only one in scope",
		() =>
			Effect.gen(function* () {
				const seed = v02Set({ sharedAccess: "read" });
				const { sandbox, result } = yield* inSandbox(seed, [
					"validate",
					"--target",
					"0.3",
					"--fix",
					"okf/index.md",
					"bundles/shared/kit/index.md",
				]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.notInclude(yield* read(sandbox, "okf/index.md"), '"0.2"');
				assert.include(yield* read(sandbox, "bundles/shared/kit/index.md"), '"0.2"');
				// kit is read-only and in scope: its note. patterns is read-only and holds neither target: no note.
				assert.include(result.stderr, 'skipped bundle "kit"');
				assert.notInclude(result.stderr, 'skipped bundle "patterns"');
				// only the bundle that holds a target and is writable has a fix summary
				assert.include(result.stdout, "bundle okf (okf): Fixed 1 finding(s) in 1 file(s)");
				assert.notInclude(result.stdout, "bundle private (private): Fixed");
				// one named bundle that holds a target and is writable: no note at all for the read-only ones
				const only = yield* inSandbox(seed, ["validate", "--target", "0.3", "--fix", "okf/index.md"]);
				assert.notInclude(only.result.stderr, "skipped bundle");
			}),
	);

	it.effect("positional targets that lie only in read-only bundles are refused (64) before any write", () =>
		Effect.gen(function* () {
			const { sandbox, result } = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--target",
				"0.3",
				"--fix",
				"bundles/shared/kit/index.md",
			]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "kit");
			assert.include(result.stderr, "read-only");
			for (const root of ["okf", "private", "bundles/shared/kit", "bundles/shared/patterns"]) {
				assert.include(yield* read(sandbox, `${root}/index.md`), '"0.2"', `${root} is untouched`);
			}
			assert.strictEqual(result.stdout, "");
			// control: --dry-run is allowed on the same targets
			const dry = yield* inSandbox(v02Set({ sharedAccess: "read" }), [
				"validate",
				"--target",
				"0.3",
				"--fix",
				"--dry-run",
				"bundles/shared/kit/index.md",
			]);
			assert.strictEqual(dry.result.exitCode, 0, dry.result.stderr);
		}),
	);
});

describe("okfit validate --document over a bundle set", () => {
	const DRAFT = "---\ntype: Note\n";
	const withSub = {
		...setProject(),
		"bundles/shared/kit/sub/old.md": note(),
		"bundles/shared/kit/sub/index.md": "# Index\n",
		"bundles/shared/patterns/same.md": note(),
		"bundles/shared/kit/same.md": note(),
	};
	const draft = (args: ReadonlyArray<string>, seed: Record<string, string> = withSub) =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
			const result = yield* runOkfit(["validate", "--format", "json", ...args], { ...sandbox, stdin: DRAFT });
			return { sandbox, result };
		}).pipe(Effect.provide(TestPlatform));

	it.effect("is overlaid on the one bundle that has the file; the others are validated as plain validate would", () =>
		Effect.gen(function* () {
			const { result } = yield* draft(["--document", "a.md"]);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.strictEqual(result.exitCode, 2, result.stderr);
			assert.deepStrictEqual([...new Set(envelope.diagnostics.map((d) => d.bundle))], ["patterns"]);
			assert.isTrue(envelope.diagnostics.every((d) => d.file === "a.md"));
			// the run still covers every bundle
			assert.strictEqual(envelope.bundles.length, 4);
		}),
	);

	it.effect("a document not on disk yet goes to the bundle whose parent directory exists", () =>
		Effect.gen(function* () {
			const { result } = yield* draft(["--document", "sub/new.md"]);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.strictEqual(result.exitCode, 2, result.stderr);
			assert.deepStrictEqual([...new Set(envelope.diagnostics.map((d) => d.bundle))], ["kit"]);
		}),
	);

	it.effect("a file two bundles hold is exit 64 naming both and asking for --bundle", () =>
		Effect.gen(function* () {
			const { result } = yield* draft(["--document", "same.md"]);
			assert.strictEqual(result.exitCode, 64);
			assert.include(result.stderr, "--document same.md matches bundles kit, patterns; name one with --bundle");
			const none = yield* draft(["--document", "nowhere/new.md"]);
			assert.strictEqual(none.result.exitCode, 64);
			assert.include(none.result.stderr, "--document nowhere/new.md matches no bundle; name one with --bundle");
		}),
	);

	it.effect("--bundle picks the bundle with no existence check", () =>
		Effect.gen(function* () {
			const { result } = yield* draft(["--bundle", "patterns", "--document", "same.md"]);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.strictEqual(result.exitCode, 2, result.stderr);
			assert.deepStrictEqual([...new Set(envelope.diagnostics.map((d) => d.bundle))], ["patterns"]);
			// not on disk in a bundle that is named: today's unsaved-buffer case
			const unsaved = yield* draft(["--bundle", "private", "--document", "brand-new.md"]);
			assert.strictEqual(unsaved.result.exitCode, 2, unsaved.result.stderr);
		}),
	);

	it.effect("a document not on disk validates when only one bundle is mounted, as it always did", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
			yield* Effect.promise(async () => {
				await rm(join(sandbox.cwd, "private"), { recursive: true });
				await rm(join(sandbox.cwd, "bundles", "shared"), { recursive: true });
			});
			const result = yield* runOkfit(["validate", "--format", "json", "--document", "brand-new.md"], {
				...sandbox,
				stdin: DRAFT,
			}).pipe(Effect.provide(TestPlatform));
			assert.strictEqual(result.exitCode, 2, result.stderr);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.deepStrictEqual([...new Set(envelope.diagnostics.map((d) => d.bundle))], ["okf"]);
		}),
	);

	it.effect("a --document path that climbs out of every bundle is exit 64", () =>
		Effect.gen(function* () {
			const { result } = yield* draft(["--document", "../escape.md"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "--document ../escape.md matches no bundle; name one with --bundle");
		}),
	);

	it.effect(
		"--bundle naming a declared bundle that is not mounted is exit 64 naming it, not an overlay on the root",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => writeSeedInto(sandbox.cwd, setProject()));
				yield* Effect.promise(() => rm(join(sandbox.cwd, "private"), { recursive: true }));
				const result = yield* runOkfit(["validate", "--format", "json", "--bundle", "private", "--document", "a.md"], {
					...sandbox,
					stdin: DRAFT,
				}).pipe(Effect.provide(TestPlatform));
				assert.strictEqual(result.exitCode, 64, result.stderr);
				assert.include(result.stderr, '"private"');
				assert.include(result.stderr, "not mounted");
			}),
	);

	it.effect("a hostile document path never reaches stderr uncleaned", () =>
		Effect.gen(function* () {
			const { result } = yield* draft(["--document", `same${HOSTILE}.md`]);
			assert.strictEqual(result.exitCode, 64);
			for (const line of result.stderr.split("\n")) assert.isTrue(isCleanLine(line), JSON.stringify(line));
		}),
	);
});

describe("a file named on the command line whose own name holds a character a reader cannot see", () => {
	const ZW = "a\u200bb.md";
	const DIR = "x\u202ey";
	const seed = {
		...setProject(),
		[`okf/${ZW}`]: note("", ""),
		[`okf/${DIR}/c.md`]: note("", ""),
		[`bundles/shared/patterns/${ZW}`]: note("", ""),
	};
	const hidden = (stdout: string) =>
		(
			JSON.parse(stdout) as { diagnostics: ReadonlyArray<{ code: string; bundle?: string; message: string }> }
		).diagnostics
			.filter(({ code }) => code === "path-hidden-character")
			.map(({ bundle, message }) => `${bundle}: ${message.slice(0, message.indexOf(" holds"))}`);
	const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>, ReadonlyArray<string>]> = [
		["the file itself", [`okf/${ZW}`], ['okf: The file name "a<U+200B>b.md"']],
		["a file in a directory so named", [`okf/${DIR}/c.md`], ['okf: The directory name "x<U+202E>y"']],
		["another file", ["okf/index.md"], []],
		["another file, with its bundle named", ["--bundle", "okf", "okf/index.md"], []],
		["the file, with its bundle named", ["--bundle", "okf", `okf/${ZW}`], ['okf: The file name "a<U+200B>b.md"']],
		["a file of a mounted bundle", [`bundles/shared/patterns/${ZW}`], ['patterns: The file name "a<U+200B>b.md"']],
	];
	for (const [name, args, expected] of cases)
		it.effect(`reports it for ${name}: ${expected.length}`, () =>
			Effect.gen(function* () {
				for (const command of ["validate", "lint"]) {
					const { result } = yield* inSandbox(seed, [command, "--format", "json", ...args]);
					assert.deepStrictEqual(hidden(result.stdout), expected, `${command} ${result.stderr}`);
				}
				const { result } = yield* inSandbox(seed, ["validate", ...args]);
				assert.strictEqual((result.stdout.match(/<U\+/gu) ?? []).length, expected.length);
				if (expected.length > 0) assert.notInclude(result.stdout + result.stderr, "\u202e");
			}),
		);
});
