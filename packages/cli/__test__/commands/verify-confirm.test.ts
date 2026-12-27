import { execFileSync } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { assert, describe, it } from "@effect/vitest";
import { CliEnv, CliExit, CliLinks } from "@effected/cli-kit";
import { CliUiTest } from "@effected/cli-kit/ui/testing";
import { Git } from "@effected/git";
import { ActorPattern, OkfitConfig } from "@okfit/core";
import { Now, VerifyConceptNotFoundError, VerifyStatusUnknownError, inspectDrift } from "@okfit/engine";
import { HumanActorNotAllowedError } from "@okfit/profiles";
import { DateTime, Effect, Fiber, Layer, Schema } from "effect";
import { Command } from "effect/cli";
import { verifyCommand } from "../../src/commands/verify.js";
import { confirmReverify } from "../../src/commands/verify-confirm.js";
import { cliPlatform } from "../utils/cliPlatform.js";
import { FILES, appendLine, read, withBundle } from "../utils/picker.js";
import { TestPlatform } from "../utils/platform.js";

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" };

const git = (cwd: string, args: ReadonlyArray<string>, date?: string): void => {
	execFileSync("git", [...args], {
		cwd,
		env: date === undefined ? GIT_ENV : { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
		stdio: "pipe",
	});
};

/** `decisions/c` is bound at 2026-09-01; this commits it the day before, then edits its body, so it has drifted. */
const driftedRepo = (root: string, file = "decisions/c.md") =>
	Effect.gen(function* () {
		git(root, ["-c", "init.defaultBranch=main", "init", "-q"]);
		git(root, ["config", "user.name", "Ada"]);
		git(root, ["config", "user.email", "ada@example.com"]);
		git(root, ["config", "commit.gpgsign", "false"]);
		git(root, ["add", "-A"]);
		git(root, ["commit", "-q", "-m", "bundle"], "2026-08-31T00:00:00Z");
		yield* appendLine(root, file, "A new sentence.");
	});

const layer = Git.layer.pipe(Layer.provideMerge(TestPlatform));

const NOW = DateTime.makeUnsafe("2026-10-10T00:00:00Z");

/** The text of `decisions/c` as it is on disk now, as an inspection gives it. */
const sourceNow = (root: string, status?: "stable") =>
	inspectDrift({
		id: "decisions/c",
		bundleRoot: root,
		config: OkfitConfig.DEFAULTS,
		now: NOW,
		...(status === undefined ? {} : { status }),
	}).pipe(
		Effect.map(({ source }) => source),
		Effect.provide(layer),
	);

/** What printing a patch reads of the terminal. */
const terminal = Layer.mergeAll(CliEnv.layerTest({ audience: "human" }), CliLinks.layerTest("off"));

const start = (
	root: string,
	interactive: boolean,
	extra: { noDiff?: boolean; dryRun?: boolean; id?: string; config?: OkfitConfig; status?: "stable" | "draft" } = {},
) =>
	Effect.gen(function* () {
		const session = yield* CliUiTest.session({ interactive });
		const fiber = yield* Effect.forkScoped(
			confirmReverify({
				id: extra.id ?? "decisions/c",
				bundleRoot: root,
				projectRoot: root,
				config: extra.config ?? OkfitConfig.DEFAULTS,
				now: NOW,
				noDiff: extra.noDiff ?? false,
				dryRun: extra.dryRun ?? false,
				...(extra.status === undefined ? {} : { status: extra.status }),
			}).pipe(Effect.provide(session.layer), Effect.provide(Layer.mergeAll(layer, terminal))),
		);
		return { session, fiber };
	});

describe("confirmReverify", () => {
	it.live("a drifted concept shows the patch and asks; n then enter declines", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* driftedRepo(root);
					const { session, fiber } = yield* start(root, true);
					const confirm = yield* session.next({ contains: "Re-verify decisions/c?" });
					const out = yield* session.stdout;
					assert.include(out, "+A new sentence.");
					assert.include(out, "changed since");
					yield* confirm.type("n");
					yield* confirm.press("enter");
					assert.deepStrictEqual(yield* Fiber.join(fiber), { proceed: false });
				}),
			),
		),
	);

	it.live("y then enter proceeds with the text on screen, not of the file at the answer (#605)", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* driftedRepo(root);
					const { session, fiber } = yield* start(root, true);
					const confirm = yield* session.next({ contains: "Re-verify decisions/c?" });
					const source = yield* sourceNow(root);
					yield* appendLine(root, "decisions/c.md", "Typed while the prompt was up.");
					yield* confirm.type("y");
					yield* confirm.press("enter");
					assert.deepStrictEqual(yield* Fiber.join(fiber), { proceed: true, shown: source, shownCited: new Map() });
					assert.notStrictEqual(yield* sourceNow(root), source);
				}),
			),
		),
	);

	it.live("--no-diff, --dry-run, a non-interactive run and a concept that has not drifted never prompt", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* driftedRepo(root);
					for (const [interactive, extra] of [
						[true, { noDiff: true }],
						[true, { dryRun: true }],
						[false, {}],
						[true, { id: "decisions/b" }],
					] as const) {
						const { session, fiber } = yield* start(root, interactive, extra);
						assert.deepStrictEqual(yield* Fiber.join(fiber), { proceed: true });
						assert.notInclude(yield* session.stdout, "Re-verify");
						assert.notInclude(yield* session.stdout, "+A new sentence.");
					}
				}),
			),
		),
	);

	it.live("a drifted concept outside a repository says why there is no patch, and still asks", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* Effect.promise(() => appendFile(join(root, "decisions", "c.md"), "\nA new sentence.\n"));
					// Outside a repository there is no user.name; okfit.actor supplies the identity through git's env config.
					yield* Effect.acquireUseRelease(
						Effect.sync(() => {
							const saved = [
								process.env.GIT_CONFIG_COUNT,
								process.env.GIT_CONFIG_KEY_0,
								process.env.GIT_CONFIG_VALUE_0,
							];
							process.env.GIT_CONFIG_COUNT = "1";
							process.env.GIT_CONFIG_KEY_0 = "okfit.actor";
							process.env.GIT_CONFIG_VALUE_0 = "human:ada";
							return saved;
						}),
						() =>
							Effect.gen(function* () {
								const { session, fiber } = yield* start(root, true);
								const confirm = yield* session.next({ contains: "Re-verify decisions/c?" });
								assert.include(yield* session.stdout, "no baseline to compare: not-a-repository");
								yield* confirm.type("n");
								yield* confirm.press("enter");
								assert.deepStrictEqual(yield* Fiber.join(fiber), { proceed: false });
							}),
						(saved) =>
							Effect.sync(() => {
								const keys = ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"] as const;
								keys.forEach((key, index) => {
									const value = saved[index];
									if (value === undefined) delete process.env[key];
									else process.env[key] = value;
								});
							}),
					);
				}),
			),
		),
	);

	it.live("an unlisted human is refused before any patch or prompt is shown", () =>
		withBundle(FILES, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* driftedRepo(root);
					const config: OkfitConfig = {
						...OkfitConfig.DEFAULTS,
						actors: { humans: [Schema.decodeUnknownSync(ActorPattern)("human:grace")] },
					};
					const { session, fiber } = yield* start(root, true, { config });
					const exit = yield* Fiber.await(fiber);
					assert.isTrue(exit._tag === "Failure");
					const out = yield* session.stdout;
					assert.notInclude(out, "Re-verify");
					assert.notInclude(out, "+A new sentence.");
					assert.notInclude(out, "changed since");
					if (exit._tag === "Failure") {
						const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
						assert.instanceOf(failure?._tag === "Fail" ? failure.error : undefined, HumanActorNotAllowedError);
					}
				}),
			),
		),
	);
});

