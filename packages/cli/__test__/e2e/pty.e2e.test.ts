/**
 * @module-tag e2e
 */

// pty end-to-end suite (#231): the interactive Ink screens driven through a
// real pseudo-terminal by the system `script`, plus a no-pty proof that the
// non-interactive path never resolves `ink` or `react`.

import { execFile } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { assert, beforeEach, describe, it } from "@effect/vitest";
import { withoutTelemetryEnv } from "./utils/env.js";
import type { Sandbox } from "./utils/fixtures.js";
import { copyFixtureInto, makeSandbox, removeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { BIN, SIBLINGS_IMPORT } from "./utils/okfit.js";
import { KEYS, limitPtyWaits, ptyAvailable, runPty } from "./utils/pty.js";
import { commit, initRepo } from "./utils/repo.js";
import { OWN_CONFIG, note, setProject } from "./utils/set.js";
import { ACTORS_REFUSE_ADA, REQUIRE_VERIFIED, twoBundles, verifyEnv, verifySandbox } from "./utils/verify-set.js";

const execFileAsync = promisify(execFile);
const TRACER = resolve(import.meta.dirname, "utils", "resolve-tracer.mjs");
const CLI_ROOT = resolve(import.meta.dirname, "..", "..");
const CLEAN_FIXTURE = resolve(CLI_ROOT, "..", "profiles", "__test__", "fixtures", "software-project");
const TIMEOUT = 60_000;

// Several tests spawn up to five times; their pty waits together end 5 s before vitest's timeout.
beforeEach(() => limitPtyWaits(TIMEOUT - 5_000));

/** The sandbox env plus a hermetic git identity (the verify actor comes from git). */
const ptyEnv = (sandbox: Sandbox): Record<string, string> => ({
	...sandbox.env,
	GIT_CONFIG_GLOBAL: join(sandbox.env.HOME ?? "", ".gitconfig"),
	GIT_CONFIG_NOSYSTEM: "1",
	OKFIT_NOW: "2026-10-09T12:00:00Z",
});

const writeIdentity = (sandbox: Sandbox) =>
	writeFile(
		join(sandbox.env.HOME ?? "", ".gitconfig"),
		"[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n[commit]\n\tgpgsign = false\n",
		"utf8",
	);

const decision = (title: string): string =>
	`---\ntype: Decision\ntitle: ${title}\ndescription: ${title}.\n---\n\n# ${title}\n`;

const exists = (path: string): Promise<boolean> =>
	access(path).then(
		() => true,
		() => false,
	);

/** An `okfit init`-scaffolded project with two unattested Decisions (require_verified). */
const verifyFixture = async (): Promise<{ sandbox: Sandbox; env: Record<string, string>; files: string[] }> => {
	const sandbox = await makeSandbox("okfit-pty-");
	await writeIdentity(sandbox);
	const env = ptyEnv(sandbox);
	const scaffold = await runPty(["init", "--human"], {
		cwd: sandbox.cwd,
		env,
		steps: [
			{ waitFor: "Bundle directory", send: KEYS.enter },
			{ waitFor: "Config file location", send: KEYS.enter },
		],
	});
	assert.strictEqual(scaffold.exitCode, 0, scaffold.output);
	const files = [join(sandbox.cwd, "okf", "decisions", "a.md"), join(sandbox.cwd, "okf", "decisions", "b.md")];
	await writeFile(files[0] as string, decision("Alpha"), "utf8");
	await writeFile(files[1] as string, decision("Beta"), "utf8");
	return { sandbox, env, files };
};

describe("no ink or react on the non-interactive path (#231)", () => {
	it(
		"--help resolves neither ink nor react",
		async () => {
			const dir = await mkdtemp(join(tmpdir(), "okfit-trace-"));
			const trace = join(dir, "trace.txt");
			try {
				await execFileAsync(process.execPath, [...SIBLINGS_IMPORT, "--import", TRACER, BIN, "--help"], {
					env: { ...withoutTelemetryEnv(process.env), OKFIT_TRACE_FILE: trace },
				});
				const specifiers = (await readFile(trace, "utf8")).split("\n").filter((line) => line !== "");
				assert.ok(specifiers.length > 0, "the tracer recorded nothing");
				const offenders = specifiers.filter((s) => /^(ink|react)(\/|$)/.test(s));
				assert.deepStrictEqual(offenders, []);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
		TIMEOUT,
	);

	it(
		"positive control: the tracer lists ink when ink is imported",
		async () => {
			const dir = await mkdtemp(join(tmpdir(), "okfit-trace-"));
			const trace = join(dir, "trace.txt");
			try {
				await execFileAsync(
					process.execPath,
					["--import", TRACER, "--input-type=module", "-e", 'await import("ink")'],
					{
						cwd: CLI_ROOT,
						env: { ...withoutTelemetryEnv(process.env), OKFIT_TRACE_FILE: trace },
					},
				);
				const specifiers = (await readFile(trace, "utf8")).split("\n");
				assert.ok(specifiers.includes("ink"), "the tracer missed an import of ink");
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
		TIMEOUT,
	);

	it.skipIf(!ptyAvailable)(
		"positive control: an interactive picker run DOES resolve ink (so the --help proof is not vacuous)",
		async () => {
			const { sandbox, env } = await verifyFixture();
			// Inside the sandbox root, so removeSandbox cleans it up.
			const trace = join(dirname(sandbox.cwd), "trace.txt");
			try {
				const run = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env: { ...env, OKFIT_TRACE_FILE: trace },
					nodeArgs: ["--import", TRACER],
					steps: [{ waitFor: "Attest which concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(run.exitCode, 130, `exit ${run.exitCode}`);
				const specifiers = (await readFile(trace, "utf8")).split("\n");
				assert.ok(
					specifiers.some((s) => s === "ink" || s.startsWith("ink/")),
					"an interactive run never resolved ink",
				);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});

describe.skipIf(!ptyAvailable)("interactive screens under a pty (#231)", () => {
	it(
		"query browse: lists concepts, switches tabs, and q exits 0; bare query opens it too, Esc exits 0 (#227)",
		async () => {
			const { sandbox, env } = await verifyFixture();
			try {
				const browse = await runPty(["query", "browse", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: /type: all/, send: KEYS.right },
						{ waitFor: /outgoing|no links/, send: "q" },
					],
				});
				assert.strictEqual(browse.exitCode, 0, browse.output);
				assert.include(browse.output, "decisions/a");

				const bare = await runPty(["query", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /type: all/, send: KEYS.esc }],
				});
				assert.strictEqual(bare.exitCode, 0, bare.output);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"query browse over several bundles: opens a concept of another bundle and follows a link back to the first",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-browse-set-");
			await writeIdentity(sandbox);
			await writeSeedInto(sandbox.cwd, {
				...setProject(),
				"private/same.md": note(),
				"bundles/shared/kit/same.md": note(),
			});
			try {
				// Rows run bundle by bundle: okf (idea), private (plan, same), kit (same, x), patterns (a). `okf`'s idea cites `kit:x.md`.
				const browse = await runPty(["query", "browse", "--human"], {
					cwd: sandbox.cwd,
					env: ptyEnv(sandbox),
					steps: [
						{ waitFor: /type: all/, send: `${KEYS.down}${KEYS.down}${KEYS.down}${KEYS.down}${KEYS.right}` },
						{ waitFor: /incoming \(1\)/, send: KEYS.enter },
						{ waitFor: /outgoing \(1\)/, send: "q" },
					],
				});
				assert.strictEqual(browse.exitCode, 0, browse.output);
				// kit's `x` shows the okf concept that points at it, labelled with its bundle; following it lands on idea,
				// whose own neighbour is kit's x
				assert.include(browse.output, "okf: idea");
				assert.include(browse.output, "kit: x");
				assert.include(browse.output, "bundle okf (okf)");
				// the id two bundles hold is listed under each, and the open one names its bundle
				assert.isAtLeast(browse.output.split("same  Idea").length - 1, 2, browse.output);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it.skipIf(process.getuid?.() === 0)(
		"query browse over several bundles: browses the ones that load and notes the one that does not, before the screen",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-browse-unreadable-");
			await writeIdentity(sandbox);
			await writeSeedInto(sandbox.cwd, setProject());
			const locked = join(sandbox.cwd, "bundles", "shared", "patterns", "a.md");
			await chmod(locked, 0o000);
			try {
				const browse = await runPty(["query", "browse", "--human"], {
					cwd: sandbox.cwd,
					env: ptyEnv(sandbox),
					steps: [{ waitFor: /type: all/, send: "q" }],
				});
				assert.strictEqual(browse.exitCode, 0, browse.output);
				const note = browse.output.indexOf('note: could not read bundle "patterns"');
				assert.isAbove(note, -1, browse.output);
				// the readable bundles are browsed, and the note came before the first frame
				assert.include(browse.output, "bundle okf (okf)");
				assert.include(browse.output, "bundle kit (bundles/shared/kit)");
				assert.notInclude(browse.output, "bundle patterns (");
				assert.isBelow(note, browse.output.indexOf("bundle okf (okf)"));
			} finally {
				await chmod(locked, 0o644);
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify picker: Space, Enter, Enter attests (dry run); Esc cancels with 130 and writes nothing",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const before = await Promise.all(files.map((f) => readFile(f, "utf8")));
				const ok = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: "Attest which concepts?", send: KEYS.space },
						{ waitFor: /◉ decisions\/a/, send: KEYS.enter },
						{ waitFor: /Attest 1 concept\(s\) as human:ada\?/, send: KEYS.enter },
					],
				});
				assert.strictEqual(ok.exitCode, 0, ok.output);
				assert.match(ok.output, /^Decision$/m);
				assert.match(ok.output, /would verify decisions\/a by human:ada/);
				assert.match(ok.output, /dry run, nothing written/);

				const cancelled = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: "Attest which concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(cancelled.exitCode, 130, cancelled.output);
				assert.match(cancelled.output, /cancelled; nothing written/);
				assert.deepStrictEqual(await Promise.all(files.map((f) => readFile(f, "utf8"))), before);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify picker on a read-only bundle: refused before the list opens (64), nothing written; a dry run still opens it",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-");
			try {
				await writeIdentity(sandbox);
				const env = ptyEnv(sandbox);
				// kit needs verifying (Note requires it) and sits in a read-only checkout
				await writeSeedInto(sandbox.cwd, {
					...setProject({ sharedAccess: "read" }),
					"bundles/shared/kit/okfit.toml": `${OWN_CONFIG}\n[types.Note]\nrequire_verified = true\n`,
					"bundles/shared/kit/y.md": note(),
				});
				const files = ["x.md", "y.md", "index.md"].map((f) => join(sandbox.cwd, "bundles/shared/kit", f));
				const before = await Promise.all(files.map((f) => readFile(f, "utf8")));
				const run = await runPty(["verify", "--human", "--bundle", "kit"], {
					cwd: sandbox.cwd,
					env,
					steps: [],
				});
				assert.strictEqual(run.exitCode, 64, run.output);
				assert.include(run.output, 'Bundle "kit" is read-only');
				assert.notInclude(run.output, "Attest which concepts?");
				const dry = await runPty(["verify", "--human", "--bundle", "kit", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: "Attest which concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(dry.exitCode, 130, dry.output);
				assert.deepStrictEqual(await Promise.all(files.map((f) => readFile(f, "utf8"))), before);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify <id> on a drifted concept with an unknown status is refused before the prompt; --stable and --draft prompt and fix it (OKF 0.3 5.4)",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const file = files[0] as string;
				const first = await runPty(["verify", "decisions/a", "--human"], { cwd: sandbox.cwd, env, steps: [] });
				assert.strictEqual(first.exitCode, 0, first.output);
				const archive = async (from: string, to: string): Promise<string> => {
					// `status` is outside the content digest, so a body edit is what makes the concept drift.
					const text = `${(await readFile(file, "utf8")).replace(from, to)}\nAn edit after the verification.\n`;
					await writeFile(file, text, "utf8");
					return text;
				};
				const refusedText = await archive("title: Alpha\n", "title: Alpha\nstatus: archived\n");

				const refused = await runPty(["verify", "decisions/a", "--human"], { cwd: sandbox.cwd, env, steps: [] });
				assert.strictEqual(refused.exitCode, 64, refused.output);
				assert.match(refused.output, /has status "archived"/);
				assert.notMatch(refused.output, /Re-verify/);
				assert.strictEqual(await readFile(file, "utf8"), refusedText);

				for (const flag of ["--stable", "--draft"] as const) {
					const fixed = await runPty(["verify", "decisions/a", flag, "--human"], {
						cwd: sandbox.cwd,
						env,
						steps: [{ waitFor: /Re-verify decisions\/a\?/, send: `y${KEYS.enter}` }],
					});
					assert.strictEqual(fixed.exitCode, 0, fixed.output);
					assert.include(await readFile(file, "utf8"), `status: ${flag.slice(2)}\n`);
					// Back to an unknown status: the next flag starts from the same refused state.
					await archive(`status: ${flag.slice(2)}\n`, "status: archived\n");
				}
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify <id> on a drifted concept shows the patch; n declines with 0 and writes nothing; y re-verifies; --no-diff and --format json never prompt",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const file = files[0] as string;
				await initRepo(sandbox.cwd, env);
				await commit(sandbox.cwd, { message: "scaffold", authoredAt: "2026-10-01T00:00:00+00:00" }, env);
				// A first verification is not drift, so nothing is shown or asked.
				const first = await runPty(["verify", "decisions/a", "--human"], { cwd: sandbox.cwd, env, steps: [] });
				assert.strictEqual(first.exitCode, 0, first.output);
				assert.notMatch(first.output, /Re-verify/);
				await writeFile(file, `${await readFile(file, "utf8")}\nAn edit after the verification.\n`, "utf8");
				const drifted = await readFile(file, "utf8");

				const json = await execFileAsync(
					process.execPath,
					[...SIBLINGS_IMPORT, BIN, "verify", "decisions/a", "--format", "json", "--dry-run"],
					{
						cwd: sandbox.cwd,
						env,
					},
				);
				assert.strictEqual(JSON.parse(json.stdout).prior_integrity, "content-changed");

				const declined = await runPty(["verify", "decisions/a", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Re-verify decisions\/a\?/, send: `n${KEYS.enter}` }],
				});
				assert.strictEqual(declined.exitCode, 0, declined.output);
				assert.match(declined.output, /\+An edit after the verification\./);
				assert.match(declined.output, /nothing written/);
				assert.strictEqual(await readFile(file, "utf8"), drifted);

				const skipped = await runPty(["verify", "decisions/a", "--human", "--no-diff", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [],
				});
				assert.strictEqual(skipped.exitCode, 0, skipped.output);
				assert.notMatch(skipped.output, /Re-verify/);

				const accepted = await runPty(["verify", "decisions/a", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Re-verify decisions\/a\?/, send: `y${KEYS.enter}` }],
				});
				assert.strictEqual(accepted.exitCode, 0, accepted.output);
				assert.notStrictEqual(await readFile(file, "utf8"), drifted);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"bare verify --at more than 5 minutes ahead is refused (64) before the picker mounts, nothing written (#503)",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const before = await Promise.all(files.map((file) => readFile(file, "utf8")));
				// control: without --at the same run mounts the picker (and Esc cancels)
				const control = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: "Attest which concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(control.exitCode, 130, control.output);

				// OKFIT_NOW is 2026-10-09T12:00:00Z: five minutes and one second ahead
				const refused = await runPty(["verify", "--human", "--at", "2026-10-09T12:05:01Z"], {
					cwd: sandbox.cwd,
					env,
					steps: [],
				});
				assert.strictEqual(refused.exitCode, 64, refused.output);
				assert.include(refused.output, "--at 2026-10-09T12:05:01Z is more than 5 minutes later than now;");
				assert.notInclude(refused.output, "Attest which concepts?");
				assert.deepStrictEqual(await Promise.all(files.map((file) => readFile(file, "utf8"))), before);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"the picker judges a left-out row's kind against OKFIT_NOW, not the wall clock",
		async () => {
			const { sandbox, env } = await verifyFixture();
			try {
				// Stamped after OKFIT_NOW (2026-10-09T12:00:00Z), with a verification between the two.
				await writeFile(
					join(sandbox.cwd, "okf", "decisions", "blocked.md"),
					"---\ntype: Decision\ntitle: Blocked\ndescription: Blocked.\nverified:\n  - by: human:bob\n    at: 2026-10-09T18:00:00Z\ngenerated:\n  by: process:sync\n  at: 2026-10-10T00:00:00Z\n---\n\n# Blocked\n",
					"utf8",
				);
				const run = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: "Attest which concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(run.exitCode, 130, `exit ${run.exitCode}`);
				assert.include(
					run.output,
					"left out decisions/blocked: generated.at 2026-10-10T00:00:00Z is later than now, and okfit sync will not re-stamp it, because the verification dated 2026-10-09T18:00:00Z would then count without a re-verification; a human must correct generated.at or that verification",
				);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify <id> on a drifted concept with --at more than 5 minutes ahead is refused (64) with no diff and no prompt (#503)",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const file = files[0] as string;
				await initRepo(sandbox.cwd, env);
				await commit(sandbox.cwd, { message: "scaffold", authoredAt: "2026-10-01T00:00:00+00:00" }, env);
				const first = await runPty(["verify", "decisions/a", "--human"], { cwd: sandbox.cwd, env, steps: [] });
				assert.strictEqual(first.exitCode, 0, first.output);
				await writeFile(file, `${await readFile(file, "utf8")}\nAn edit after the verification.\n`, "utf8");
				const drifted = await readFile(file, "utf8");

				// control: a time within the tolerance reaches the diff and the prompt
				const control = await runPty(["verify", "decisions/a", "--human", "--at", "2026-10-09T12:05:00Z"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Re-verify decisions\/a\?/, send: `n${KEYS.enter}` }],
				});
				assert.strictEqual(control.exitCode, 0, control.output);
				assert.match(control.output, /\+An edit after the verification\./);

				const refused = await runPty(["verify", "decisions/a", "--human", "--at", "2026-10-09T12:05:01Z"], {
					cwd: sandbox.cwd,
					env,
					steps: [],
				});
				assert.strictEqual(refused.exitCode, 64, refused.output);
				assert.include(refused.output, "--at 2026-10-09T12:05:01Z is more than 5 minutes later than now;");
				assert.notMatch(refused.output, /Re-verify/);
				assert.notMatch(refused.output, /\+An edit after the verification\./);
				assert.strictEqual(await readFile(file, "utf8"), drifted);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify picker with a drifted concept previews its diff (a @@ hunk) before Enter; the pick still attests",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const file = files[0] as string;
				await initRepo(sandbox.cwd, env);
				await commit(sandbox.cwd, { message: "scaffold", authoredAt: "2026-10-01T00:00:00+00:00" }, env);
				const first = await runPty(["verify", "decisions/a", "--human"], { cwd: sandbox.cwd, env, steps: [] });
				assert.strictEqual(first.exitCode, 0, first.output);
				await writeFile(file, `${await readFile(file, "utf8")}\nAn edit after the verification.\n`, "utf8");
				const drifted = await readFile(file, "utf8");

				// decisions/a sorts first, so it is highlighted and its preview is drawn before any key.
				const run = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: /@@ -\d+(,\d+)? \+\d+(,\d+)? @@/, send: KEYS.space },
						{ waitFor: /◉ decisions\/a/, send: KEYS.enter },
						{ waitFor: /Attest 1 concept\(s\) as human:ada\?/, send: KEYS.enter },
					],
				});
				assert.strictEqual(run.exitCode, 0, run.output);
				assert.match(run.output, /decisions\/a {2}stable {2}drifted/);
				assert.match(run.output, /\+An edit after the verification\./);
				assert.match(run.output, /would verify decisions\/a by human:ada/);
				assert.strictEqual(await readFile(file, "utf8"), drifted);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"verify picker with a drifted concept draws the kit's aside beside the list in a real terminal, and under it on a narrow one",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				const file = files[0] as string;
				await initRepo(sandbox.cwd, env);
				await commit(sandbox.cwd, { message: "scaffold", authoredAt: "2026-10-01T00:00:00+00:00" }, env);
				const first = await runPty(["verify", "decisions/a", "--human"], { cwd: sandbox.cwd, env, steps: [] });
				assert.strictEqual(first.exitCode, 0, first.output);
				await writeFile(file, `${await readFile(file, "utf8")}\nAn edit after the verification.\n`, "utf8");
				for (const [cols, rows] of [
					[140, 30],
					[80, 30],
				] as const) {
					const run = await runPty(["verify", "--human", "--dry-run"], {
						cwd: sandbox.cwd,
						env,
						cols,
						rows,
						steps: [{ waitFor: /@@ -\d+(,\d+)? \+\d+(,\d+)? @@/, send: KEYS.esc }],
					});
					assert.strictEqual(run.exitCode, 130, `exit ${run.exitCode}`);
					const lines = run.output.split("\n");
					// The patch is drawn: the kit's pane clipped to the room it was given, not cut or garbled by the real terminal.
					assert.isTrue(
						lines.some((line) => /\+An edit after the verification\./.test(line)),
						`patch ${cols}\n${run.output}`,
					);
					const beside = lines.some((line) => /decisions\/a {2}stable {2}drifted.*changed since/.test(line));
					// Wide: the pane shares the list's rows. Narrow: the same text sits under the list, never on its row.
					assert.strictEqual(beside, cols >= 100, `${cols} columns\n${run.output}`);
					assert.isTrue(
						lines.some((line) => /changed since /.test(line) && (cols >= 100 || line.startsWith("changed since"))),
						`changed ${cols}\n${run.output}`,
					);
					if (cols < 100) {
						// Under the list the highlighted row's detail line comes first, directly below the last row, then the pane:
						// its id, "changed since", and the patch with its hunk header and the edit intact.
						const last = lines.findLastIndex((line) => /decisions\/b {2}stable/.test(line));
						assert.isAbove(last, -1, run.output);
						assert.include(lines[last + 1] ?? "", "Alpha \u2014 Alpha.", `detail ${cols}\n${run.output}`);
						const rest = lines.slice(last + 2).map((line) => line.trim());
						const at = (needle: RegExp) => rest.findIndex((line) => needle.test(line));
						assert.strictEqual(at(/^decisions\/a$/), 0, `pane header ${cols}\n${run.output}`);
						assert.isAbove(at(/^changed since /), 0);
						assert.isAbove(at(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/), at(/^changed since /));
						assert.isAbove(at(/^\+An edit after the verification\.$/), at(/^@@/));
					}
				}
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"init wizard: Enter through both screens writes the default config; Esc on screen 2 writes none",
		async () => {
			// One registered profile means no profile screen: the wizard asks for the bundle directory and the config location.
			const sandbox = await makeSandbox("okfit-pty-init-");
			try {
				const env = ptyEnv(sandbox);
				const cancelled = await runPty(["init", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: "Bundle directory", send: KEYS.enter },
						{ waitFor: "Config file location", send: KEYS.esc },
					],
				});
				assert.strictEqual(cancelled.exitCode, 130, cancelled.output);
				assert.match(cancelled.output, /cancelled; nothing written/);
				assert.ok(!(await exists(join(sandbox.cwd, ".config", "okfit.toml"))));
				assert.ok(!(await exists(join(sandbox.cwd, "okf"))));

				const ok = await runPty(["init", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: "Bundle directory", send: KEYS.enter },
						{ waitFor: "Config file location", send: KEYS.enter },
					],
				});
				assert.strictEqual(ok.exitCode, 0, ok.output);
				assert.ok(await exists(join(sandbox.cwd, ".config", "okfit.toml")));
				assert.ok(await exists(join(sandbox.cwd, "okf", "project.md")));
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"init wizard: inside an existing project the refusal comes before any prompt (exit 64, nothing written)",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-init-");
			try {
				const env = ptyEnv(sandbox);
				await mkdir(join(sandbox.cwd, "sub"));
				await writeFile(join(sandbox.cwd, "okfit.toml"), '[bundle]\npath = "okf"\n');
				const refused = await runPty(["init", "--human"], { cwd: join(sandbox.cwd, "sub"), env });
				assert.strictEqual(refused.exitCode, 64, refused.output);
				assert.match(refused.output, /okfit\.toml/);
				assert.notMatch(refused.output, /Bundle directory|Config file location/);
				assert.ok(!(await exists(join(sandbox.cwd, "sub", ".config"))));
				assert.ok(!(await exists(join(sandbox.cwd, "sub", "okf"))));
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"0x0 pty: the picker falls back to 80x24 and renders unwrapped; Esc exits 130",
		async () => {
			const { sandbox, env } = await verifyFixture();
			try {
				const run = await runPty(["verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env,
					cols: 0,
					rows: 0,
					steps: [{ waitFor: "Attest which concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(run.exitCode, 130, `exit ${run.exitCode}`);
				assert.match(run.output, /^→ ◯ decisions\/a {2}stable$/m);
				assert.match(run.output, /^↑\/↓ move · space toggle · a toggle section · enter continue · q\/esc cancel$/m);
				assert.match(run.output, /cancelled; nothing written/);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"stale --verify: the picker lists the stale concept; Esc exits 130",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-stale-");
			try {
				await writeIdentity(sandbox);
				await copyFixtureInto(CLEAN_FIXTURE, sandbox.cwd);
				const concept = join(sandbox.cwd, "okf", "modules", "core.md");
				const original = await readFile(concept, "utf8");
				const stamped = original.replace(
					"tags: [architecture]\n---",
					"tags: [architecture]\nstale_after: 2025-01-01T00:00:00Z\n---",
				);
				assert.notStrictEqual(stamped, original);
				await writeFile(concept, stamped, "utf8");
				const run = await runPty(["stale", "--verify", "--human", "--dry-run"], {
					cwd: sandbox.cwd,
					env: ptyEnv(sandbox),
					steps: [{ waitFor: "Re-verify which stale concepts?", send: KEYS.esc }],
				});
				assert.strictEqual(run.exitCode, 130, `exit ${run.exitCode}`);
				assert.match(run.output, /modules\/core/);
				assert.match(run.output, /cancelled; nothing written/);
				assert.strictEqual(await readFile(concept, "utf8"), stamped);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"sync confirm: Esc cancels with 130 and writes nothing; Enter writes the files",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-sync-");
			try {
				await writeIdentity(sandbox);
				const env = ptyEnv(sandbox);
				await initRepo(sandbox.cwd, env);
				await runPty(["init", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: "Bundle directory", send: KEYS.enter },
						{ waitFor: "Config file location", send: KEYS.enter },
					],
				});
				await commit(sandbox.cwd, { message: "okfit init", authoredAt: "2026-09-01T00:00:00+00:00" }, env);
				const decisionFile = join(sandbox.cwd, "okf", "decisions", "example.md");
				await writeFile(
					decisionFile,
					`---\ntype: Decision\ntitle: Example\ndescription: Example.\ngenerated:\n  by: human:ada\nstatus: draft\n---\n\n# Example\n`,
					"utf8",
				);
				await commit(sandbox.cwd, { message: "add decision", authoredAt: "2026-09-02T00:00:00+00:00" }, env);
				const indexFile = join(sandbox.cwd, "okf", "decisions", "index.md");
				const beforeDecision = await readFile(decisionFile, "utf8");
				const beforeIndex = await readFile(indexFile, "utf8");

				const cancelled = await runPty(["sync", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Write \d+ file\(s\)\?/, send: KEYS.esc }],
				});
				assert.strictEqual(cancelled.exitCode, 130, cancelled.output);
				assert.match(cancelled.output, /cancelled; nothing written/);
				assert.strictEqual(await readFile(decisionFile, "utf8"), beforeDecision);
				assert.strictEqual(await readFile(indexFile, "utf8"), beforeIndex);

				const ok = await runPty(["sync", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Write \d+ file\(s\)\?/, send: KEYS.enter }],
				});
				assert.strictEqual(ok.exitCode, 0, ok.output);
				assert.notStrictEqual(await readFile(decisionFile, "utf8"), beforeDecision);
				assert.notStrictEqual(await readFile(indexFile, "utf8"), beforeIndex);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});

describe.skipIf(!ptyAvailable)("sync confirm shows the clock warning once (#509)", () => {
	const arrange = async () => {
		const sandbox = await makeSandbox("okfit-pty-clock-");
		await writeIdentity(sandbox);
		const env = ptyEnv(sandbox);
		await initRepo(sandbox.cwd, env);
		await runPty(["init", "--human"], {
			cwd: sandbox.cwd,
			env,
			steps: [
				{ waitFor: "Bundle directory", send: KEYS.enter },
				{ waitFor: "Config file location", send: KEYS.enter },
			],
		});
		await commit(sandbox.cwd, { message: "okfit init", authoredAt: "2026-09-01T00:00:00+00:00" }, env);
		const decisionFile = join(sandbox.cwd, "okf", "decisions", "example.md");
		await writeFile(
			decisionFile,
			`---\ntype: Decision\ntitle: Example\ndescription: Example.\ngenerated:\n  by: human:ada\nstatus: draft\n---\n\n# Example\n`,
			"utf8",
		);
		// A commit authored in the future: this run's clock (OKFIT_NOW) may be behind.
		await commit(sandbox.cwd, { message: "add decision", authoredAt: "2030-01-01T00:00:00+00:00" }, env);
		return { sandbox, env, decisionFile };
	};
	const occurrences = (text: string) => text.split("may be behind").length - 1;

	it(
		"the warning is on the confirm screen, and a cancel still shows it",
		async () => {
			const { sandbox, env, decisionFile } = await arrange();
			try {
				const before = await readFile(decisionFile, "utf8");
				const run = await runPty(["sync", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Write \d+ file\(s\)\?/, send: KEYS.esc }],
				});
				assert.strictEqual(run.exitCode, 130, `exit ${run.exitCode}`);
				assert.strictEqual(occurrences(run.output), 1, run.output);
				assert.strictEqual(await readFile(decisionFile, "utf8"), before);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"a confirmed run prints it once, not again after the writes",
		async () => {
			const { sandbox, env } = await arrange();
			try {
				const run = await runPty(["sync", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [{ waitFor: /Write \d+ file\(s\)\?/, send: KEYS.enter }],
				});
				assert.strictEqual(run.exitCode, 0, run.output);
				assert.strictEqual(occurrences(run.output), 1, run.output);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});

describe.skipIf(!ptyAvailable)("human report lines stay unwrapped on a narrow terminal", () => {
	it(
		"lint --human prints a long diagnostic on one physical line at 70 columns",
		async () => {
			const { sandbox, env, files } = await verifyFixture();
			try {
				await writeFile(
					files[0] as string,
					`---\ntype: Decision\ntitle: Alpha\n---\n\n[x](./does-not-exist-${"very-long-name-".repeat(6)}.md)\n`,
					"utf8",
				);
				const run = await runPty(["lint", "--human"], { cwd: sandbox.cwd, env, cols: 70 });
				const diagnostics = run.output.split("\n").filter((l) => /\b(error|warning|info) [a-z-]+ /.test(l));
				assert.ok(diagnostics.length > 0, run.output);
				const long = diagnostics.find((l) => l.length > 70);
				assert.ok(long !== undefined, `expected a diagnostic wider than 70 columns:\n${run.output}`);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});

// #343: colour on a usage error's help follows stderr's own terminal check, not stdout's.
describe.skipIf(!ptyAvailable)("usage-error help on a redirected stderr (#343)", () => {
	const ESCAPE = "\x1b[";

	it(
		"paints stderr on a terminal, the positive control for the redirected case",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-usage-");
			try {
				const result = await runPty(["validate", "--human", "--nonexistent-flag"], {
					cwd: sandbox.cwd,
					env: ptyEnv(sandbox),
					color: true,
				});
				assert.strictEqual(result.exitCode, 64);
				assert.include(result.raw, ESCAPE);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"writes no escape sequences into a redirected stderr while stdout stays on the terminal",
		async () => {
			const sandbox = await makeSandbox("okfit-pty-usage-");
			try {
				const stderrFile = join(sandbox.cwd, "err.log");
				const result = await runPty(["validate", "--human", "--nonexistent-flag"], {
					cwd: sandbox.cwd,
					env: ptyEnv(sandbox),
					color: true,
					stderrFile,
				});
				assert.strictEqual(result.exitCode, 64);
				const stderr = await readFile(stderrFile, "utf8");
				assert.include(stderr, "--nonexistent-flag");
				assert.notInclude(stderr, ESCAPE);
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});

describe.skipIf(!ptyAvailable)("the verify pickers over several bundles", () => {
	/** A sandbox of two writable bundles, `okf` and `team`, that both hold a note called `same`. */
	const twoBundleSandbox = async (over: Record<string, string> = {}) => {
		const sandbox = await verifySandbox(twoBundles(over), "okfit-pty-set-");
		return { sandbox, env: verifyEnv(sandbox) };
	};

	/**
	 * The steps that mark the `same` row of each bundle and confirm. The rows run `only-okf`, `same`, `only-team`,
	 * `same`, with the cursor on the first; `confirmText` is the question to wait for.
	 */
	const markBoth = (confirmText: string | RegExp, title: string, before?: () => Promise<void>) => [
		{ waitFor: title, send: KEYS.down },
		{ waitFor: /→ ◯ same/, send: KEYS.space },
		{ waitFor: /→ ◉ same/, send: KEYS.down },
		{ waitFor: /→ ◯ only-team/, send: KEYS.down },
		{ waitFor: /→ ◯ same/, send: KEYS.space },
		{ waitFor: /→ ◉ same/, send: KEYS.enter },
		{ waitFor: confirmText, send: KEYS.enter, ...(before === undefined ? {} : { before }) },
	];

	it(
		"bare verify over two bundles writes each selection in its own bundle, the same id in both",
		async () => {
			const { sandbox, env } = await twoBundleSandbox();
			try {
				const run = await runPty(["verify", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: markBoth(/Attest 2 concept\(s\) in 2 bundle\(s\)\?/, "Attest which concepts?"),
				});
				assert.strictEqual(run.exitCode, 0, run.output);
				assert.include(run.output, "bundle okf (okf)  (verifying as human:ada)");
				assert.include(run.output, "bundle team (team)  (verifying as human:ada)");
				const lines = run.output.split("\n").filter((line) => line.startsWith("bundle "));
				assert.isAtLeast(lines.length, 2);
				for (const file of ["okf/same.md", "team/same.md"]) {
					assert.include(await readFile(join(sandbox.cwd, file), "utf8"), "human:ada", file);
				}
				for (const file of ["okf/only-okf.md", "team/only-team.md"]) {
					assert.notInclude(await readFile(join(sandbox.cwd, file), "utf8"), "human:ada", file);
				}
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"a concept deleted after the list was drawn is skipped; the later bundle is still written (#605)",
		async () => {
			const { sandbox, env } = await twoBundleSandbox();
			try {
				const run = await runPty(["verify", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: markBoth(/Attest 2 concept\(s\) in 2 bundle\(s\)\?/, "Attest which concepts?", () =>
						rm(join(sandbox.cwd, "okf/same.md")),
					),
				});
				assert.strictEqual(run.exitCode, 0, run.output);
				assert.include(await readFile(join(sandbox.cwd, "team/same.md"), "utf8"), "human:ada");
				assert.include(run.output, "verified same by human:ada");
				assert.include(run.output, "skipped same: changed or was removed since it was shown");
				assert.include(run.output, "bundle team (team)\nverified same by human:ada");
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"a bundle deleted after the list was drawn fails alone; the later bundle is still written",
		async () => {
			const { sandbox, env } = await twoBundleSandbox();
			try {
				const run = await runPty(["verify", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: markBoth(/Attest 2 concept\(s\) in 2 bundle\(s\)\?/, "Attest which concepts?", () =>
						rm(join(sandbox.cwd, "okf"), { recursive: true }),
					),
				});
				// the first bundle fails (exit 3, its typed failure under its heading); the second is written
				assert.strictEqual(run.exitCode, 3, run.output);
				assert.include(await readFile(join(sandbox.cwd, "team/same.md"), "utf8"), "human:ada");
				assert.include(run.output, "verified same by human:ada");
				assert.match(run.output, /bundle okf \(okf\)\nerror: /);
				assert.include(run.output, "bundle team (team)\nverified same by human:ada");
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"a bundle that refuses the user is a line below the list, the others are written, and its code is the exit",
		async () => {
			const { sandbox, env } = await twoBundleSandbox({
				"team/okfit.toml": `${OWN_CONFIG}${REQUIRE_VERIFIED}${ACTORS_REFUSE_ADA}`,
			});
			try {
				const run = await runPty(["verify", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: "Attest which concepts?", send: KEYS.space },
						{ waitFor: /→ ◉ only-okf/, send: KEYS.enter },
						{ waitFor: /Attest 1 concept\(s\) in 1 bundle\(s\)\?/, send: KEYS.enter },
					],
				});
				assert.strictEqual(run.exitCode, 64, run.output);
				assert.include(run.output, "bundle team (team)  cannot verify: human:ada is not in [actors].humans");
				assert.include(await readFile(join(sandbox.cwd, "okf/only-okf.md"), "utf8"), "human:ada");
				assert.notInclude(await readFile(join(sandbox.cwd, "team/same.md"), "utf8"), "human:ada");
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"stale --verify reports every bundle and re-verifies a stale concept in each, rolling stale_after in both",
		async () => {
			const stale = (title: string) =>
				`---\ntype: Note\ntitle: ${title}\nstale_after: 2026-01-01T00:00:00Z\n---\n\n# ${title}\n`;
			const { sandbox, env } = await twoBundleSandbox({ "okf/old.md": stale("Old"), "team/older.md": stale("Older") });
			try {
				const run = await runPty(["stale", "--verify", "--human"], {
					cwd: sandbox.cwd,
					env,
					steps: [
						{ waitFor: "Re-verify which stale concepts?", send: KEYS.space },
						{ waitFor: /→ ◉ old/, send: KEYS.down },
						{ waitFor: /→ ◯ older/, send: KEYS.space },
						{ waitFor: /→ ◉ older/, send: KEYS.enter },
						{ waitFor: /Attest 2 concept\(s\) in 2 bundle\(s\)\?/, send: KEYS.enter },
					],
				});
				assert.strictEqual(run.exitCode, 0, run.output);
				assert.include(run.output, "bundle okf (okf)");
				assert.include(run.output, "bundle team (team)");
				for (const file of ["okf/old.md", "team/older.md"]) {
					const text = await readFile(join(sandbox.cwd, file), "utf8");
					assert.include(text, "human:ada", file);
					assert.notInclude(text, "stale_after: 2026-01-01T00:00:00Z", file);
				}
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});

describe.skipIf(!ptyAvailable)("cancelling and refusing in the several-bundle picker", () => {
	it(
		"q and Esc write nothing in any bundle and exit 130, even with a refused bundle in the list",
		async () => {
			const sandbox = await verifySandbox(
				twoBundles({ "team/okfit.toml": `${OWN_CONFIG}${REQUIRE_VERIFIED}${ACTORS_REFUSE_ADA}` }),
				"okfit-pty-cancel-",
			);
			const env = verifyEnv(sandbox);
			try {
				const files = ["okf/same.md", "okf/only-okf.md", "team/same.md", "team/only-team.md"];
				const before = await Promise.all(files.map((f) => readFile(join(sandbox.cwd, f), "utf8")));
				for (const key of ["q", KEYS.esc]) {
					const run = await runPty(["verify", "--human"], {
						cwd: sandbox.cwd,
						env,
						steps: [
							{ waitFor: "Attest which concepts?", send: KEYS.space },
							{ waitFor: /→ ◉ only-okf/, send: key },
						],
					});
					assert.strictEqual(run.exitCode, 130, run.output);
					assert.include(run.output, "cancelled; nothing written");
					assert.deepStrictEqual(await Promise.all(files.map((f) => readFile(join(sandbox.cwd, f), "utf8"))), before);
				}
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"stale --verify: a bundle whose [actors] refuses the user is a line in the picker; the other is written; the exit is its code",
		async () => {
			const stale = (title: string) =>
				`---\ntype: Note\ntitle: ${title}\nstale_after: 2026-01-01T00:00:00Z\n---\n\n# ${title}\n`;
			const sandbox = await verifySandbox(
				twoBundles({
					"okf/old.md": stale("Old"),
					"team/older.md": stale("Older"),
					"team/okfit.toml": `${OWN_CONFIG}${REQUIRE_VERIFIED}${ACTORS_REFUSE_ADA}`,
				}),
				"okfit-pty-stale-refuse-",
			);
			try {
				const run = await runPty(["stale", "--verify", "--human"], {
					cwd: sandbox.cwd,
					env: verifyEnv(sandbox),
					steps: [
						{ waitFor: "Re-verify which stale concepts?", send: KEYS.space },
						{ waitFor: /→ ◉ old/, send: KEYS.enter },
						{ waitFor: /Attest 1 concept\(s\)/, send: KEYS.enter },
					],
				});
				assert.strictEqual(run.exitCode, 64, run.output);
				assert.include(run.output, "bundle team (team)  cannot verify: human:ada is not in [actors].humans");
				const old = await readFile(join(sandbox.cwd, "okf/old.md"), "utf8");
				assert.include(old, "human:ada");
				assert.notInclude(old, "stale_after: 2026-01-01T00:00:00Z");
				assert.notInclude(await readFile(join(sandbox.cwd, "team/older.md"), "utf8"), "human:ada");
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);

	it(
		"stale --verify where no bundle is readable is the usage error (64), not exit 0 with only the unavailable lines",
		async () => {
			const sandbox = await verifySandbox(
				{
					"okfit.toml": '[bundle]\npath = "missing"\nprofile = "none"\n',
					"okfit.local.toml": '[bundles.other]\npath = "also-missing"\n',
				},
				"okfit-pty-stale-none-",
			);
			try {
				const run = await runPty(["stale", "--verify", "--human"], {
					cwd: sandbox.cwd,
					env: verifyEnv(sandbox),
					steps: [],
				});
				assert.strictEqual(run.exitCode, 64, run.output);
				assert.include(run.output, "no bundle of this project is mounted");
			} finally {
				await removeSandbox(sandbox);
			}
		},
		TIMEOUT,
	);
});
