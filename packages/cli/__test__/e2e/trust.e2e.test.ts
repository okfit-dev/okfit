/**
 * @module-tag e2e
 */

// `okfit trust` and `okfit untrust` through the built bin: the grant is real (a file in a per-test data directory), `validate`
// shows whether the profile's code ran, and no test reads or writes a real user directory.

import {
	appendFile,
	chmod,
	copyFile,
	mkdir,
	readFile,
	rename,
	rm,
	stat,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox } from "./utils/fixtures.js";
import { RECIPES, grantsFileOf, seedProfileProject, seedSubProject } from "./utils/grants.js";
import { runOkfit } from "./utils/okfit.js";

interface Report {
	readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

const validate = (sandbox: Parameters<typeof runOkfit>[1]) =>
	runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox).pipe(
		Effect.map((result) => ({ ...result, report: JSON.parse(result.stdout) as Report })),
	);
const codes = (report: Report): ReadonlyArray<string> => report.diagnostics.map((d) => d.code);

describe("okfit trust, through the built bin", () => {
	it.effect("before a grant the profile's code is held with the command to run, and --yes lets it run", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			const held = yield* validate(sandbox);
			assert.notInclude(codes(held.report), "recipes/missing-photo");
			const skipped = held.report.diagnostics.find((d) => d.code === "profile-code-skipped");
			assert.include(skipped?.message ?? "", "run `okfit trust` in");
			// the grant: a real flow with the real command
			const granted = yield* runOkfit(["trust", "--yes"], sandbox);
			assert.strictEqual(granted.exitCode, 0, granted.stderr);
			assert.include(granted.stdout, "granted: this repository's profile code may run on this machine");
			const stored = JSON.parse(yield* Effect.promise(() => readFile(grantsFileOf(sandbox), "utf8"))) as {
				version: number;
				grants: ReadonlyArray<{ root: string; mode: string; owner: number | null; profiles: ReadonlyArray<unknown> }>;
			};
			assert.strictEqual(stored.version, 1);
			assert.strictEqual(stored.grants.length, 1);
			assert.strictEqual(stored.grants[0]?.mode, "pinned");
			assert.strictEqual(stored.grants[0]?.owner, null);
			assert.strictEqual(stored.grants[0]?.profiles.length, 1);
			// the file's mode: the user alone
			assert.strictEqual((yield* Effect.promise(() => stat(grantsFileOf(sandbox)))).mode & 0o077, 0);
			const ran = yield* validate(sandbox);
			assert.include(codes(ran.report), "recipes/missing-photo");
			assert.notInclude(codes(ran.report), "profile-code-skipped");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"--dry-run prints the plan and writes nothing; without --yes and without a terminal it asks nothing and exits 64",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const dry = yield* runOkfit(["trust", "--dry-run"], sandbox);
				assert.strictEqual(dry.exitCode, 0, dry.stderr);
				assert.include(dry.stdout, "dry run: nothing was written");
				assert.include(dry.stdout, "manifest: prof/okfit-profile.toml");
				assert.include(dry.stdout, "code module: prof/checks.js");
				assert.include(dry.stdout, "files the entry module imports are not checked");
				const track = yield* runOkfit(["trust", "--dry-run", "--track"], sandbox);
				assert.include(track.stdout, "covers every profile and rule module under");
				assert.include(track.stdout, "now and later, whatever its code becomes");
				const none = yield* Effect.promise(() =>
					stat(grantsFileOf(sandbox)).then(
						() => true,
						() => false,
					),
				);
				assert.isFalse(none);
				const piped = yield* runOkfit(["trust"], sandbox);
				assert.strictEqual(piped.exitCode, 64);
				assert.include(piped.stderr, "okfit trust asks before it grants and there is no terminal to ask in");
				assert.isFalse(
					yield* Effect.promise(() =>
						stat(grantsFileOf(sandbox)).then(
							() => true,
							() => false,
						),
					),
				);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("an edit to the code module holds it again with the exact message, and trusting again runs it", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			yield* Effect.promise(() => appendFile(join(sandbox.cwd, "prof", "checks.js"), "\n// edited\n"));
			const stale = yield* validate(sandbox);
			assert.notInclude(codes(stale.report), "recipes/missing-photo");
			const skipped = stale.report.diagnostics.find((d) => d.code === "profile-code-skipped");
			assert.include(
				skipped?.message ?? "",
				'profile "recipes" changed since you granted it (its manifest or its code module differs); run `okfit trust` to review and allow it',
			);
			assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			assert.include(codes((yield* validate(sandbox)).report), "recipes/missing-photo");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("--track follows the edit, and okfit context says the digest drifted", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			assert.strictEqual((yield* runOkfit(["trust", "--yes", "--track"], sandbox)).exitCode, 0);
			yield* Effect.promise(() => appendFile(join(sandbox.cwd, "prof", "checks.js"), "\n// edited\n"));
			assert.include(codes((yield* validate(sandbox)).report), "recipes/missing-photo");
			const context = yield* runOkfit(["context", "--format", "json"], sandbox);
			const source = (JSON.parse(context.stdout) as { profile_source: { grant: unknown; held: unknown } })
				.profile_source;
			assert.deepInclude(source.grant as object, { state: "track", digest_matches: false });
			assert.isNull(source.held);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"granting from a subdirectory keeps the root's other pinned profiles, and the prompt and envelope say which",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const sub = yield* Effect.promise(() => seedSubProject(sandbox.cwd, "sub"));
				// make the two profiles differ, so the two entries are two manifests with two digests
				yield* Effect.promise(() => appendFile(join(sub, "prof", "checks.js"), "\n// the subdirectory's own\n"));
				assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
				const dry = yield* runOkfit(["trust", "--dry-run", "--format", "json"], { ...sandbox, cwd: sub });
				const plan = JSON.parse(dry.stdout) as { kept: ReadonlyArray<{ manifest: string }>; replaces: unknown };
				assert.deepStrictEqual(
					plan.kept.map((entry) => entry.manifest),
					["prof/okfit-profile.toml"],
				);
				assert.isNull(plan.replaces);
				const human = yield* runOkfit(["trust", "--dry-run"], { ...sandbox, cwd: sub });
				assert.include(human.stdout, "kept unchanged from the grant this repository holds: prof/okfit-profile.toml");
				const granted = yield* runOkfit(["trust", "--yes"], { ...sandbox, cwd: sub });
				assert.strictEqual(granted.exitCode, 0, granted.stderr);
				const stored = JSON.parse(yield* Effect.promise(() => readFile(grantsFileOf(sandbox), "utf8"))) as {
					grants: ReadonlyArray<{ profiles: ReadonlyArray<{ manifest: string }> }>;
				};
				assert.strictEqual(stored.grants.length, 1);
				assert.deepStrictEqual(
					stored.grants[0]?.profiles.map((profile) => profile.manifest),
					["prof/okfit-profile.toml", "sub/prof/okfit-profile.toml"],
				);
				// the root's own profile still runs
				assert.include(codes((yield* validate(sandbox)).report), "recipes/missing-photo");
				// a change of mode replaces the whole grant and says so
				const track = yield* runOkfit(["trust", "--dry-run", "--track", "--format", "json"], { ...sandbox, cwd: sub });
				assert.deepStrictEqual((JSON.parse(track.stdout) as { replaces: unknown }).replaces, {
					reason: "mode",
					was: "pinned",
					now: "track",
				});
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"a stale lock left by a crashed run does not lock okfit untrust out, and a live-looking one names itself and the remedy",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
				const lock = `${grantsFileOf(sandbox)}.lock`;
				// a holder that is no longer running: its recorded pid names no process
				yield* Effect.promise(() => writeFile(lock, JSON.stringify({ pid: 2_000_000_000, at: Date.now() })));
				const taken = yield* runOkfit(["untrust"], sandbox);
				assert.strictEqual(taken.exitCode, 0, taken.stderr);
				assert.include(taken.stdout, "its profile code is held again");
				// an empty lock older than the stale age
				const old = new Date(Date.now() - 60 * 60 * 1000);
				yield* Effect.promise(async () => {
					await writeFile(lock, "");
					await utimes(lock, old, old);
				});
				assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
				// a fresh empty lock cannot be told from a live holder: it is named, with the command that removes it
				yield* Effect.promise(() => writeFile(lock, ""));
				const busy = yield* runOkfit(["untrust"], sandbox);
				assert.strictEqual(busy.exitCode, 1, busy.stderr);
				assert.include(busy.stderr, `remove ${lock}`);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"--track with --foreign-owner is refused with exit 64 before anything is planned, and nothing is written",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const refused = yield* runOkfit(["trust", "--track", "--foreign-owner", "--yes"], sandbox);
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				assert.include(refused.stderr, "--track and --foreign-owner do not combine");
				const json = yield* runOkfit(["trust", "--track", "--foreign-owner", "--yes", "--format", "json"], sandbox);
				assert.strictEqual(json.exitCode, 64, json.stderr);
				assert.strictEqual((JSON.parse(json.stdout) as { exit_code: number }).exit_code, 64);
				assert.isFalse(
					yield* Effect.promise(() =>
						stat(grantsFileOf(sandbox)).then(
							() => true,
							() => false,
						),
					),
				);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("untrust holds the code again; untrust says so when there is no grant", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			const removed = yield* runOkfit(["untrust"], sandbox);
			assert.strictEqual(removed.exitCode, 0, removed.stderr);
			assert.include(removed.stdout, "its profile code is held again");
			assert.notInclude(codes((yield* validate(sandbox)).report), "recipes/missing-photo");
			const again = yield* runOkfit(["untrust", "--format", "json"], sandbox);
			assert.strictEqual(again.exitCode, 0);
			assert.strictEqual((JSON.parse(again.stdout) as { action: string }).action, "absent");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("--list --format json lists the grants, and --prune removes the one whose directory is gone", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			const listed = yield* runOkfit(["trust", "--list", "--format", "json"], sandbox);
			const envelope = JSON.parse(listed.stdout) as {
				command: string;
				action: string;
				grants: ReadonlyArray<{ root: string; mode: string }>;
				exit_code: number;
			};
			assert.deepInclude(envelope, { command: "trust", action: "listed", exit_code: 0 });
			assert.strictEqual(envelope.grants.length, 1);
			assert.strictEqual(envelope.grants[0]?.root, sandbox.cwd);
			// prune keeps the grant of a directory that exists, and drops it once the directory is gone
			const kept = yield* runOkfit(["untrust", "--prune"], sandbox);
			assert.include(kept.stdout, "nothing removed");
			yield* Effect.promise(() => rm(sandbox.cwd, { recursive: true, force: true }));
			yield* Effect.promise(() => mkdir(sandbox.cwd, { recursive: true }));
			yield* Effect.promise(async () => {
				await rm(join(sandbox.cwd), { recursive: true, force: true });
				await mkdir(join(sandbox.cwd, "..", "elsewhere"), { recursive: true });
			});
			const pruned = yield* runOkfit(["untrust", "--prune", "--format", "json"], {
				...sandbox,
				cwd: join(sandbox.cwd, "..", "elsewhere"),
			});
			assert.strictEqual(pruned.exitCode, 0, pruned.stderr);
			assert.deepStrictEqual((JSON.parse(pruned.stdout) as { removed: ReadonlyArray<string> }).removed, [sandbox.cwd]);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("untrust --all removes every grant and says which roots went; --prune with --all is refused", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			const both = yield* runOkfit(["untrust", "--all", "--prune"], sandbox);
			assert.strictEqual(both.exitCode, 64);
			const all = yield* runOkfit(["untrust", "--all", "--format", "json"], sandbox);
			assert.strictEqual(all.exitCode, 0, all.stderr);
			assert.deepStrictEqual((JSON.parse(all.stdout) as { removed: ReadonlyArray<string> }).removed, [sandbox.cwd]);
			assert.notInclude(codes((yield* validate(sandbox)).report), "recipes/missing-photo");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a project that has not set allow_code = true is refused with exit 64, and nothing is written", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() =>
				seedProfileProject(sandbox.cwd, { config: '[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n' }),
			);
			const result = yield* runOkfit(["trust", "--yes"], sandbox);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "[profiles] allow_code is not set");
			assert.isFalse(
				yield* Effect.promise(() =>
					stat(grantsFileOf(sandbox)).then(
						() => true,
						() => false,
					),
				),
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a grants file that cannot be trusted is exit 3 and is left as it was", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			const file = grantsFileOf(sandbox);
			yield* Effect.promise(async () => {
				await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
				await writeFile(file, "{ this is not json", { mode: 0o600 });
				await chmod(file, 0o600);
			});
			const result = yield* runOkfit(["trust", "--yes"], sandbox);
			assert.strictEqual(result.exitCode, 3, result.stderr);
			assert.include(result.stderr, "is not valid JSON");
			assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), "{ this is not json");
			// and the profile's code stays held, the finding naming the file and why
			const held = yield* validate(sandbox);
			assert.include(
				held.report.diagnostics.find((d) => d.code === "profile-code-skipped")?.message ?? "",
				"grants file",
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a profile that does not load is listed under skipped, and trust does not say none needs a grant", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			yield* Effect.promise(() =>
				writeFile(join(sandbox.cwd, "prof", "okfit-profile.toml"), '[profile]\nname = "Not A Name"\ncontract = 1\n'),
			);
			const human = yield* runOkfit(["trust", "--dry-run"], sandbox);
			assert.strictEqual(human.exitCode, 0, human.stderr);
			assert.notInclude(human.stdout, "needs a grant");
			assert.include(human.stdout, "the profile did not load");
			const json = yield* runOkfit(["trust", "--dry-run", "--format", "json"], sandbox);
			const envelope = JSON.parse(json.stdout) as {
				action: string;
				profiles: ReadonlyArray<unknown>;
				skipped: ReadonlyArray<{ because: string }>;
			};
			assert.strictEqual(envelope.action, "nothing");
			assert.lengthOf(envelope.profiles, 0);
			assert.include(envelope.skipped[0]?.because ?? "", "the profile did not load");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect.skipIf(process.platform === "win32")(
		"a data directory that others can write is refused with exit 3 and its own remedy, and no grant is reported",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const file = grantsFileOf(sandbox);
				yield* Effect.promise(async () => {
					await mkdir(join(file, ".."), { recursive: true });
					await chmod(join(file, ".."), 0o775);
				});
				const result = yield* runOkfit(["trust", "--yes"], sandbox);
				assert.strictEqual(result.exitCode, 3, result.stderr);
				assert.include(result.stderr, "writable by group or other");
				assert.include(result.stderr, "chmod go-w");
				assert.notInclude(result.stderr, "delete");
				assert.notInclude(result.stdout, "granted:");
				assert.isFalse(
					yield* Effect.promise(() =>
						stat(file).then(
							() => true,
							() => false,
						),
					),
				);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"--help and -h print the usage and write nothing, whatever else is on the line (the plugin guard allows them for that reason)",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const lines = [
					["--help"],
					["-h"],
					["--yes", "--help"],
					["--help", "--yes"],
					["--yes", "--track", "-h"],
					["--yes", "--config", "--help"],
					["--yes", "--root", "-h"],
				];
				for (const line of lines) {
					const result = yield* runOkfit(["trust", ...line], sandbox);
					assert.include(result.stdout, "Allow the working repository's profile code to run", line.join(" "));
					assert.notInclude(result.stdout, "granted:", line.join(" "));
					assert.isFalse(
						yield* Effect.promise(() =>
							stat(grantsFileOf(sandbox)).then(
								() => true,
								() => false,
							),
						),
						line.join(" "),
					);
				}
				// the control: the same line without the help flag does grant, so the check above can fail
				assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
				assert.isTrue(
					yield* Effect.promise(() =>
						stat(grantsFileOf(sandbox)).then(
							() => true,
							() => false,
						),
					),
				);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect.skipIf(process.platform === "win32")(
		"a data directory that is a link with no grants file in it reads as unreadable, and trust and untrust both say so",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const data = join(sandbox.env.XDG_DATA_HOME ?? "", "okfit");
				yield* Effect.promise(async () => {
					await mkdir(join(sandbox.cwd, "..", "real-data"), { recursive: true });
					await symlink(join(sandbox.cwd, "..", "real-data"), data);
				});
				const held = yield* validate(sandbox);
				const skipped = held.report.diagnostics.find((d) => d.code === "profile-code-skipped");
				assert.include(skipped?.message ?? "", "has a directory that is a link");
				assert.notInclude(skipped?.message ?? "", "has not been granted");
				const trust = yield* runOkfit(["trust", "--yes"], sandbox);
				assert.strictEqual(trust.exitCode, 3, trust.stderr);
				const untrust = yield* runOkfit(["untrust"], sandbox);
				assert.strictEqual(untrust.exitCode, 3, untrust.stderr);
				assert.include(untrust.stderr, "has a directory that is a link");
				assert.notInclude(untrust.stdout, "no grant");
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"a profile outside the repository is skipped with why and never shown by absolute path, and a grant with nothing pinnable is refused",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				const mounted = `[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n\n[checkouts.sib]\nrepo = "o/n"\npath = "../sib"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n`;
				yield* Effect.promise(async () => {
					await seedProfileProject(sandbox.cwd, { config: mounted });
					const sib = join(dirname(sandbox.cwd), "sib");
					await mkdir(join(sib, "aa"), { recursive: true });
					await mkdir(join(sib, "prof"), { recursive: true });
					await writeFile(join(sib, "aa", "okfit.toml"), '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n');
					await writeFile(join(sib, "aa", "index.md"), "# Index\n");
					for (const file of ["okfit-profile.toml", "checks.js"]) {
						await copyFile(join(RECIPES, file), join(sib, "prof", file));
					}
				});
				const dry = yield* runOkfit(["trust", "--dry-run", "--format", "json"], sandbox);
				assert.strictEqual(dry.exitCode, 0, dry.stderr);
				const envelope = JSON.parse(dry.stdout) as {
					profiles: ReadonlyArray<{ manifest: string; module: string }>;
					skipped: ReadonlyArray<{ bundle: string; because: string }>;
				};
				assert.deepStrictEqual(
					envelope.profiles.map((profile) => profile.manifest),
					["prof/okfit-profile.toml"],
				);
				assert.strictEqual(envelope.skipped[0]?.bundle, "aa");
				assert.include(envelope.skipped[0]?.because ?? "", "outside the repository");
				assert.include(envelope.skipped[0]?.because ?? "", "--track");
				assert.notInclude(
					JSON.stringify({ profiles: envelope.profiles, skipped: envelope.skipped }),
					dirname(sandbox.cwd),
				);
				// With the repository's own profile gone, nothing can be pinned: refused, nothing written.
				yield* Effect.promise(() =>
					writeFile(join(sandbox.cwd, "okfit.toml"), mounted.replace('[bundle.profile]\npath = "prof"\n', "")),
				);
				const refused = yield* runOkfit(["trust", "--yes"], sandbox);
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				assert.include(refused.stderr, "outside the repository");
				assert.include(refused.stderr, "--track");
				assert.notInclude(refused.stdout, "granted:");
				assert.isFalse(
					yield* Effect.promise(() =>
						stat(grantsFileOf(sandbox)).then(
							() => true,
							() => false,
						),
					),
				);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a .git that is a link is refused with exit 64 and the hold's own words, and nothing is written", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
			yield* Effect.promise(async () => {
				await rename(join(sandbox.cwd, ".git"), join(sandbox.cwd, "gitdir"));
				await symlink(join(sandbox.cwd, "gitdir"), join(sandbox.cwd, ".git"));
			});
			const result = yield* runOkfit(["trust", "--yes"], sandbox);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "is a link or cannot be inspected");
			assert.notInclude(result.stdout, "granted:");
			assert.isFalse(
				yield* Effect.promise(() =>
					stat(grantsFileOf(sandbox)).then(
						() => true,
						() => false,
					),
				),
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"OKFIT_TRUSTED_ROOTS runs the code of the roots it lists without a grant, and a bare relative entry is told",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const covered = yield* validate({ ...sandbox, env: { ...sandbox.env, OKFIT_TRUSTED_ROOTS: sandbox.cwd } });
				assert.include(codes(covered.report), "recipes/missing-photo");
				const other = yield* validate({ ...sandbox, env: { ...sandbox.env, OKFIT_TRUSTED_ROOTS: "/somewhere/else" } });
				assert.notInclude(codes(other.report), "recipes/missing-photo");
				const star = yield* validate({ ...sandbox, env: { ...sandbox.env, OKFIT_TRUSTED_ROOTS: "*" } });
				assert.include(codes(star.report), "recipes/missing-photo");
				const relative = yield* runOkfit(["validate", "--skip-provenance"], {
					...sandbox,
					env: { ...sandbox.env, OKFIT_TRUSTED_ROOTS: "relative/dir" },
				});
				assert.include(relative.stderr, "OKFIT_TRUSTED_ROOTS names 1 entry that is not an absolute path; ignored");
				// no flag reads it: the variable is the only override
				const trust = yield* runOkfit(["trust", "--dry-run"], {
					...sandbox,
					env: { ...sandbox.env, OKFIT_TRUSTED_ROOTS: "*" },
				});
				assert.include(trust.stdout, "note: OKFIT_TRUSTED_ROOTS is set");
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"an agent audience cannot grant: trust, --yes and --track are refused (exit 64) and write nothing, looking is allowed",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const agent = { ...sandbox, env: { ...sandbox.env, OKFIT_AUDIENCE: "agent" } };
				const exists = () =>
					Effect.promise(() =>
						stat(grantsFileOf(sandbox)).then(
							() => true,
							() => false,
						),
					);
				for (const args of [["trust"], ["trust", "--yes"], ["trust", "--track", "--yes"]]) {
					const refused = yield* runOkfit(args, agent);
					assert.strictEqual(refused.exitCode, 64, `${args.join(" ")}: ${refused.stderr}`);
					assert.include(refused.stderr, "only the user grants profile code");
					assert.isFalse(yield* exists());
				}
				// the flag names the audience the same way the variable does, and the JSON envelope carries the refusal
				const flagged = yield* runOkfit(["trust", "--yes", "--agent", "--format", "json"], sandbox);
				assert.strictEqual(flagged.exitCode, 64, flagged.stderr);
				assert.strictEqual((JSON.parse(flagged.stdout) as { exit_code: number }).exit_code, 64);
				assert.isFalse(yield* exists());
				// an agent may look, and may undo
				assert.strictEqual((yield* runOkfit(["trust", "--dry-run"], agent)).exitCode, 0);
				assert.strictEqual((yield* runOkfit(["trust", "--list"], agent)).exitCode, 0);
				assert.strictEqual((yield* runOkfit(["untrust"], agent)).exitCode, 0);
				// the user, saying who they are, grants
				const human = { ...sandbox, env: { ...sandbox.env, OKFIT_AUDIENCE: "human" } };
				assert.strictEqual((yield* runOkfit(["trust", "--yes"], human)).exitCode, 0);
				assert.isTrue(yield* exists());
				// an agent that was granted nothing can still undo what the user granted
				assert.strictEqual((yield* runOkfit(["untrust"], agent)).exitCode, 0);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect(
		"the agent host's own marker (CLAUDECODE) makes the run an agent's, it beats CI, and CI alone is not an agent",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox());
				yield* Effect.promise(() => seedProfileProject(sandbox.cwd));
				const exists = () =>
					Effect.promise(() =>
						stat(grantsFileOf(sandbox)).then(
							() => true,
							() => false,
						),
					);
				const inherited = { ...sandbox, env: { ...sandbox.env, CLAUDECODE: "1" } };
				const marker = yield* runOkfit(["trust", "--yes"], inherited);
				assert.strictEqual(marker.exitCode, 64, marker.stderr);
				assert.include(marker.stderr, "only the user grants profile code");
				assert.isFalse(yield* exists());
				// a script or a package script run by the agent inherits the marker; a CI variable beside it does not change who runs it
				const both = yield* runOkfit(["trust", "--yes"], { ...sandbox, env: { ...inherited.env, CI: "true" } });
				assert.strictEqual(both.exitCode, 64, both.stderr);
				assert.isFalse(yield* exists());
				// looking and undoing stay open under the marker
				assert.strictEqual((yield* runOkfit(["trust", "--dry-run"], inherited)).exitCode, 0);
				assert.strictEqual((yield* runOkfit(["trust", "--list"], inherited)).exitCode, 0);
				// CI alone is the ci audience, which is not an agent's
				const ci = yield* runOkfit(["trust", "--yes"], { ...sandbox, env: { ...sandbox.env, CI: "true" } });
				assert.strictEqual(ci.exitCode, 0, ci.stderr);
				assert.isTrue(yield* exists());
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a hostile directory name reaches neither the human nor the JSON output as an escape", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			const esc = String.fromCodePoint(0x1b);
			const rlo = String.fromCodePoint(0x202e);
			const lri = String.fromCodePoint(0x2066);
			const hostile = join(sandbox.cwd, `h${esc}[31mred${rlo}${lri}x`);
			yield* Effect.promise(() => mkdir(hostile, { recursive: true }));
			yield* Effect.promise(() => seedProfileProject(hostile));
			const human = yield* runOkfit(["trust", "--dry-run"], { ...sandbox, cwd: hostile });
			assert.strictEqual(human.exitCode, 0, human.stderr);
			assert.notInclude(human.stdout, esc);
			assert.notInclude(human.stdout, rlo);
			const json = yield* runOkfit(["trust", "--dry-run", "--format", "json"], { ...sandbox, cwd: hostile });
			assert.strictEqual(json.exitCode, 0, json.stderr);
			// the machine form carries the root exactly (a program reads it back): JSON writes the escape character as \u001b, so no raw
			// escape reaches the wire, and the parsed value is the name as the filesystem holds it
			assert.notInclude(json.stdout, esc);
			// the same for a bidi override or isolate: the wire carries the \uXXXX escape, the decoded root is the exact name
			assert.notInclude(json.stdout, rlo);
			assert.notInclude(json.stdout, lri);
			assert.include(json.stdout, "\\u202e");
			const root = (JSON.parse(json.stdout) as { root: string }).root;
			assert.isTrue(root.endsWith(`h${esc}[31mred${rlo}${lri}x`), root);
			// the human form shows the same root with each hidden character as a visible marker
			assert.include(human.stdout, "<U+001B>");
			assert.include(human.stdout, "<U+202E>");
			// --list: the human row is identified by the markers, the JSON row carries the exact root
			assert.strictEqual((yield* runOkfit(["trust", "--yes"], { ...sandbox, cwd: hostile })).exitCode, 0);
			const list = yield* runOkfit(["trust", "--list"], sandbox);
			assert.include(list.stdout, "<U+001B>");
			assert.notInclude(list.stdout, esc);
			assert.notInclude(list.stdout, rlo);
			const listed = yield* runOkfit(["trust", "--list", "--format", "json"], sandbox);
			assert.notInclude(listed.stdout, rlo);
			assert.notInclude(listed.stdout, lri);
			assert.include(listed.stdout, "\\u2066");
			const rows = (JSON.parse(listed.stdout) as { grants: ReadonlyArray<{ root: string }> }).grants;
			assert.isTrue(rows.some((row) => row.root.endsWith(`h${esc}[31mred${rlo}${lri}x`)));
			// untrust reports the same root the same way
			const removed = yield* runOkfit(["untrust", "--format", "json"], { ...sandbox, cwd: hostile });
			assert.notInclude(removed.stdout, rlo);
			assert.notInclude(removed.stdout, lri);
			assert.isTrue(
				(JSON.parse(removed.stdout) as { removed: ReadonlyArray<string> }).removed.some((root) =>
					root.endsWith(`${rlo}${lri}x`),
				),
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
