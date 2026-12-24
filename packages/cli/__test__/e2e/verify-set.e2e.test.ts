/**
 * @module-tag e2e
 */

// `okfit verify --all` and `--type` over a bundle set: one run of the one-bundle writer per bundle that accepts the
// user, a refused bundle skipped and reported, the highest exit code at the end, and the JSON of one bundle or several.

import { execFileSync } from "node:child_process";
import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HOSTILE, isCleanLine } from "../utils/picker.js";
import type { Sandbox } from "./utils/fixtures.js";
import { removeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { OWN_CONFIG, note, setProject, tomlEscaped } from "./utils/set.js";
import {
	ACTORS_REFUSE_ADA,
	DECLARES_SCRAP,
	REQUIRE_VERIFIED,
	threeBundles,
	twoBundles,
	verifyEnv,
	verifySandbox,
} from "./utils/verify-set.js";

const run = (sandbox: Sandbox, args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
	runOkfit(args, { cwd: sandbox.cwd, env: verifyEnv(sandbox, extra) }).pipe(Effect.provide(TestPlatform));

const read = (sandbox: Sandbox, file: string) => Effect.promise(() => readFile(join(sandbox.cwd, file), "utf8"));

/** Runs `body` over a sandbox of `seed`, removed afterwards. */
const within = <A, E, R>(
	seed: Parameters<typeof verifySandbox>[0],
	body: (sandbox: Sandbox) => Effect.Effect<A, E, R>,
) =>
	Effect.acquireUseRelease(
		Effect.promise(() => verifySandbox(seed)),
		body,
		(sandbox) => Effect.promise(() => removeSandbox(sandbox)),
	);

const TEAM_REFUSES = { "team/okfit.toml": `${OWN_CONFIG}${REQUIRE_VERIFIED}${ACTORS_REFUSE_ADA}` };

describe("verify --all and --type over several bundles", () => {
	it.effect("verifies in every writable bundle and prints a heading per bundle, in set order", () =>
		within(twoBundles(), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--all"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				const headings = result.stdout.split("\n").filter((line) => line.startsWith("bundle "));
				assert.deepStrictEqual(headings, ["bundle okf (okf)", "bundle team (team)"]);
				assert.include(result.stdout, "verified same by human:ada at 2026-10-09T12:00:00Z");
				for (const file of ["okf/same.md", "okf/only-okf.md", "team/same.md", "team/only-team.md"]) {
					assert.include(yield* read(sandbox, file), "human:ada", file);
				}
			}),
		),
	);

	it.effect("--type narrows the batch in every bundle", () =>
		within(twoBundles({ "team/other.md": note().replace("type: Note", "type: Scrap") }), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--type", "Note"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.include(yield* read(sandbox, "team/same.md"), "human:ada");
				assert.notInclude(yield* read(sandbox, "team/other.md"), "human:ada");
			}),
		),
	);

	it.effect(
		"a bundle whose [actors] refuses is skipped on stderr, its code is the exit, and the other is verified",
		() =>
			within(twoBundles(TEAM_REFUSES), (sandbox) =>
				Effect.gen(function* () {
					const before = yield* read(sandbox, "team/same.md");
					const result = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(result.exitCode, 64, result.stderr);
					assert.include(yield* read(sandbox, "okf/same.md"), "human:ada");
					assert.strictEqual(yield* read(sandbox, "team/same.md"), before);
					assert.include(result.stderr, "bundle team (team)  cannot verify: human:ada is not in [actors].humans");
					assert.notInclude(result.stdout, "cannot verify");
					// stdout is for results: a refused bundle is one line on stderr and nothing on stdout
					assert.notInclude(result.stdout, "bundle team");
					assert.strictEqual(result.stderr.split("bundle team (team)").length - 1, 1, result.stderr);
				}),
			),
	);

	it.effect("every bundle refuses: nothing is written, the lines print, the exit is the highest code", () =>
		within(
			twoBundles({
				...TEAM_REFUSES,
				"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${REQUIRE_VERIFIED}${ACTORS_REFUSE_ADA}`,
			}),
			(sandbox) =>
				Effect.gen(function* () {
					const before = yield* Effect.all([read(sandbox, "okf/same.md"), read(sandbox, "team/same.md")]);
					const result = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(result.exitCode, 64, result.stderr);
					assert.include(result.stderr, "bundle okf (okf)  cannot verify:");
					assert.include(result.stderr, "bundle team (team)  cannot verify:");
					assert.deepStrictEqual(
						yield* Effect.all([read(sandbox, "okf/same.md"), read(sandbox, "team/same.md")]),
						before,
					);
				}),
		),
	);

	it.effect("--format json: several bundles print an array in set order, a refused one as a refused envelope", () =>
		within(twoBundles(TEAM_REFUSES), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--all", "--format", "json"]);
				assert.strictEqual(result.exitCode, 64, result.stderr);
				const envelopes = JSON.parse(result.stdout) as ReadonlyArray<Record<string, unknown>>;
				assert.deepStrictEqual(
					envelopes.map((envelope) => envelope.bundle),
					["okf", "team"],
				);
				const [ok, refused] = envelopes;
				assert.strictEqual(ok?.verified_by, "human:ada");
				assert.strictEqual(ok?.exit_code, 0);
				assert.strictEqual(((ok?.concepts ?? []) as ReadonlyArray<unknown>).length, 2);
				assert.notProperty(refused ?? {}, "verified_by");
				assert.notProperty(refused ?? {}, "verified_at");
				assert.deepStrictEqual(Object.keys(refused?.refused ?? {}), ["reason", "message"]);
				assert.strictEqual((refused?.refused as { reason: string } | undefined)?.reason, "actor-not-allowed");
				assert.strictEqual(refused?.exit_code, 64);
			}),
		),
	);

	it.effect("--format json over one bundle is today's object, with no bundle key", () =>
		within(twoBundles(), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--all", "--bundle", "okf", "--format", "json"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				const envelope = JSON.parse(result.stdout) as Record<string, unknown>;
				assert.isFalse(Array.isArray(envelope));
				assert.notProperty(envelope, "bundle");
				assert.notProperty(envelope, "refused");
				assert.strictEqual(envelope.exit_code, 0);
				assert.deepStrictEqual(Object.keys(envelope), [
					"schema",
					"okfit_version",
					"engine_version",
					"distribution",
					"verified_by",
					"verified_at",
					"concepts",
					"skipped",
					"dry_run",
					"exit_code",
				]);
			}),
		),
	);

	it.effect("a read-only bundle is skipped with a note and the exit is 0; naming it is a refusal, exit 64", () =>
		within(
			{
				...setProject({ sharedAccess: "read" }),
				"okfit.toml": `${setProject({ sharedAccess: "read" })["okfit.toml"]}${REQUIRE_VERIFIED}`,
				"bundles/shared/kit/okfit.toml": `${OWN_CONFIG}${REQUIRE_VERIFIED}`,
			},
			(sandbox) =>
				Effect.gen(function* () {
					const kit = yield* read(sandbox, "bundles/shared/kit/x.md");
					const result = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(result.exitCode, 0, result.stderr);
					assert.include(result.stderr, 'note: skipped bundle "kit": read-only');
					assert.notInclude(result.stdout, "bundle kit");
					assert.strictEqual(result.stderr.split("kit").length - 1, 1, result.stderr);
					assert.strictEqual(yield* read(sandbox, "bundles/shared/kit/x.md"), kit);
					assert.include(yield* read(sandbox, "okf/idea.md"), "human:ada");
					// The spec's table: a read-only bundle named with --bundle is refused, as today, exit 64.
					const named = yield* run(sandbox, ["verify", "--all", "--bundle", "kit"]);
					assert.strictEqual(named.exitCode, 64, named.stderr);
					assert.include(named.stderr, 'Bundle "kit" is read-only');
				}),
		),
	);

	it.effect("a mounted repository's own identity is the by written in its bundle, not the project's", () =>
		within(twoBundles(), (sandbox) =>
			Effect.gen(function* () {
				const team = join(sandbox.cwd, "team");
				yield* Effect.sync(() => {
					const git = (...args: ReadonlyArray<string>) =>
						execFileSync("git", [...args], { cwd: team, env: verifyEnv(sandbox), stdio: "pipe" });
					git("init", "-q");
					git("config", "okfit.actor", "human:grace");
				});
				const result = yield* run(sandbox, ["verify", "--all"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.include(yield* read(sandbox, "okf/same.md"), "by: human:ada");
				const written = yield* read(sandbox, "team/same.md");
				assert.include(written, "by: human:grace");
				assert.notInclude(written, "human:ada");
			}),
		),
	);

	it.effect("a hostile mounted bundle's path and identity reach the output on clean lines", () => {
		// A directory named with an escape sequence, a bidi override and a line break, and a repository whose own
		// okfit.actor carries the same: the heading, the refusal line and the JSON message all come from the bundle.
		// The config refuses a control character in a path, so the directory carries the rest of the hostile text.
		const inPath = [...HOSTILE].filter((char) => ![0x1b, 0x0a, 0x2028].includes(char.codePointAt(0) ?? 0)).join("");
		const dir = `vile${inPath}`;
		return within(
			{
				...twoBundles(),
				"okfit.local.toml": `[bundles.team]\npath = "team"\n\n[bundles.vile]\npath = "${tomlEscaped(dir)}"\n`,
			},
			(sandbox) =>
				Effect.gen(function* () {
					yield* Effect.promise(() =>
						writeSeedInto(sandbox.cwd, {
							[`${dir}/okfit.toml`]: `${OWN_CONFIG}${REQUIRE_VERIFIED}`,
							[`${dir}/index.md`]: "# Index\n",
							[`${dir}/a.md`]: note(),
						}),
					);
					yield* Effect.sync(() => {
						const git = (...args: ReadonlyArray<string>) =>
							execFileSync("git", [...args], { cwd: join(sandbox.cwd, dir), env: verifyEnv(sandbox), stdio: "pipe" });
						git("init", "-q");
						git("config", "okfit.actor", `human:${HOSTILE}`);
					});
					const human = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(human.exitCode, 3, human.stderr);
					for (const line of `${human.stdout}\n${human.stderr}`.split("\n")) {
						assert.isTrue(isCleanLine(line), JSON.stringify(line));
					}
					assert.include(human.stderr, "cannot verify:");
					// control: the hostile text did reach the line, cleaned (identity) and with its blanks turned into spaces (path)
					assert.include(human.stderr, "vileevil");
					assert.include(human.stderr, "human:evil");
					assert.notMatch(`${human.stdout}${human.stderr}`, /^forged/m);
					const json = yield* run(sandbox, ["verify", "--all", "--format", "json"]);
					const envelopes = JSON.parse(json.stdout) as ReadonlyArray<{
						readonly bundle: string;
						readonly refused?: { readonly message: string };
					}>;
					const vile = envelopes.find((envelope) => envelope.bundle === "vile");
					assert.isTrue(isCleanLine(vile?.refused?.message ?? "x\n"), JSON.stringify(vile));
				}),
		);
	});
});

