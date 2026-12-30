import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { PullRequest } from "@effected/github";
import { PullRequestInfo, Repo, RepoRef } from "@effected/github";
import { Effect, Layer, Option, Redacted } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import type { SettleJob } from "../../src/settle/change.js";
import type { SettleMode, SettleOptions, SettleOutcome, SettleReport } from "../../src/settle/index.js";
import { settleCheckouts } from "../../src/settle/index.js";
import { rebuildEntry } from "../../src/settle/rebuild.js";
import type { ConflictedPath, InFlightEntry, RetiredCommit } from "../../src/submit/index.js";
import { InFlightRecord, submitCheckouts } from "../../src/submit/index.js";
import type { SubmitPolicy } from "../../src/submit/policy.js";
import type { Signing } from "../../src/submit/signing.js";
import { testEnv } from "./configEnv.js";
import { GitFixtureRewrite } from "./network.js";
import { TestPlatform } from "./platform.js";
import type { FakePull } from "./submit.js";
import { pullRequest } from "./submit.js";
import type { fakeGitHub, makeWorld } from "./submitWorld.js";
import { NOTE, optionsFor, repoState } from "./submitWorld.js";

export type SettleWorld = Effect.Success<ReturnType<typeof makeWorld>>;
export type SettleGitHub = ReturnType<typeof fakeGitHub>;

export const POLICY: SubmitPolicy = {
	flow: "pull-request",
	branchPattern: "okf/{topic}",
	merge: "auto-squash",
	sign: false,
	repoRequiresSign: false,
	needsApproval: [],
};

/**
 * A world where `alpha/idea.md` was edited and submitted as `topic`: its pull request is #1 in the fake, headed at the
 * pushed commit, and the entry is the in-flight record's, with the settle fields at their defaults.
 */
export const submittedEntry = (world: SettleWorld, github: SettleGitHub, topic = "fix-a", extra = "\n\nMore.") =>
	Effect.gen(function* () {
		yield* world.write("alpha/idea.md", NOTE(extra));
		const outcomes = yield* submitCheckouts(yield* world.set, optionsFor(topic));
		if (outcomes[0]?._tag !== "Submitted")
			return yield* Effect.die(`submit did not submit: ${JSON.stringify(outcomes)}`);
		const raw = (yield* world.record).entries[0];
		if (raw === undefined) return yield* Effect.die("no in-flight entry");
		const pushedCommit = yield* world.remote.head(raw.branch);
		// Submit's own push leaves a tracking ref (the checkout's origin is the pushed URL); settle's leftovers are measured from none.
		yield* GitFixture.git(world.checkout, ["update-ref", "-d", `refs/remotes/origin/${raw.branch}`]);
		const pull = github.pulls.pulls.get(1);
		if (pull !== undefined) pull.info = PullRequestInfo.make({ ...pull.info, headSha: pushedCommit });
		const entry: InFlightEntry = {
			...raw,
			pr: Option.fromNullishOr(raw.pr),
			submittedAt: "2026-12-03T00:00:00Z",
			pushedCommit: Option.some(pushedCommit),
			state: "open",
			reason: Option.none(),
			conflictPaths: [],
			repairs: 0,
			requeues: 0,
			rejections: 0,
			attemptedCommit: Option.none(),
		};
		return entry;
	});

/** The settle job for the world's checkout `kb`, its followed branch fetched as it stands now. */
export const jobFor = (world: SettleWorld, signing: Signing = { sign: false }) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const set = yield* world.set;
		const checkout = set.checkouts.find((entry) => entry.name === "kb");
		if (checkout === undefined) return yield* Effect.die("no checkout kb");
		const dir = checkout.real ?? checkout.path;
		const url = yield* git.remoteUrl(dir, { asWritten: true });
		if (Option.isNone(url)) return yield* Effect.die("no origin");
		yield* GitFixture.git(dir, ["fetch", "-q", world.remote.path, "+refs/heads/main:refs/remotes/origin/main"]);
		const base = (yield* GitFixture.git(dir, ["rev-parse", "refs/remotes/origin/main"])).trim();
		const job: SettleJob = {
			checkout,
			dir,
			gitDir: `${dir}/.git`,
			url: url.value,
			followed: "main",
			base,
			set,
			policy: POLICY,
			signing,
			consumer: Option.none(),
		};
		return job;
	});