describe("confirmReverify and a status outside the vocabulary (OKF 0.3 5.4)", () => {
	/** `FILES` with `decisions/c` (drifted once edited) carrying `status`. */
	const withStatus = (status: string): typeof FILES =>
		FILES.map(([name, text]) =>
			name === "decisions/c.md"
				? [name, text.replace("title: Gamma\n", `title: Gamma\nstatus: ${status}\n`)]
				: [name, text],
		);

	it.live("refuses before the diff and the prompt; --stable, and the same concept at status stable, still prompt", () =>
		Effect.gen(function* () {
			yield* withBundle(withStatus("archived"), (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						yield* driftedRepo(root);
						const { session, fiber } = yield* start(root, true);
						const exit = yield* Fiber.await(fiber);
						assert.isTrue(exit._tag === "Failure");
						if (exit._tag === "Failure") {
							const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
							const error = failure?._tag === "Fail" ? failure.error : undefined;
							assert.instanceOf(error, VerifyStatusUnknownError);
							assert.strictEqual((error as VerifyStatusUnknownError).status, "archived");
						}
						const out = yield* session.stdout;
						assert.notInclude(out, "Re-verify");
						assert.notInclude(out, "+A new sentence.");
						assert.notInclude(out, "changed since");
					}),
				),
			);
			// control: --stable replaces the status, so the drifted concept is shown and asked about
			yield* withBundle(withStatus("archived"), (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						yield* driftedRepo(root);
						const { session, fiber } = yield* start(root, true, { status: "stable" });
						const confirm = yield* session.next({ contains: "Re-verify decisions/c?" });
						yield* confirm.type("y");
						yield* confirm.press("enter");
						assert.deepStrictEqual(yield* Fiber.join(fiber), {
							proceed: true,
							shown: yield* sourceNow(root, "stable"),
							shownCited: new Map(),
						});
					}),
				),
			);
			// control: the same concept once its status is stable
			yield* withBundle(withStatus("stable"), (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						yield* driftedRepo(root);
						const { session, fiber } = yield* start(root, true);
						const confirm = yield* session.next({ contains: "Re-verify decisions/c?" });
						yield* confirm.type("y");
						yield* confirm.press("enter");
						assert.deepStrictEqual(yield* Fiber.join(fiber), {
							proceed: true,
							shown: yield* sourceNow(root),
							shownCited: new Map(),
						});
					}),
				),
			);
		}),
	);
});