describe("a run that cannot mount a picker, over several bundles", () => {
	it.effect("bare verify and stale --verify are exit 64 and write nothing", () =>
		within(twoBundles(), (sandbox) =>
			Effect.gen(function* () {
				const before = yield* Effect.all([read(sandbox, "okf/same.md"), read(sandbox, "team/same.md")]);
				for (const args of [["verify"], ["stale", "--verify"], ["verify", "--format", "json"]]) {
					const result = yield* run(sandbox, args);
					assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stderr}`);
				}
				assert.deepStrictEqual(
					yield* Effect.all([read(sandbox, "okf/same.md"), read(sandbox, "team/same.md")]),
					before,
				);
			}),
		),
	);
});

describe("a bundle whose write fails after the plan accepted it", () => {
	/** `team` holds a file the process cannot read: planned ready (the plan reads no bundle), failed by its writer. */
	const unreadable = (sandbox: Sandbox) =>
		Effect.acquireRelease(
			Effect.promise(() => chmod(join(sandbox.cwd, "team/same.md"), 0o000)),
			() => Effect.promise(() => chmod(join(sandbox.cwd, "team/same.md"), 0o644)),
		);

	it.effect(
		"human: its heading and failure are on stderr, nothing for it on stdout, and the later bundle is written",
		() =>
			within(threeBundles(), (sandbox) =>
				Effect.scoped(
					Effect.gen(function* () {
						yield* unreadable(sandbox);
						const result = yield* run(sandbox, ["verify", "--all"]);
						assert.strictEqual(result.exitCode, 3, result.stderr);
						assert.notInclude(result.stdout, "bundle team");
						assert.include(result.stderr, "bundle team (team)\nerror: ");
						assert.include(yield* read(sandbox, "vendor/c.md"), "human:ada");
						assert.include(result.stdout, "bundle vendor (vendor)");
					}),
				),
			),
	);

	it.effect(
		"json: a bundle that cannot load is a refused envelope with reason unreadable, its own exit code, and the later bundle written",
		() =>
			within(threeBundles(), (sandbox) =>
				Effect.scoped(
					Effect.gen(function* () {
						yield* unreadable(sandbox);
						const result = yield* run(sandbox, ["verify", "--all", "--format", "json"]);
						assert.strictEqual(result.exitCode, 3, result.stderr);
						const envelopes = JSON.parse(result.stdout) as ReadonlyArray<{
							readonly bundle: string;
							readonly exit_code: number;
							readonly refused?: { readonly reason: string; readonly message: string };
						}>;
						assert.deepStrictEqual(
							envelopes.map((envelope) => envelope.bundle),
							["okf", "team", "vendor"],
						);
						const team = envelopes[1];
						// The bundle could not be loaded: it is unreadable, as the plan calls a bundle it could not read.
						assert.strictEqual(team?.refused?.reason, "unreadable");
						assert.strictEqual(team?.exit_code, 3);
						assert.strictEqual(envelopes[2]?.exit_code, 0);
						assert.include(yield* read(sandbox, "vendor/c.md"), "human:ada");
					}),
				),
			),
	);

	it.effect("json: a write that failed is a refused envelope with reason failed, and the later bundle is written", () =>
		within(threeBundles(), (sandbox) =>
			Effect.scoped(
				Effect.gen(function* () {
					// `team` loads (it is readable) but its directory takes no new file, so the atomic write fails.
					yield* Effect.acquireRelease(
						Effect.promise(() => chmod(join(sandbox.cwd, "team"), 0o555)),
						() => Effect.promise(() => chmod(join(sandbox.cwd, "team"), 0o755)),
					);
					const result = yield* run(sandbox, ["verify", "--all", "--format", "json"]);
					assert.strictEqual(result.exitCode, 3, result.stderr);
					const envelopes = JSON.parse(result.stdout) as ReadonlyArray<{
						readonly bundle: string;
						readonly exit_code: number;
						readonly refused?: { readonly reason: string; readonly message: string };
					}>;
					const team = envelopes.find((envelope) => envelope.bundle === "team");
					assert.strictEqual(team?.refused?.reason, "failed");
					assert.strictEqual(team?.exit_code, 3);
					assert.notMatch(team?.refused?.message ?? "", /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
					assert.include(yield* read(sandbox, "vendor/c.md"), "human:ada");
				}),
			),
		),
	);

	it.effect("the exit is the highest code of the bundles that were acted on, whichever comes first", () =>
		Effect.gen(function* () {
			// `team` does not declare Scrap, so `--type Scrap` skips it. A refusal is exit 64.
			const failsFirst = threeBundles({ "vendor/okfit.toml": `${DECLARES_SCRAP}${ACTORS_REFUSE_ADA}` });
			const refusesFirst = threeBundles({
				"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${REQUIRE_VERIFIED}\n[types.Scrap]\nrequire_verified = true\n${ACTORS_REFUSE_ADA}`,
			});
			for (const seed of [failsFirst, refusesFirst]) {
				yield* within(seed, (sandbox) =>
					Effect.gen(function* () {
						const human = yield* run(sandbox, ["verify", "--type", "Scrap"]);
						assert.strictEqual(human.exitCode, 64, human.stderr);
						assert.include(human.stderr, "cannot verify:");
						assert.include(human.stderr, 'note: skipped bundle "team": type "Scrap" is not declared');
						const json = yield* run(sandbox, ["verify", "--type", "Scrap", "--format", "json"]);
						assert.strictEqual(json.exitCode, 64, json.stderr);
						const envelopes = JSON.parse(json.stdout) as ReadonlyArray<{
							readonly bundle: string;
							readonly exit_code: number;
						}>;
						// No envelope for the skipped bundle: its note is on stderr.
						assert.notInclude(
							envelopes.map((envelope) => envelope.bundle),
							"team",
						);
						assert.deepStrictEqual(
							envelopes.map((envelope) => envelope.exit_code).sort((a, b) => a - b),
							[0, 64],
						);
					}),
				);
			}
		}),
	);

	it.effect(
		"a bundle in the consumer's own repository with a local git config the plan does not trust still verifies",
		() =>
			within(twoBundles(), (sandbox) =>
				Effect.gen(function* () {
					const team = join(sandbox.cwd, "team");
					yield* Effect.sync(() => {
						const git = (...args: ReadonlyArray<string>) =>
							execFileSync("git", [...args], { cwd: team, env: verifyEnv(sandbox), stdio: "pipe" });
						git("init", "-q");
						// A key outside the allow-list: a refusing read of this repository's config would stop the bundle.
						git("config", "core.sshCommand", "sh -c 'exit 1'");
						git("config", "core.fsmonitor", "false");
					});
					const result = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(result.exitCode, 0, result.stderr);
					assert.include(yield* read(sandbox, "team/same.md"), "human:ada");
				}),
			),
	);
});