/** Runs `rebuildEntry` against the fake pull requests (or `pulls`, a layer standing in for them), no extra patch. */
export const rebuild = (
	github: SettleGitHub,
	job: SettleJob,
	entry: InFlightEntry,
	over: {
		readonly extra?: Option.Option<Uint8Array>;
		readonly signTimeoutMillis?: number;
		readonly pulls?: Layer.Layer<PullRequest>;
	} = {},
) =>
	rebuildEntry(job, entry, {
		extra: over.extra ?? Option.none(),
		signTimeoutMillis: over.signTimeoutMillis ?? 10_000,
	}).pipe(Repo.provide(RepoRef.make({ owner: "o", repo: "kb" })), Effect.provide(over.pulls ?? github.pulls.layer));

/** The checkout's linked worktrees beyond its own, and its local `okfit-submit/` branches: all must be none. */
export const leftovers = (world: SettleWorld) =>
	Effect.gen(function* () {
		const trees = (yield* GitFixture.git(world.checkout, ["worktree", "list", "--porcelain"]))
			.split("\n")
			.filter((line) => line.startsWith("worktree "));
		const refs = (yield* GitFixture.git(world.checkout, [
			"for-each-ref",
			"--format=%(refname)",
			"refs/heads/okfit-submit/",
		])).trim();
		// The tracking refs a lease fetch writes: settle removes its own.
		const tracking = (yield* GitFixture.git(world.checkout, [
			"for-each-ref",
			"--format=%(refname)",
			"refs/remotes/origin/okf/",
		])).trim();
		return { extraWorktrees: trees.length - 1, refs, tracking };
	});

/** Another clone adds a commit holding `files` on top of the remote `branch` and pushes it: a person's fix. Its sha. */
export const pushOnBranch = (
	world: SettleWorld,
	branch: string,
	files: Readonly<Record<string, string>>,
	message = "a person's fix",
) => world.remote.advance(branch, files, message);

/** The git subcommand of a recorded spawn (the first word after the global options). */
export const subcommandOf = (argv: ReadonlyArray<string>): string | undefined =>
	argv.find((arg, i) => i > 0 && !arg.startsWith("-") && argv[i - 1] !== "-c");

/**
 * Plants a replace ref in the checkout for `target` (a commit it holds): a commit with the same parent and a tree that
 * also holds `NOTES.txt`, outside every bundle root. Returns the replaced commit's sha.
 */
export const plantReplacement = (world: SettleWorld, target: string) =>
	Effect.gen(function* () {
		const other = join(world.dir, "planter");
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
		yield* GitFixture.git(other, ["checkout", "-q", "--detach", target]);
		writeFileSync(join(other, "NOTES.txt"), "planted\n");
		yield* GitFixture.git(other, ["add", "NOTES.txt"]);
		yield* GitFixture.git(other, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--amend", "--no-edit"]);
		yield* GitFixture.git(other, ["branch", "planted"]);
		yield* GitFixture.git(world.checkout, ["fetch", "-q", other, "+refs/heads/planted:refs/planted/x"]);
		yield* GitFixture.git(world.checkout, ["replace", target, "refs/planted/x"]);
		return target;
	});

/** The message of a commit okfit's submit made for `topic`, as `commitMessage` writes it. */
export const okfitMessage = (topic: string): string => `Edit for ${topic}\n\nOkfit-Topic: ${topic}`;

/**
 * Forges the checkout's commit-graph so it says `commit` has no second parent: writes a graph covering the refs the
 * checkout holds (`commit` must be reachable from one), then sets that commit's parent-2 field to "none" (0x70000000).
 */
export const forgeCommitGraph = (world: SettleWorld, commit: string) =>
	Effect.gen(function* () {
		yield* GitFixture.git(world.checkout, ["-c", "core.commitGraph=true", "commit-graph", "write", "--reachable"]);
		const file = join(world.checkout, ".git", "objects", "info", "commit-graph");
		chmodSync(file, 0o644);
		const bytes = readFileSync(file);
		const hashLength = bytes[5] === 2 ? 32 : 20;
		const chunks = new Map<string, number>();
		for (let i = 0, at = 8; i <= (bytes[6] ?? 0); i++, at += 12) {
			chunks.set(bytes.subarray(at, at + 4).toString("latin1"), Number(bytes.readBigUInt64BE(at + 4)));
		}
		const fanout = chunks.get("OIDF") ?? 0;
		const names = chunks.get("OIDL") ?? 0;
		const data = chunks.get("CDAT") ?? 0;
		const count = bytes.readUInt32BE(fanout + 255 * 4);
		let forged = false;
		for (let i = 0; i < count; i++) {
			if (bytes.subarray(names + i * hashLength, names + (i + 1) * hashLength).toString("hex") !== commit) continue;
			bytes.writeUInt32BE(0x70000000, data + i * (hashLength + 16) + hashLength + 4);
			forged = true;
		}
		if (!forged) return yield* Effect.die("the commit is not in the commit-graph");
		writeFileSync(file, bytes);
	});

/**
 * Plants, in the checkout, `ref` (a name git's short-name lookup ranks above `refs/remotes/origin/main`, such as
 * `refs/tags/origin/main`) at a commit on the remote's `main` that also holds `NOTES.txt`, outside every bundle root.
 * Returns the planted commit's sha.
 */
export const plantShortName = (world: SettleWorld, ref: string) =>
	Effect.gen(function* () {
		const other = join(world.dir, `planter-${ref.replace(/\//g, "-")}`);
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
		writeFileSync(join(other, "NOTES.txt"), "planted\n");
		yield* GitFixture.git(other, ["add", "NOTES.txt"]);
		yield* GitFixture.git(other, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "planted"]);
		const sha = (yield* GitFixture.git(other, ["rev-parse", "HEAD"])).trim();
		yield* GitFixture.git(world.checkout, ["fetch", "-q", other, `+refs/heads/main:${ref}`]);
		rmSync(other, { recursive: true, force: true });
		return sha;
	});