describe("okfit verify <id> with the prompt up (#605)", () => {
	/** `FILES` as the `okf` bundle of a project, whose own config keeps a developer's user-level one out of the run. */
	const PROJECT = [
		["okfit.toml", "schema = 1\n"] as const,
		...FILES.map(([name, text]) => [`okf/${name}`, text] as const),
	];

	/** Runs the command itself on `okf/decisions/c.md`, runs `edit` while its prompt is up, and answers yes. */
	const answerYes = (root: string, edit: Effect.Effect<void>) =>
		Effect.gen(function* () {
			yield* driftedRepo(root, "okf/decisions/c.md");
			const session = yield* CliUiTest.session({ interactive: true });
			const fiber = yield* Effect.forkScoped(
				Command.runWith(verifyCommand, { version: "0.0.0" })(["decisions/c", "--root", root]).pipe(
					Effect.provideService(Now, NOW),
					Effect.provide(session.layer),
					Effect.provide(
						Layer.mergeAll(CliEnv.layerTest({ audience: "human" }), CliLinks.layerTest("off"), CliExit.layer),
					),
					Effect.provide(cliPlatform),
				),
			);
			const confirm = yield* session.next({ contains: "Re-verify decisions/c?" });
			yield* edit;
			yield* confirm.type("y");
			yield* confirm.press("enter");
			return yield* Fiber.await(fiber);
		});

	it.live("refuses a concept edited while the prompt was up, and verifies one that was not", () =>
		Effect.gen(function* () {
			yield* withBundle(PROJECT, (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const exit = yield* answerYes(
							root,
							appendLine(root, "okf/decisions/c.md", "Typed while the prompt was up."),
						);
						const failure = exit._tag === "Failure" ? exit.cause.reasons.find((r) => r._tag === "Fail") : undefined;
						const error = failure?._tag === "Fail" ? failure.error : undefined;
						assert.instanceOf(error, VerifyConceptNotFoundError);
						assert.strictEqual((error as VerifyConceptNotFoundError).reason, "changed-since-shown");
						const text = yield* read(root, "okf/decisions/c.md");
						assert.include(text, "Typed while the prompt was up.");
						assert.notInclude(text, "2026-10-10");
					}),
				),
			);
			// An edit to the status alone counts too, although the content digest leaves it out.
			yield* withBundle(PROJECT, (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const deprecate = Effect.promise(async () => {
							const file = join(root, "okf/decisions/c.md");
							const text = await readFile(file, "utf8");
							await writeFile(file, text.replace("title: Gamma\n", "title: Gamma\nstatus: deprecated\n"));
						});
						const exit = yield* answerYes(root, deprecate);
						assert.strictEqual(exit._tag, "Failure");
						assert.include(String(exit), "changed or was removed since it was shown");
						const text = yield* read(root, "okf/decisions/c.md");
						assert.include(text, "status: deprecated");
						assert.notInclude(text, "2026-10-10");
					}),
				),
			);
			yield* withBundle(PROJECT, (root) =>
				Effect.scoped(
					Effect.gen(function* () {
						const exit = yield* answerYes(root, Effect.void);
						assert.strictEqual(exit._tag, "Success");
						assert.include(yield* read(root, "okf/decisions/c.md"), "at: 2026-10-10T00:00:00Z");
					}),
				),
			);
		}),
	);
});

