import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { makeRemote } from "../../utils/remotes.js";
import type { Sandbox } from "./fixtures.js";
import { makeSandbox } from "./fixtures.js";
import { git, run } from "./mounts.js";
import { OWN_CONFIG, note } from "./set.js";

/** A project whose checkout `kb` (read-write, a clone over a network-looking address) is mounted and clean. */
export interface SettleSandbox {
	readonly sandbox: Sandbox;
	readonly kb: string;
	readonly gitDir: string;
	/** The bare repository `kb` was cloned from. */
	readonly remote: string;
}

export const settleSandbox = (
	prefix: string,
	/** The project directory's name, for a test that needs one a shell would split. */
	project = "cwd",
): Effect.Effect<SettleSandbox, unknown, import("effect").Scope.Scope> =>
	Effect.gen(function* () {
		const made = yield* Effect.promise(() => makeSandbox(prefix));
		const sandbox = { ...made, cwd: join(dirname(made.cwd), project) };
		yield* Effect.promise(() => mkdir(sandbox.cwd, { recursive: true }));
		const remote = yield* makeRemote(
			join(dirname(sandbox.cwd), "remotes"),
			{
				"okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n\n[contribute]\n',
				"alpha/okfit.toml": OWN_CONFIG,
				"alpha/index.md": "# Index\n",
				"alpha/a.md": note(),
			},
			{ name: "kb" },
		);
		yield* Effect.promise(async () => {
			await writeFile(
				join(sandbox.cwd, "okfit.toml"),
				`repo = "acme/app"\n\n[checkouts.kb]\nrepo = "acme/kb"\nurl = "${remote.url}"\npath = "kb"\nkind = "clone"\naccess = "read-write"\n`,
			);
			await writeFile(join(sandbox.cwd, ".gitignore"), "kb/\n");
			git(sandbox.cwd, ["init", "-q", "-b", "main"]);
			git(sandbox.cwd, ["add", "-A"]);
			git(sandbox.cwd, ["commit", "-qm", "consumer"]);
		});
		const mounted = yield* run(sandbox, ["bundles", "mount"]);
		if (mounted.exitCode !== 0) return yield* Effect.fail(new Error(`mount failed: ${mounted.stderr}`));
		const kb = join(sandbox.cwd, "kb");
		return { sandbox, kb, gitDir: join(kb, ".git"), remote: fileURLToPath(remote.fileUrl) };
	});

/** An in-flight entry whose branch is not okfit's own for its topic: settle reports it without any network call. */
export const badEntry = (over: Record<string, unknown> = {}) => ({
	topic: "fix-a",
	branch: "someone-elses-branch",
	pr: 12,
	localCommit: "",
	paths: [],
	submittedAt: "2026-01-01T00:00:00.000Z",
	pushedCommit: null,
	state: "open",
	reason: null,
	conflictPaths: [],
	repairs: 0,
	requeues: 0,
	rejections: 0,
	...over,
});

export const writeRecord = (
	world: SettleSandbox,
	entries: ReadonlyArray<unknown>,
	retired: ReadonlyArray<{ readonly topic: string; readonly commit: string }> = [],
) =>
	Effect.promise(() =>
		writeFile(
			join(world.gitDir, "okfit-submit.json"),
			JSON.stringify({ version: 2, entries, conflicted: [], retired }),
		),
	);

/** A local commit on `okf/local` as okfit makes one for `topic`, adding `alpha/<topic>.md`. Its id. */
export const localCommit = (world: SettleSandbox, topic: string) =>
	Effect.promise(async () => {
		if (git(world.kb, ["rev-parse", "--abbrev-ref", "HEAD"]).trim() !== "okf/local") {
			git(world.kb, ["checkout", "-q", "-b", "okf/local"]);
		}
		await writeFile(join(world.kb, "alpha", `${topic}.md`), note(`\n\nEdit for ${topic}.`));
		git(world.kb, ["add", "-A"]);
		git(world.kb, ["commit", "-qm", `Edit for ${topic}\n\nOkfit-Topic: ${topic}\nOkfit-Branch: okf/${topic}`]);
		return git(world.kb, ["rev-parse", "HEAD"]).trim();
	});

/** The in-flight record as the file holds it. */
export const readRecord = (world: SettleSandbox) =>
	Effect.promise(
		async () =>
			JSON.parse(await readFile(join(world.gitDir, "okfit-submit.json"), "utf8")) as {
				readonly entries: ReadonlyArray<unknown>;
				readonly retired: ReadonlyArray<unknown>;
			},
	);

/** A lock file naming `pid`, written just now (so only the pid, never the age, can make it stale). */
export const writeLock = (world: SettleSandbox, pid: number) =>
	Effect.promise(() =>
		writeFile(join(world.gitDir, "okfit-settle.lock"), JSON.stringify({ pid, at: Date.now(), token: "someone" })),
	);

/** The pid of a process that has run and exited. */
export const deadPid = (): number => {
	const child = spawnSync(process.execPath, ["-e", ""]);
	if (child.pid === undefined) throw new Error("the probe child did not start");
	return child.pid;
};

/** Whether a text holds a C0 control character (other than a tab), DEL, or a Unicode line or paragraph separator. */
export const hasControl = (text: string): boolean =>
	[...text].some((char) => {
		const code = char.charCodeAt(0);
		return (code < 0x20 && code !== 0x09) || code === 0x7f || code === 0x2028 || code === 0x2029;
	});