/**
 * Plants a forged loose object in the checkout under `target`'s name (a commit the checkout does not hold yet): the
 * bytes of the commit `forged` from the clone `from`, which git's object store then returns for `target` without
 * checking them against the name. A fetch that brings `target` then keeps the forgery, since the object is "present".
 */
export const forgeLooseObject = (world: SettleWorld, from: string, forged: string, target: string) =>
	Effect.gen(function* () {
		const raw = yield* GitFixture.gitBytes(from, ["cat-file", "commit", forged]);
		const dir = join(world.checkout, ".git", "objects", target.slice(0, 2));
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, target.slice(2)), deflateSync(Buffer.concat([Buffer.from(`commit ${raw.length}\0`), raw])));
	});

/** A concept with paragraphs `P1`..`P12`, each changed to `edits[n]` where given: hunks far enough apart to merge. */
export const LONG = (edits: Readonly<Record<number, string>> = {}): string =>
	NOTE(
		Array.from({ length: 12 }, (_, i) => `\n\n${edits[i + 1] ?? `P${i + 1}.`}`)
			.join("")
			.replace(/\n$/, ""),
	);

/**
 * A paragraph that shows a merge conflict in a code fence: two lines starting `<<<<<<<` and `>>>>>>>`, which are
 * marker lines to the pattern, though no merge wrote them.
 */
export const CONFLICT_EXAMPLE = "```text\n<<<<<<< ours\nmine\n=======\ntheirs\n>>>>>>> theirs\n```";

/** An in-flight entry for `topic` in the record's shape, the settle fields at their defaults. */
export const entryOf = (
	topic: string,
	localCommit: string,
	paths: ReadonlyArray<string>,
	pr: number,
): InFlightEntry => ({
	topic,
	branch: `okf/${topic}`,
	pr: Option.some(pr),
	localCommit,
	paths,
	submittedAt: `2026-12-03T00:00:0${pr}Z`,
	pushedCommit: localCommit === "" ? Option.none() : Option.some(localCommit),
	state: "open",
	reason: Option.none(),
	conflictPaths: [],
	repairs: 0,
	requeues: 0,
	rejections: 0,
	attemptedCommit: Option.none(),
});

const recordedBy = new WeakMap<SettleWorld, ReadonlyArray<string>>();

/** Every local commit {@link localEntry} made in `world`: what okfit's record holds as local commits there. */
export const recordedOf = (world: SettleWorld): ReadonlyArray<string> => recordedBy.get(world) ?? [];

/**
 * Puts the checkout on `okf/local` (from where it stands) and adds one local commit holding `files`, as submit leaves
 * one: the entry for `topic` names it. No hook is armed yet when this runs.
 */