describe("okfit verify <id> on a concept that cites code that changed (#449)", () => {
	const PROJECT = [
		["okfit.toml", "schema = 1\n[types.Decision]\nrequire_verified = true\n"] as const,
		["okf/index.md", "# Index\n"] as const,
		[
			"okf/limit.md",
			"---\ntype: Decision\ntitle: Limit\nsources:\n  - resource: ../src/limit.ts\n---\n\nThe limit is five.\n",
		] as const,
		["src/limit.ts", "export const LIMIT = 5;\n"] as const,
	];
	const FIRST = DateTime.makeUnsafe("2026-10-01T00:00:00Z");

	const run = (
		root: string,
		args: ReadonlyArray<string>,
		at: DateTime.Utc,
		interactive: boolean,
		size: { readonly columns?: number; readonly rows?: number } = {},
	) =>
		Effect.gen(function* () {
			const session = yield* CliUiTest.session({ interactive, ...size });
			const fiber = yield* Effect.forkScoped(
				Command.runWith(verifyCommand, { version: "0.0.0" })([...args, "--root", root]).pipe(
					Effect.provideService(Now, at),
					Effect.provide(session.layer),
					Effect.provide(
						Layer.mergeAll(CliEnv.layerTest({ audience: "human" }), CliLinks.layerTest("off"), CliExit.layer),
					),
					Effect.provide(cliPlatform),
				),
			);
			return { session, fiber };
		});

	/** The project, committed and verified, with the limit changed since; the new line holds an escape sequence. */
	const changed = (root: string) =>
		Effect.gen(function* () {
			git(root, ["-c", "init.defaultBranch=main", "init", "-q"]);
			git(root, ["config", "user.name", "Ada"]);
			git(root, ["config", "user.email", "ada@example.com"]);
			git(root, ["config", "commit.gpgsign", "false"]);
			git(root, ["add", "-A"]);
			git(root, ["commit", "-q", "-m", "project"], "2026-09-30T00:00:00Z");
			const { fiber } = yield* run(root, ["limit"], FIRST, false);
			yield* Fiber.join(fiber);
			yield* Effect.promise(() => writeFile(join(root, "src/limit.ts"), "export const LIMIT = 6; // \u001b[31mred\n"));
		});

	it.live("shows the patch of the cited file, nothing hidden, and records it on a yes", () =>
		withBundle(PROJECT, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* changed(root);
					const { session, fiber } = yield* run(root, ["limit"], NOW, true);
					const confirm = yield* session.next({ contains: "Re-verify limit?" });
					const out = yield* session.stdout;
					assert.include(out, "limit cites ../src/limit.ts, which changed since it was verified");
					assert.include(out, "-export const LIMIT = 5;");
					assert.include(stripVTControlCharacters(out), "+export const LIMIT = 6; // <U+001B>[31mred");
					assert.notInclude(out, "\u001b[31mred");
					yield* confirm.type("y");
					yield* confirm.press("enter");
					assert.strictEqual((yield* Fiber.await(fiber))._tag, "Success");
					assert.include(yield* read(root, "okf/limit.md"), "at: 2026-10-10T00:00:00Z");
				}),
			),
		),
	);

	it.live("refuses when the cited file changes while the prompt is up", () =>
		withBundle(PROJECT, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* changed(root);
					const { session, fiber } = yield* run(root, ["limit"], NOW, true);
					const confirm = yield* session.next({ contains: "Re-verify limit?" });
					yield* Effect.promise(() => writeFile(join(root, "src/limit.ts"), "export const LIMIT = 7;\n"));
					yield* confirm.type("y");
					yield* confirm.press("enter");
					assert.include(String(yield* Fiber.await(fiber)), "or code it cites did");
					assert.notInclude(yield* read(root, "okf/limit.md"), "2026-10-10");
				}),
			),
		),
	);

	it.live("the picker previews the patch of the cited file, and writes what was shown", () =>
		withBundle(PROJECT, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* changed(root);
					const { session, fiber } = yield* run(root, [], NOW, true);
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const frame = yield* list.plainFrame;
					assert.include(frame, "limit  stable  code changed");
					assert.include(frame, "../src/limit.ts: changed since");
					assert.include(frame, "+export const LIMIT = 6; // <U+001B>[31mred");
					yield* list.press("space", "enter");
					const confirm = yield* session.next({ contains: "Attest 1 concept(s)" });
					yield* confirm.press("enter");
					assert.strictEqual((yield* Fiber.await(fiber))._tag, "Success");
					assert.include(yield* read(root, "okf/limit.md"), "at: 2026-10-10T00:00:00Z");
				}),
			),
		),
	);

	it.live("a pane too short for every patch counts the changed files it leaves out", () => {
		const files = ["one", "two", "three", "four"];
		const project = PROJECT.map(([path, text]) =>
			path === "okf/limit.md"
				? ([
						path,
						text.replace(
							"../src/limit.ts\n",
							`../src/limit.ts\n${files.map((f) => `  - resource: ../src/${f}.ts\n`).join("")}`,
						),
					] as const)
				: ([path, text] as const),
		);
		const code = (n: number) => Array.from({ length: 6 }, (_, i) => `export const V${i} = ${n};\n`).join("");
		return withBundle([...project, ...files.map((f) => [`src/${f}.ts`, code(1)] as const)], (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* changed(root);
					for (const f of files) yield* Effect.promise(() => writeFile(join(root, `src/${f}.ts`), code(2)));
					const { session, fiber } = yield* run(root, [], NOW, true, { columns: 140, rows: 20 });
					const list = yield* session.next({ contains: "Attest which concepts?" });
					const frame = yield* list.plainFrame;
					assert.include(frame, "../src/limit.ts: changed since");
					assert.match(frame, /\d more changed file\(s\); okfit verify <id> shows them all/);
					assert.notInclude(frame, "../src/four.ts: changed since");
					yield* list.press("escape");
					yield* Fiber.await(fiber);
				}),
			),
		);
	});

	it.live("--no-diff verifies without showing or asking", () =>
		withBundle(PROJECT, (root) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* changed(root);
					const { session, fiber } = yield* run(root, ["limit", "--no-diff"], NOW, true);
					yield* Fiber.join(fiber);
					assert.notInclude(yield* session.stdout, "which changed since");
					assert.include(yield* read(root, "okf/limit.md"), "at: 2026-10-10T00:00:00Z");
				}),
			),
		),
	);
});