describe("read-only bundles and untrusted text", () => {
	// The config refuses control characters in a path, so a checkout's directory carries the rest of the hostile text.
	const inPath = [...HOSTILE].filter((char) => ![0x1b, 0x0a, 0x2028].includes(char.codePointAt(0) ?? 0)).join("");
	const hostileDir = `vile${inPath}`;
	const closed = setProject({ sharedAccess: "read" });
	/** `setProject`'s read-only checkout, moved into a directory with a hostile name, its bundles needing verification. */
	const readOnlySeed = {
		...Object.fromEntries(
			Object.entries(closed)
				.filter(([key]) => !key.startsWith("bundles/shared/"))
				.map(([key, text]) => [key, text.replace("bundles/shared", `bundles/${hostileDir}`)]),
		),
		"okfit.toml": `${closed["okfit.toml"]?.replace("bundles/shared", `bundles/${hostileDir}`)}${REQUIRE_VERIFIED}`,
		...Object.fromEntries(
			Object.entries(closed)
				.filter(([key]) => key.startsWith("bundles/shared/"))
				.map(([key, text]) => [key.replace("bundles/shared/", `bundles/${hostileDir}/`), text]),
		),
		[`bundles/${hostileDir}/kit/okfit.toml`]: `${OWN_CONFIG}${REQUIRE_VERIFIED}`,
	};

	it.effect("a read-only bundle in a checkout with a hostile path is skipped on a clean line under verify --all", () =>
		within(readOnlySeed, (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--all"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.include(result.stderr, 'note: skipped bundle "kit": read-only');
				for (const line of `${result.stdout}\n${result.stderr}`.split("\n")) {
					assert.isTrue(isCleanLine(line), JSON.stringify(line));
				}
			}),
		),
	);

	it.effect("a hostile path inside a BundleReadError is cleaned where the failure is reported", () =>
		within(twoBundles({ [`team/${hostileDir}/x.md`]: note() }), (sandbox) =>
			Effect.scoped(
				Effect.gen(function* () {
					const file = join(sandbox.cwd, "team", hostileDir, "x.md");
					yield* Effect.acquireRelease(
						Effect.promise(() => chmod(file, 0o000)),
						() => Effect.promise(() => chmod(file, 0o644)),
					);
					const result = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(result.exitCode, 3, result.stderr);
					assert.include(result.stderr, "BundleReadError");
					for (const line of `${result.stdout}\n${result.stderr}`.split("\n")) {
						assert.isTrue(isCleanLine(line), JSON.stringify(line));
					}
				}),
			),
		),
	);

	it.effect("a read-only bundle under --dry-run is planned ready: it is previewed, not skipped, on clean lines", () =>
		within(readOnlySeed, (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--all", "--dry-run"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.include(result.stdout, "would verify x by human:ada");
				assert.notInclude(result.stderr, "skipped bundle");
				for (const line of `${result.stdout}\n${result.stderr}`.split("\n")) {
					assert.isTrue(isCleanLine(line), JSON.stringify(line));
				}
				assert.include(result.stdout, "vilevil".slice(0, 4));
			}),
		),
	);
});