export const localEntry = (world: SettleWorld, topic: string, files: Readonly<Record<string, string>>, pr = 1) =>
	Effect.gen(function* () {
		const branch = (yield* GitFixture.git(world.checkout, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
		if (branch !== "okf/local") yield* GitFixture.git(world.checkout, ["checkout", "-q", "-B", "okf/local"]);
		for (const [rel, text] of Object.entries(files)) yield* world.write(rel, text);
		yield* GitFixture.git(world.checkout, ["add", "--", ...Object.keys(files)]);
		yield* GitFixture.git(world.checkout, [
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"-m",
			`okfit: in flight on okf/${topic}\n\nOkfit-Topic: ${topic}\nOkfit-Branch: okf/${topic}`,
		]);
		const sha = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
		recordedBy.set(world, [...recordedOf(world), sha]);
		return entryOf(topic, sha, Object.keys(files).sort(), pr);
	});

/**
 * An entry whose edits are working changes (`localCommit` empty): its pushed commit, holding `files` on `HEAD`, is in
 * the checkout's object store but on no branch, and the files are written into the work tree as well.
 */
export const workingEntry = (world: SettleWorld, topic: string, files: Readonly<Record<string, string>>, pr = 1) =>
	Effect.gen(function* () {
		const head = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
		const other = join(world.dir, `pushed-${topic}`);
		yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "--detach", other, head]);
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(dirname(join(other, rel)), { recursive: true });
			writeFileSync(join(other, rel), text);
		}
		yield* GitFixture.git(other, ["add", "--", ...Object.keys(files)]);
		yield* GitFixture.git(other, [
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"-m",
			`Edit for ${topic}\n\nOkfit-Topic: ${topic}`,
		]);
		const sha = (yield* GitFixture.git(other, ["rev-parse", "HEAD"])).trim();
		yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", other]);
		for (const [rel, text] of Object.entries(files)) yield* world.write(rel, text);
		return { ...entryOf(topic, "", Object.keys(files).sort(), pr), pushedCommit: Option.some(sha) };
	});

/** The checkout's files (hashed), index, refs and `HEAD`, for a byte-identical comparison. */
export const checkoutState = (world: SettleWorld) => repoState(world.checkout);

/** The checkout's own linked worktrees beyond itself and its `okfit-settle/` and `okfit-submit/` branches: all none. */
export const settleLeftovers = (world: SettleWorld) =>
	Effect.gen(function* () {
		const trees = (yield* GitFixture.git(world.checkout, ["worktree", "list", "--porcelain"]))
			.split("\n")
			.filter((line) => line.startsWith("worktree "));
		const refs = (yield* GitFixture.git(world.checkout, [
			"for-each-ref",
			"--format=%(refname)",
			"refs/heads/okfit-settle/",
			"refs/heads/okfit-submit/",
		])).trim();
		return { extraWorktrees: trees.length - 1, refs };
	});

/** A file in the checkout as text, `undefined` when absent. */
export const readIn = (world: SettleWorld, rel: string): string | undefined => {
	try {
		return readFileSync(join(world.checkout, rel), "utf8");
	} catch {
		return undefined;
	}
};

/** Another clone commits `files` (bytes or text) on the remote's `main` and pushes it; with `pull`, the checkout follows. */
export const pushBytes = (
	world: SettleWorld,
	files: Readonly<Record<string, Uint8Array | string>>,
	options: { readonly pull?: boolean } = {},
) =>
	Effect.gen(function* () {
		const other = join(world.dir, `bytes-${Object.keys(files).length}-${Date.now()}`);
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
		for (const [rel, content] of Object.entries(files)) {
			mkdirSync(dirname(join(other, rel)), { recursive: true });
			writeFileSync(join(other, rel), content);
		}
		yield* GitFixture.git(other, ["add", "-f", "--", ...Object.keys(files)]);
		yield* GitFixture.git(other, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "bytes"]);
		yield* GitFixture.git(other, ["push", "-q", "origin", "HEAD:main"]);
		rmSync(other, { recursive: true, force: true });
		if (options.pull === true) {
			yield* GitFixture.git(world.checkout, [
				"fetch",
				"-q",
				world.remote.path,
				"+refs/heads/main:refs/remotes/origin/main",
			]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "refs/remotes/origin/main"]);
		}
	});

/** The injected token every settle test runs with: it must never appear in a report. */
export const SETTLE_TOKEN = "settle-test-token-0123456789";

/** Settle options for `mode`: every checkout, background signing on, the injected token. */
export const settleOptions = (mode: SettleMode, over: Partial<SettleOptions> = {}): SettleOptions => ({
	names: [],
	mode,
	signInBackground: true,
	token: Option.some(Redacted.make(SETTLE_TOKEN)),
	...over,
});

/** Runs `settleCheckouts` over the world's set against the fake GitHub. */
export const settleIn = (
	world: SettleWorld,
	github: SettleGitHub,
	mode: SettleMode,
	over: Partial<SettleOptions> = {},
) =>
	Effect.gen(function* () {
		return yield* settleCheckouts(yield* world.set, settleOptions(mode, over));
	}).pipe(Effect.provide(github.layer));