describe("plain stale and stale --verify over several bundles", () => {
	it.effect("plain stale reports every bundle under a heading, exit 0", () =>
		within(twoBundles(), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["stale"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.deepStrictEqual(
					result.stdout.split("\n").filter((line) => line.startsWith("bundle ")),
					["bundle okf (okf)", "bundle team (team)"],
				);
				assert.include(result.stderr, "stale concepts of");
			}),
		),
	);
});

describe("a project with one present bundle and one declared but not mounted", () => {
	/** `okf` is present and holds a note to verify; `team` is declared in the local config and has no directory. */
	const oneAndGhost = (): Parameters<typeof verifySandbox>[0] => {
		const {
			"team/okfit.toml": _a,
			"team/index.md": _b,
			"team/same.md": _c,
			"team/only-team.md": _d,
			...rest
		} = twoBundles();
		return rest;
	};
	/** The same project with no `team` at all: what a one-bundle project prints. */
	const oneBundle = (): Parameters<typeof verifySandbox>[0] => {
		const { "okfit.local.toml": _local, ...rest } = oneAndGhost();
		return rest;
	};

	for (const args of [["verify", "--all"], ["verify"], ["verify", "--all", "--dry-run"]] as const) {
		it.effect(`${args.join(" ")}: stdout, stderr and exit code are those of the one-bundle project`, () =>
			Effect.gen(function* () {
				const withGhost = yield* within(oneAndGhost(), (sandbox) => run(sandbox, args));
				const alone = yield* within(oneBundle(), (sandbox) => run(sandbox, args));
				assert.strictEqual(withGhost.stdout, alone.stdout);
				assert.strictEqual(withGhost.stderr, alone.stderr);
				assert.strictEqual(withGhost.exitCode, alone.exitCode);
				assert.notInclude(withGhost.stdout, "not mounted");
			}),
		);
	}

	it.effect("verify --all over two present bundles and a ghost prints the ghost's line", () =>
		within(
			twoBundles({ "okfit.local.toml": '[bundles.team]\npath = "team"\n\n[bundles.ghost]\npath = "ghost"\n' }),
			(sandbox) =>
				Effect.gen(function* () {
					const result = yield* run(sandbox, ["verify", "--all"]);
					assert.strictEqual(result.exitCode, 0, result.stderr);
					assert.include(result.stdout, "not mounted");
				}),
		),
	);

	it.effect("stale --verify reports the one bundle alone, as the one-bundle project does", () =>
		Effect.gen(function* () {
			const withGhost = yield* within(oneAndGhost(), (sandbox) => run(sandbox, ["stale", "--verify"]));
			const alone = yield* within(oneBundle(), (sandbox) => run(sandbox, ["stale", "--verify"]));
			assert.strictEqual(withGhost.stdout, alone.stdout);
			assert.strictEqual(withGhost.stderr, alone.stderr);
			assert.strictEqual(withGhost.exitCode, alone.exitCode);
		}),
	);
});

describe("verify --type over bundles that do not all declare the type", () => {
	it.effect("skips the bundle that does not declare it with one note, acts on the rest, exits by the rest", () =>
		within(threeBundles(), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--type", "Scrap"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.strictEqual(
					result.stderr
						.split("\n")
						.filter((line) => line.startsWith("note: skipped bundle"))
						.join("\n"),
					'note: skipped bundle "team": type "Scrap" is not declared',
				);
				assert.notInclude(result.stdout, "bundle team");
				assert.include(result.stdout, "bundle okf (okf)");
				assert.include(result.stdout, "bundle vendor (vendor)");
				assert.include(yield* read(sandbox, "okf/a.md"), "human:ada");
				assert.include(yield* read(sandbox, "vendor/c.md"), "human:ada");
				assert.notInclude(yield* read(sandbox, "team/b.md"), "human:ada");
			}),
		),
	);

	it.effect("json: no envelope for the skipped bundle, the note on stderr, stdout one document", () =>
		within(threeBundles(), (sandbox) =>
			Effect.gen(function* () {
				const result = yield* run(sandbox, ["verify", "--type", "Scrap", "--format", "json"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				const envelopes = JSON.parse(result.stdout) as ReadonlyArray<{ readonly bundle: string }>;
				assert.deepStrictEqual(
					envelopes.map((envelope) => envelope.bundle),
					["okf", "vendor"],
				);
				assert.include(result.stderr, 'note: skipped bundle "team": type "Scrap" is not declared');
			}),
		),
	);

	it.effect("is a usage error (64) only when no acting bundle declares the type, with today's message", () =>
		within(threeBundles(), (sandbox) =>
			Effect.gen(function* () {
				const none = yield* run(sandbox, ["verify", "--type", "Nope"]);
				assert.strictEqual(none.exitCode, 64, none.stderr);
				assert.include(none.stderr, 'type "Nope" is not declared in the config');
				assert.notInclude(none.stderr, "skipped bundle");
				// One bundle, named: today's message and code.
				const one = yield* run(sandbox, ["verify", "--type", "Scrap", "--bundle", "team"]);
				assert.strictEqual(one.exitCode, 64, one.stderr);
				assert.include(one.stderr, 'type "Scrap" is not declared in the config');
			}),
		),
	);
});