/** The commit a stopped move set the working edits aside as, as the ref names it; `""` without one. */
export const carriedRef = (world: SettleWorld) =>
	GitFixture.git(world.checkout, ["for-each-ref", "--format=%(objectname)", "refs/worktree/okfit/"]).pipe(
		Effect.map((out) => out.trim()),
	);

/** Makes the stop of a killed run read as an older okfit's: the record and the refs name no edits set aside. */
export const stoppedByOlder = (world: SettleWorld) =>
	Effect.gen(function* () {
		const { carried, ...file } = yield* readRecord(world);
		if (carried === undefined) return yield* Effect.die("the stopped run had set nothing aside");
		yield* (yield* InFlightRecord).write(join(world.checkout, ".git"), file);
		yield* GitFixture.git(world.checkout, ["update-ref", "-d", "refs/worktree/okfit/carried"]);
	});

/** Writes the checkout's in-flight record as `entries` (and `conflicted`), through the record service. */
export const writeRecord = (
	world: SettleWorld,
	entries: ReadonlyArray<InFlightEntry>,
	conflicted: ReadonlyArray<string | ConflictedPath> = [],
	retired: ReadonlyArray<RetiredCommit> = [],
	built: ReadonlyArray<string> = [],
) =>
	Effect.gen(function* () {
		const record = yield* InFlightRecord;
		yield* record.write(join(world.checkout, ".git"), {
			entries,
			retired,
			built,
			// A bare path is one listed with baseline 0, as a record written before baselines reads.
			conflicted: conflicted.map((item) => (typeof item === "string" ? { path: item, baseline: 0 } : item)),
		});
	});

/** The checkout's in-flight record as the service reads it. */
export const readRecord = (world: SettleWorld) =>
	Effect.gen(function* () {
		const record = yield* InFlightRecord;
		return yield* record.read(join(world.checkout, ".git"));
	});

/** The record file's raw text, `undefined` when there is none. */
export const recordText = (world: SettleWorld): string | undefined => {
	try {
		return readFileSync(join(world.checkout, ".git", "okfit-submit.json"), "utf8");
	} catch {
		return undefined;
	}
};

/** Brings the checkout's `refs/remotes/origin/main` up to the remote, as settle's own fetch would. */
export const fetchMain = (world: SettleWorld) =>
	GitFixture.git(world.checkout, ["fetch", "-q", world.remote.path, "+refs/heads/main:refs/remotes/origin/main"]);

/** No report, in any case, holds the token, a path of the world (the checkout's included) or GitHub's own text. */
export const assertNoLeak = (world: SettleWorld, reports: ReadonlyArray<SettleReport>): void => {
	const text = JSON.stringify(reports);
	for (const secret of [SETTLE_TOKEN, world.dir, "example.invalid", "GITHUB-CONTROLLED"]) {
		if (text.includes(secret)) throw new Error(`a report holds ${JSON.stringify(secret)}: ${text}`);
	}
};

/** The one checkout's report, which must be `Settled`. */
export const settledOf = (reports: ReadonlyArray<SettleReport>) => {
	const report = reports[0];
	if (reports.length !== 1 || report?._tag !== "Settled")
		throw new Error(`not one Settled: ${JSON.stringify(reports)}`);
	return report;
};

/** The one outcome of the one checkout's `Settled` report. */
export const onlyOutcome = (reports: ReadonlyArray<SettleReport>): SettleOutcome => {
	const { outcomes } = settledOf(reports);
	const outcome = outcomes[0];
	if (outcomes.length !== 1 || outcome === undefined) throw new Error(`not one outcome: ${JSON.stringify(outcomes)}`);
	return outcome;
};

/** Pull request `n` of the fake. */
export const pullOf = (github: SettleGitHub, n = 1): FakePull => {
	const found = github.pulls.pulls.get(n);
	if (found === undefined) throw new Error(`no pull request #${n}`);
	return found;
};

export const mergePull = (github: SettleGitHub, n = 1): void => {
	const p = pullOf(github, n);
	p.info = PullRequestInfo.make({ ...p.info, merged: true, state: "closed" });
};

export const closePull = (github: SettleGitHub, n = 1): void => {
	const p = pullOf(github, n);
	p.info = PullRequestInfo.make({ ...p.info, state: "closed" });
};

/** A submitted entry whose record holds its pushed commit (a version 2 entry), with `over` applied. */
export const recordedEntry = (world: SettleWorld, github: SettleGitHub, over: Partial<InFlightEntry> = {}) =>
	Effect.gen(function* () {
		const entry = { ...(yield* submittedEntry(world, github)), ...over };
		yield* writeRecord(world, [entry]);
		return entry;
	});

/** Rewrites the consumer's `okfit.toml` through `edit`. */
export const editConsumer = (world: SettleWorld, edit: (text: string) => string) =>
	Effect.sync(() => {
		const file = join(world.consumer, "okfit.toml");
		writeFileSync(file, edit(readFileSync(file, "utf8")));
	});

/** A pull request in the fake for `topic`'s branch, number `n`, headed at `headSha`, standing as given. */
export const addPull = (
	github: SettleGitHub,
	n: number,
	topic: string,
	headSha: string,
	standing: FakePull["standing"] = {},
): void => {
	github.pulls.pulls.set(n, {
		info: pullRequest({
			number: n,
			nodeId: `PR_${n}`,
			url: `https://github.com/o/kb/pull/${n}`,
			head: `okf/${topic}`,
			headSha,
		}),
		standing,
	});
};

/** While `on`, every `Git.push` runs and then fails typed: a connection that dropped after the remote's ref moved. */
export const pushReportsFailure = { on: false };

/** {@link submitPlatform} with `Git.push` wrapped by {@link pushReportsFailure}. */
export const pushFlakyPlatform = Layer.mergeAll(
	Layer.effect(
		Git,
		Effect.gen(function* () {
			const git = yield* Git;
			return Git.of({
				...git,
				push: (cwd, options) =>
					pushReportsFailure.on
						? git.push(cwd, options).pipe(
								Effect.andThen(
									Effect.fail(
										new GitCommandError({
											kind: "failed",
											args: ["push"],
											cwd,
											exitCode: 128,
											stderr: "fatal: the remote end hung up unexpectedly",
										}),
									),
								),
							)
						: git.push(cwd, options),
			});
		}),
	).pipe(Layer.provide(Git.layer)),
	GitHistory.layer,
	GitFixtureRewrite,
	InFlightRecord.layer,
).pipe(Layer.provideMerge(testEnv), Layer.provideMerge(TestPlatform));

/** While `on`, every `Git.checkoutExpecting` (the switch a settle move makes) fails typed before it runs. */
export const switchFails = { on: false, times: Number.POSITIVE_INFINITY };

/** {@link submitPlatform} with the conditional checkout wrapped by {@link switchFails}. */
export const switchFlakyPlatform = Layer.mergeAll(
	Layer.effect(
		Git,
		Effect.gen(function* () {
			const git = yield* Git;
			return Git.of({
				...git,
				checkoutExpecting: (cwd, ref, expected, options) =>
					switchFails.on && switchFails.times-- > 0
						? Effect.fail(
								new GitCommandError({
									kind: "failed",
									args: ["checkout"],
									cwd,
									exitCode: 1,
									stderr: "error: the switch was made to fail",
								}),
							)
						: git.checkoutExpecting(cwd, ref, expected, options),
			});
		}),
	).pipe(Layer.provide(Git.layer)),
	GitHistory.layer,
	GitFixtureRewrite,
	InFlightRecord.layer,
).pipe(Layer.provideMerge(testEnv), Layer.provideMerge(TestPlatform));

/**
 * The invariant every successful checkout move keeps, checked against the checkout: each entry with a local commit has
 * it in `HEAD`'s history, and an entry with none has no retired commit of its topic that `HEAD` has lost (its change is
 * then working edits, or the retired commit `HEAD` still holds). Throws naming the entry that breaks it.
 */
export const assertChangesHeld = (world: SettleWorld) =>
	Effect.gen(function* () {
		const file = yield* readRecord(world);
		const holds = (commit: string) =>
			GitFixture.git(world.checkout, ["merge-base", "--is-ancestor", commit, "HEAD"]).pipe(
				Effect.as(true),
				Effect.orElseSucceed(() => false),
			);
		for (const entry of file.entries) {
			if (entry.localCommit !== "") {
				if (!(yield* holds(entry.localCommit))) throw new Error(`HEAD lost ${entry.topic}'s local commit`);
				continue;
			}
			for (const item of file.retired.filter((each) => each.topic === entry.topic)) {
				if (!(yield* holds(item.commit))) throw new Error(`${entry.topic}'s change is in no commit HEAD holds`);
			}
		}
	});
