/**
 * A random walk over one checkout: a user who edits, git commands of theirs, a followed branch that moves, pull requests
 * that merge, close or fail, and okfit runs that are killed at a random step. After each step the walk checks that no
 * line the user wrote is gone, that no push took a part of a change out unasked, that nothing okfit set aside was
 * pushed, that a second settle changes nothing, and at the end that okfit's own printed commands lead out.
 *
 * Every user line holds a token of its own (`U<n>z`), so "is it still there" is a search for the token.
 */
import { execFile } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Git } from "@effected/git";
import { PullRequestInfo } from "@effected/github";
import { Cause, Effect, Exit, FileSystem, Option } from "effect";
import { settleNext } from "../../src/settle/outcome.js";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { InFlightRecord, submitCheckouts } from "../../src/submit/index.js";
import { KILLED } from "./settleCrash.js";
import type { SettleGitHub, SettleWorld } from "./settleWorld.js";
import { readRecord, settleIn } from "./settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor } from "./submitWorld.js";

/** A small seeded generator (mulberry32): the same seed gives the same walk. */
export const randomOf = (seed: number) => {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		below: (n: number) => Math.floor(next() * n),
		chance: (p: number) => next() < p,
		pick: <A>(items: ReadonlyArray<A>): A => items[Math.floor(next() * items.length)] as A,
	};
};
type Random = ReturnType<typeof randomOf>;

export type StepKind = (typeof WEIGHTS)[number][0];
export interface Step {
	readonly kind: StepKind;
	readonly seed: number;
}

/** What a step does, and how often it is drawn. */
const WEIGHTS = [
	["edit", 22],
	["upstream", 6],
	["upstreamClash", 6],
	["submitA", 7],
	["submitB", 5],
	["settle", 7],
	["killSettle", 18],
	["killSubmit", 14],
	// Only where `stepsOf` puts it.
	["killSwitched", 0],
	["remoteOnly", 3],
	["merge", 5],
	["close", 2],
	["failCheck", 6],
	["passCheck", 2],
	["approval", 2],
	["resolve", 9],
	["restore", 3],
	["killRestore", 2],
	["stage", 4],
	["gitRestore", 5],
	["gitSwitch", 3],
	["gitCommit", 2],
	["gitBack", 2],
	["dropBackup", 2],
] as const;

/** The steps of a walk: every one with a seed of its own, so taking one out leaves the others as they were. */
export const stepsOf = (seed: number): ReadonlyArray<Step> => {
	const random = randomOf(seed);
	const total = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);
	const draw = (): StepKind => {
		let at = random.next() * total;
		for (const [kind, weight] of WEIGHTS) {
			at -= weight;
			if (at < 0) return kind;
		}
		return "edit";
	};
	const step = (kind: StepKind): Step => ({ kind, seed: random.below(2 ** 31) });
	const opening: Array<StepKind> = ["edit", "edit", "submitA"];
	// Half of the walks start with a change marked for the agent, which is where most of the rules are.
	if (random.chance(0.6)) {
		opening.push(
			...((random.chance(0.6) ? ["upstreamClash", "settle", "resolve"] : ["failCheck", "settle"]) as Array<StepKind>),
		);
		opening.push("edit");
	}
	// Then an edit no push has, and mostly a move that is killed over it.
	opening.push("edit");
	if (random.chance(0.8)) opening.push(random.chance(0.5) ? "killSettle" : "killSubmit");
	if (random.chance(0.7)) {
		const after = [
			"edit",
			"gitBack",
			"gitSwitch",
			"dropBackup",
			"gitRestore",
			"gitCommit",
			"stage",
			"killSettle",
		] as const;
		opening.push(random.pick(after));
	}
	const steps = [...opening, ...Array.from({ length: 3 + random.below(8) }, draw)].map(step);
	// In every fourth walk the first kill is one just after the switch, and the user then goes back to the commit it left,
	// and settles. Put in last and drawn from no generator, so every other walk stays as it was.
	const kill = steps.findIndex(({ kind }) => kind === "killSettle" || kind === "killSubmit");
	if (seed % 4 === 0 && kill >= 0) {
		const kinds = ["killSwitched", "gitBack", "settle"] as const;
		steps.splice(kill, 1, ...kinds.map((kind): Step => ({ kind, seed: steps[kill]?.seed ?? seed })));
	}
	return steps;
};

export interface Violation {
	readonly rule: string;
	readonly detail: string;
}
class Broken extends Error {
	constructor(readonly violation: Violation) {
		super(`${violation.rule}: ${violation.detail}`);
	}
}

const FILES: Readonly<Record<string, string | Uint8Array>> = {
	"alpha/long.txt": Array.from({ length: 14 }, (_, i) => `line ${i + 1}\n`).join(""),
	"beta/crlf.txt": Array.from({ length: 10 }, (_, i) => `crlf ${i + 1}\r\n`).join(""),
	"beta/no end.txt": "one\ntwo\nthree\nfour\nfive",
	'alpha/it\'s "q" é.txt': Array.from({ length: 8 }, (_, i) => `q ${i + 1}\n`).join(""),
	"alpha/old.md": NOTE("\n\nOld one.\n\nOld two.\n\nOld three."),
	"beta/run.sh": "#!/bin/sh\necho one\necho two\necho three\n",
	"beta/pic.png": Uint8Array.from([0, 255, 1, 254, 0, 1]),
};

const TOKEN = /U\d+z/g;
const tokensIn = (text: string): ReadonlyArray<string> => text.match(TOKEN) ?? [];

export interface WalkResult {
	readonly violation: Violation | undefined;
	readonly log: ReadonlyArray<string>;
	/** Pushes a documented limit allows: the change clashed with an edit on the same lines. */
	readonly limits: number;
	readonly kills: number;
	readonly pushes: number;
	/** Refusals that name no way on and not what keeps okfit from it. */
	readonly unexplained: number;
}

const sh = (dir: string, args: ReadonlyArray<string>, input?: string) =>
	Effect.promise(
		() =>
			new Promise<{ readonly code: number; readonly out: string; readonly err: string }>((done) => {
				const child = execFile(
					"git",
					[...args],
					{
						cwd: dir,
						encoding: "latin1",
						maxBuffer: 1 << 28,
						env: {
							PATH: process.env.PATH,
							HOME: "/nonexistent",
							GIT_CONFIG_GLOBAL: "/dev/null",
							GIT_CONFIG_NOSYSTEM: "1",
							GIT_AUTHOR_NAME: "u",
							GIT_AUTHOR_EMAIL: "u@u",
							GIT_COMMITTER_NAME: "u",
							GIT_COMMITTER_EMAIL: "u@u",
							GIT_EDITOR: "true",
						},
					},
					(error, out, err) =>
						done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, out, err }),
				);
				// A git command that reads no input can exit before this write, which Linux reports as EPIPE; the exit code decides.
				child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
					if (error.code !== "EPIPE") throw error;
				});
				child.stdin?.end(input ?? "");
			}),
	);
const need = (dir: string, args: ReadonlyArray<string>, input?: string) =>
	sh(dir, args, input).pipe(
		Effect.map(({ code, out, err }) => {
			if (code !== 0) throw new Error(`git ${args.join(" ")} exited ${code}: ${err}`);
			return out;
		}),
	);

const walkFiles = (root: string, rel = ""): ReadonlyArray<string> =>
	readdirSync(join(root, rel), { withFileTypes: true }).flatMap((entry) => {
		const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
		if (child === ".git") return [];
		return entry.isDirectory() ? walkFiles(root, child) : [child];
	});

const contentOf = (file: string): string => {
	const info = lstatSync(file, { throwIfNoEntry: false });
	if (info === undefined || info.isDirectory()) return "";
	return info.isSymbolicLink() ? readlinkSync(file) : readFileSync(file, "latin1");
};

/** The text of every object a ref (or `HEAD`) of `dir` reaches. */
const reachable = (dir: string, setAside = true) =>
	Effect.gen(function* () {
		const all = [...(setAside ? [] : ["--exclude=refs/worktree/*"]), "--all", "HEAD"];
		const ids = (yield* need(dir, ["rev-list", "--objects", ...all])).split("\n").map((line) => line.slice(0, 40));
		return yield* need(dir, ["cat-file", "--batch"], `${ids.filter((id) => id !== "").join("\n")}\n`);
	});

const filesAt = (dir: string, commit: string) =>
	Effect.gen(function* () {
		const found = new Map<string, string>();
		for (const line of (yield* need(dir, ["ls-tree", "-r", "-z", commit])).split("\0")) {
			const tab = line.indexOf("\t");
			if (tab > 0) found.set(line.slice(tab + 1), line.slice(0, tab));
		}
		return found;
	});

/** Runs `run`, and dies at its `at`th call of git, the record or a file write; every call after that dies too. */
const killAt = (random: Random, checkout: string, log: (line: string) => void, soon = false) => {
	const afterSwitch = soon || random.chance(0.75);
	const at = afterSwitch ? random.below(soon ? 4 : 26) : random.below(150);
	const before = random.chance(0.4);
	const half = !soon && random.chance(0.35) ? random.pick(["files", "index"] as const) : undefined;
	const seed = random.below(2 ** 31);
	let calls = 0;
	let counting = !afterSwitch;
	let dead = false;
	const die = (where: string) =>
		Effect.suspend(() => {
			if (!dead) log(`    killed ${where}`);
			dead = true;
			return Effect.die(KILLED);
		});
	const around = (name: string, call: () => Effect.Effect<unknown, unknown, unknown>) =>
		Effect.suspend(() => {
			if (dead) return Effect.die(KILLED);
			if (counting && calls++ === at) {
				return before
					? die(`before ${name} (${calls - 1})`)
					: call().pipe(Effect.andThen(die(`after ${name} (${calls - 1})`)));
			}
			return call();
		});
	const wrap = <S extends object>(real: S, names: (name: string) => boolean): S =>
		new Proxy(real, {
			get: (target, key, receiver) => {
				const value = Reflect.get(target, key, receiver) as unknown;
				if (typeof key !== "string" || typeof value !== "function" || !names(key)) return value;
				return (...args: ReadonlyArray<unknown>) => {
					const call = () =>
						(value as (...a: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown, unknown>).apply(target, [
							...args,
						]);
					if (key === "checkoutExpecting") {
						return Effect.suspend(() => {
							if (dead) return Effect.die(KILLED);
							const run = Effect.gen(function* () {
								if (afterSwitch && half !== undefined && !counting) {
									const to = String(args[1]);
									const pick = randomOf(seed);
									const paths = (yield* need(checkout, ["diff", "--name-only", "-z", "--no-renames", "HEAD", to]))
										.split("\0")
										.filter((path) => path !== "");
									const carried = (yield* need(checkout, ["diff", "--name-only", "-z", "--no-renames", "HEAD"]))
										.split("\0")
										.filter((path) => path !== "");
									const all = [...new Set([...paths, ...carried])].sort();
									const some = half === "index" ? all : all.filter(() => pick.chance(0.5));
									const lines = some.map((path) => Buffer.from(path, "latin1").toString("utf8"));
									if (lines.length > 0) {
										const head = yield* need(checkout, ["rev-parse", "HEAD"]);
										// `git restore` refuses a path the commit lacks, so those are taken out first, by hand.
										const there = new Set(
											(yield* need(checkout, ["ls-tree", "-r", "-z", "--name-only", to])).split("\0"),
										);
										const gone = lines.filter((path) => !there.has(Buffer.from(path, "utf8").toString("latin1")));
										for (const path of gone) {
											const file = join(checkout, path);
											if (lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === false) rmSync(file);
										}
										if (half === "index" && gone.length > 0) {
											yield* need(checkout, ["update-index", "--force-remove", "--", ...gone]);
										}
										const written = lines.filter((path) => !gone.includes(path));
										if (written.length > 0) {
											yield* need(checkout, [
												"restore",
												`--source=${to}`,
												"--worktree",
												...(half === "index" ? ["--staged"] : []),
												"--",
												...written.map((path) => `:(top,literal)${path}`),
											]);
										}
										log(
											`    half a switch (${half}) from ${head.slice(0, 8)} to ${to.slice(0, 8)}: ${lines.join(", ")}`,
										);
									}
									return yield* die(`in the switch (${half})`);
								}
								const answer = yield* call();
								counting = true;
								return answer;
							});
							return counting ? around(key, () => run) : run;
						});
					}
					return around(key, call);
				};
			},
		});
	return {
		fired: () => dead,
		run: <A, E, R>(run: Effect.Effect<A, E, R>) =>
			run.pipe(
				Effect.updateService(Git, (real) => wrap(real, () => true)),
				Effect.updateService(InFlightRecord, (real) => wrap(real, (name) => name === "write")),
				Effect.updateService(FileSystem.FileSystem, (real) =>
					wrap(real, (name) => ["writeFile", "writeFileString", "rename", "remove", "link"].includes(name)),
				),
			),
	};
};

/** One walk over `steps`, in a world of its own. */
export const walk = (steps: ReadonlyArray<Step>, logFile?: string) => {
	const github = fakeGitHub();
	const log: Array<string> = [];
	const say = (line: string) => {
		log.push(line);
		if (logFile !== undefined) appendFileSync(logFile, `${line}\n`);
	};
	const stats = { limits: 0, kills: 0, pushes: 0, unexplained: 0 };
	const body = Effect.gen(function* () {
		const world = yield* makeWorld();
		const { checkout } = world;
		const remote = world.remote.path;
		const other = join(world.dir, "upstream");
		yield* need(world.dir, ["clone", "-q", remote, other]);
		for (const [rel, text] of Object.entries(FILES)) writeFileSync(join(other, rel), text);
		symlinkSync("long.txt", join(other, "alpha/link"));
		yield* need(other, ["add", "-A"]);
		yield* need(other, ["commit", "-q", "-m", "seed"]);
		yield* need(other, ["push", "-q", "origin", "HEAD:main"]);
		yield* need(checkout, ["fetch", "-q", remote, "+refs/heads/main:refs/remotes/origin/main"]);
		yield* need(checkout, ["reset", "-q", "--hard", "origin/main"]);

		let count = 0;
		const token = () => `U${++count}z`;
		/** Every token the user wrote and did not take out themselves. */
		const live = new Set<string>();
		/** Tokens the user took out on purpose, by editing or deleting: a push may take those out too. */
		const superseded = new Set<string>();
		const oids = new Map<string, string>();
		const named = new Set<string>();
		const ownBranches: Array<string> = [];
		const failing = new Set<number>();
		const inspect = join(checkout, ".git", "okfit-settle");

		const treeText = () =>
			walkFiles(checkout)
				.map((rel) => contentOf(join(checkout, rel)))
				.join("\n");
		const backups = () => (existsSync(inspect) ? readdirSync(inspect) : []);
		/** The tokens found in each place the user can still get them from. */
		const places = Effect.gen(function* () {
			const found = new Set(tokensIn(treeText()));
			// The set-aside commit counts only while the record names it: what the user discards after that is discarded.
			const { carried } = yield* readRecord(world);
			for (const id of tokensIn(yield* reachable(checkout, carried !== undefined))) found.add(id);
			for (const id of tokensIn(yield* reachable(remote))) found.add(id);
			const holds = (text: string) => {
				for (const id of tokensIn(text)) found.add(id);
				for (const [id, oid] of oids) if (text.includes(oid)) found.add(id);
			};
			const unnamed: Array<string> = [];
			for (const name of backups()) {
				const text = readFileSync(join(inspect, name), "latin1");
				if (named.has(`okfit-settle/${name}`) || text.startsWith("okfit: the move that saved")) holds(text);
				else unnamed.push(name);
			}
			return { found, unnamed };
		});
		/** After a step of the user's: what is nowhere any more, they took out. */
		const userTookOut = Effect.gen(function* () {
			const { found } = yield* places;
			for (const id of live) if (!found.has(id)) live.delete(id);
		});
		const assertHeld = (after: string) =>
			Effect.gen(function* () {
				const { found, unnamed } = yield* places;
				// What the user wrote over themselves may go with the last commit that had it.
				const lost = [...live].filter((id) => !found.has(id) && !superseded.has(id));
				if (lost.length === 0) return;
				const inside = unnamed.filter((name) => {
					const text = readFileSync(join(inspect, name), "latin1");
					return lost.some((id) => text.includes(id) || text.includes(oids.get(id) ?? "\u0000none"));
				});
				throw new Broken({
					rule: inside.length > 0 ? "a: only in a backup no report named" : "a: lost",
					detail: `after ${after}: ${lost.join(", ")}${inside.length > 0 ? ` (in ${inside.join(", ")})` : ""}`,
				});
			});

		/** GitHub's side: each pull request headed at its branch, `DIRTY` while it does not merge. */
		const sync = Effect.gen(function* () {
			for (const [number, pull] of github.pulls.pulls) {
				if (pull.info.state !== "open") continue;
				const head = yield* sh(remote, ["rev-parse", "--verify", "-q", `refs/heads/${pull.info.head}`]);
				if (head.code !== 0) continue;
				pull.info = PullRequestInfo.make({ ...pull.info, headSha: head.out.trim() });
				const merged = yield* sh(remote, ["merge-tree", "--write-tree", "main", pull.info.head]);
				const { review } = pull.standing;
				pull.standing = {
					autoMerge: true,
					...(review === undefined ? {} : { review }),
					...(merged.code === 0 ? {} : { status: "DIRTY" as const }),
				};
				if (failing.has(number)) github.failedChecks.set(number, ["ci / test"]);
				else github.failedChecks.delete(number);
			}
		});

		/** Rule c, for everything the remote holds, reachable or not. */
		const assertRemote = Effect.gen(function* () {
			const refs = (yield* need(remote, ["for-each-ref", "--format=%(refname)"])).trim().split("\n");
			const odd = refs.filter((ref) => ref !== "refs/heads/main" && !ref.startsWith("refs/heads/okf/"));
			const objects = yield* need(remote, ["cat-file", "--batch-all-objects", "--batch"]);
			if (
				odd.length > 0 ||
				refs.includes("refs/heads/okf/local") ||
				objects.includes("working edits set aside while")
			) {
				throw new Broken({ rule: "c: pushed what okfit set aside", detail: odd.join(", ") });
			}
		});

		interface Change {
			readonly tip: string;
			readonly parent: string;
		}
		const heads = Effect.gen(function* () {
			const found = new Map<string, Change>();
			const lines = (yield* need(remote, [
				"for-each-ref",
				"--format=%(refname) %(objectname) %(parent)",
				"refs/heads/okf/",
			]))
				.trim()
				.split("\n");
			for (const line of lines) {
				const [ref = "", tip = "", parent = ""] = line.split(" ");
				if (ref !== "") found.set(ref, { tip, parent });
			}
			return found;
		});
		/** Rule b: what each push took out of a pull request that the user did not. */
		const assertPushes = (
			was: ReadonlyMap<string, Change>,
			confirmed: boolean,
			removed: ReadonlyArray<string> | undefined,
		) =>
			Effect.gen(function* () {
				for (const [ref, now] of yield* heads) {
					const old = was.get(ref);
					if (old === undefined || old.tip === now.tip) {
						if (old === undefined) stats.pushes++;
						continue;
					}
					stats.pushes++;
					const [before, after, base, next] = [
						yield* filesAt(remote, old.parent),
						yield* filesAt(remote, old.tip),
						yield* filesAt(remote, now.parent),
						yield* filesAt(remote, now.tip),
					];
					const text = (files: ReadonlyMap<string, string>, rel: string) => {
						const oid = files.get(rel)?.split(" ")[2];
						return oid === undefined ? Effect.succeed("") : need(remote, ["cat-file", "blob", oid]);
					};
					const everything = (yield* Effect.forEach([...next.keys()], (rel) => text(next, rel))).join("\n");
					for (const rel of new Set([...before.keys(), ...after.keys()])) {
						if (before.get(rel) === after.get(rel) || /(^|\/)(index|log)\.md$/.test(rel)) continue;
						const had = new Set(tokensIn(yield* text(before, rel)));
						const lost = tokensIn(yield* text(after, rel)).filter(
							(id) => !had.has(id) && !superseded.has(id) && !everything.includes(id),
						);
						const back = !after.has(rel) && next.has(rel) && next.get(rel) === base.get(rel);
						if (lost.length === 0 && !back) continue;
						const shown = Buffer.from(rel, "latin1").toString("utf8");
						if (confirmed) {
							if (removed !== undefined && !removed.includes(shown)) {
								throw new Broken({ rule: "b: let go, not named", detail: `${ref} ${shown} ${lost.join(", ")}` });
							}
							continue;
						}
						const kept = next.get(rel) === base.get(rel);
						if (!kept && !back) {
							const put = (name: string, content: string) => {
								const file = join(world.dir, `merge-${name}`);
								writeFileSync(file, content, "latin1");
								return file;
							};
							const merged = yield* sh(world.dir, [
								"merge-file",
								"-p",
								put("ours", yield* text(next, rel)),
								put("base", yield* text(before, rel)),
								put("theirs", yield* text(after, rel)),
							]);
							// An edit on the same lines counts as a resolution: a limit the Decision names.
							if (merged.code !== 0) {
								stats.limits++;
								for (const id of lost) superseded.add(id);
								say(`    limit: ${ref} lost ${lost.join(", ")} of ${shown}, its lines edited again`);
								continue;
							}
						}
						throw new Broken({
							rule: "b: a push took a part of a change out",
							detail: `${ref} ${shown} ${back ? "(its deletion)" : lost.join(", ")}`,
						});
					}
				}
			});

		const exists = (rel: string) => lstatSync(join(checkout, rel), { throwIfNoEntry: false }) !== undefined;
		const unlock = Effect.sync(() => {
			rmSync(join(checkout, ".git", "okfit-settle.lock"), { force: true, recursive: true });
			// A git process of a killed run that was itself stopped leaves its lock: git tells the user to remove it.
			rmSync(join(checkout, ".git", "index.lock"), { force: true });
		});
		const state = Effect.gen(function* () {
			const files = walkFiles(checkout).map((rel) => {
				const info = lstatSync(join(checkout, rel));
				return `${rel} ${info.mode} ${contentOf(join(checkout, rel))}`;
			});
			const record = yield* readRecord(world);
			return JSON.stringify([
				files,
				yield* need(checkout, ["ls-files", "-s"]),
				yield* need(checkout, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/worktree"]),
				(yield* sh(checkout, ["symbolic-ref", "-q", "HEAD"])).out,
				{
					...record,
					entries: record.entries.map((entry) => ({ ...entry, repairs: 0, requeues: 0, rejections: 0, reason: 0 })),
				},
				// A withdraw or a drop writes its patch before the move, so one that is refused leaves a copy more each run.
				backups().filter((name) => name.startsWith("unsubmitted-")),
			]);
		});

		type Kill = ReturnType<typeof killAt> | undefined;
		const through = <A, E, R>(kill: Kill, run: Effect.Effect<A, E, R>) =>
			Effect.gen(function* () {
				const was = yield* heads;
				const exit = yield* Effect.exit(kill === undefined ? run : kill.run(run));
				if (Exit.isFailure(exit)) {
					if (kill?.fired() !== true || !Cause.pretty(exit.cause).includes(KILLED)) {
						throw new Broken({ rule: "crash", detail: Cause.pretty(exit.cause).slice(0, 800) });
					}
					stats.kills++;
					yield* unlock;
					// A run killed after it took the line off its backups and before its report is printed: a window of a few
					// milliseconds at the very end, noted and not counted as a loss.
					if ((yield* readRecord(world)).carried === undefined) {
						for (const name of backups()) {
							if (
								named.has(`okfit-settle/${name}`) ||
								readFileSync(join(inspect, name), "latin1").startsWith("okfit: ")
							)
								continue;
							named.add(`okfit-settle/${name}`);
							say(`    (killed before it could name ${name})`);
						}
					}
				}
				return { was, value: Exit.isSuccess(exit) ? exit.value : undefined };
			});

		const settle = (
			mode: "foreground" | "remote-only",
			options: { readonly kill?: Kill; readonly drop?: ReadonlyArray<string>; readonly restore?: string } = {},
		) =>
			Effect.gen(function* () {
				yield* sync;
				const { was, value } = yield* through(
					options.kill,
					settleIn(world, github, mode, {
						...(options.drop === undefined ? {} : { names: ["kb"], drop: options.drop }),
						...(options.restore === undefined ? {} : { names: ["kb"], restore: options.restore }),
					}),
				);
				const report = value?.[0];
				if (report?._tag === "Settled") {
					for (const name of [...report.saved, ...report.leftover]) named.add(name);
					for (const outcome of report.outcomes) {
						if (outcome._tag === "Withdrawn") named.add(outcome.patch);
						if (outcome._tag === "Dropped" && Option.isSome(outcome.patch)) named.add(outcome.patch.value);
					}
					const { putBack, conflicted, saved, unapplied, leftover } = report;
					say(
						`    ${JSON.stringify({ putBack, conflicted, saved, unapplied, leftover })} ${report.outcomes
							.map(
								(o) =>
									`${o._tag} ${o.topic} ${"reason" in o ? o.reason : ""}${"message" in o ? `${o.operation}: ${o.message}` : ""}${"on" in o ? o.on : ""}`,
							)
							.join(" | ")}`,
					);
				} else say(`    ${JSON.stringify(value ?? "(killed)")}`);
				yield* assertPushes(was, false, undefined);
				yield* assertRemote;
				yield* assertHeld(`settle ${mode}`);
				return report;
			});

		const submit = (topic: string, options: { readonly kill?: Kill; readonly confirm?: boolean } = {}) =>
			Effect.gen(function* () {
				yield* sync;
				const confirmed = options.confirm === true;
				const { was, value } = yield* through(
					options.kill,
					Effect.gen(function* () {
						return yield* submitCheckouts(yield* world.set, optionsFor(topic, { confirmRemoved: confirmed }));
					}).pipe(Effect.provide(github.layer)),
				);
				const outcome: SubmitOutcome | undefined = value?.[0];
				if (outcome?.settled !== undefined) {
					for (const name of [...outcome.settled.saved, ...outcome.settled.leftover]) named.add(name);
					for (const { patch } of outcome.settled.withdrawn) named.add(patch);
				}
				say(`    ${JSON.stringify(outcome ?? "(killed)")}`);
				const removed = outcome?._tag === "Updated" ? (outcome.removed ?? []) : undefined;
				yield* assertPushes(was, confirmed, removed);
				yield* assertRemote;
				yield* assertHeld(`submit ${topic}`);
				return outcome;
			});

		/** Paths a user edits: what the two bundles hold, generated files aside. */
		const editable = () =>
			walkFiles(checkout).filter(
				(rel) => /^(alpha|beta)\//.test(rel) && !/(^|\/)(index|log)\.md$|okfit\.toml$/.test(rel),
			);
		const supersede = (text: string) => {
			for (const id of tokensIn(text)) superseded.add(id);
		};
		const edit = (random: Random) => {
			const files = editable();
			const id = token();
			live.add(id);
			const kind = random.below(20);
			const rel = random.pick(files.length > 0 ? files : ["alpha/idea.md"]);
			const file = join(checkout, rel);
			const info = lstatSync(file, { throwIfNoEntry: false });
			const isText = info?.isFile() === true && !contentOf(file).includes("\u0000");
			const done = (what: string) => say(`    ${what} [${id}]`);
			if (kind <= 9 && isText) {
				const text = contentOf(file);
				const eol = text.includes("\r\n") ? "\r\n" : "\n";
				const lines = text.split(eol);
				const from = rel.endsWith(".md") ? Math.min(lines.length, 9) : 0;
				const at = Math.min(lines.length, from + random.below(Math.max(1, lines.length - from + 1)));
				if (kind <= 6) lines.splice(at, 0, `added ${id}`);
				else {
					const place = Math.min(at, Math.max(0, lines.length - 1));
					supersede(lines[place] ?? "");
					lines[place] = `changed ${id}`;
				}
				writeFileSync(file, lines.join(eol), "latin1");
				return done(`${kind <= 6 ? "adds a line to" : "changes a line of"} ${rel} at ${at}`);
			}
			if (kind <= 11) {
				const name = random.pick(["alpha/new", "beta/new one", "beta/deep/er/né", "alpha/it's new"]);
				const path = `${name}${random.below(3)}.${random.pick(["txt", "md"])}`;
				if (
					exists(path) ||
					(existsSync(join(checkout, dirname(path))) && !lstatSync(join(checkout, dirname(path))).isDirectory())
				) {
					live.delete(id);
					return;
				}
				mkdirSync(join(checkout, dirname(path)), { recursive: true });
				writeFileSync(join(checkout, path), path.endsWith(".md") ? NOTE(`\n\nNew ${id}.`) : `new ${id}\nsecond\n`);
				return done(`new ${path}`);
			}
			if (kind === 12) {
				live.delete(id);
				if (!exists(rel) || files.length < 5) return;
				supersede(contentOf(file));
				rmSync(file);
				return say(`    deletes ${rel}`);
			}
			if (kind === 13 && isText) {
				live.delete(id);
				const to = `alpha/moved ${random.below(4)}.${rel.endsWith(".md") ? "md" : "txt"}`;
				if (exists(to)) return;
				writeFileSync(join(checkout, to), readFileSync(file));
				rmSync(file);
				return say(`    renames ${rel} to ${to}`);
			}
			if (kind === 14 || kind === 15) {
				const path = random.pick(["beta/pic.png", "alpha/new.bin"]);
				if (exists(path)) supersede(contentOf(join(checkout, path)));
				writeFileSync(join(checkout, path), `\u0000\u00ff${id}\u0000`, "latin1");
				return done(`binary ${path}`);
			}
			if (kind === 16) {
				live.delete(id);
				if (info?.isFile() !== true) return;
				chmodSync(file, (info.mode & 0o111) !== 0 ? 0o644 : 0o755);
				return say(`    chmod ${rel}`);
			}
			if (kind === 17) {
				const path = random.pick(["alpha/link", "beta/new link"]);
				if (exists(path)) {
					supersede(contentOf(join(checkout, path)));
					rmSync(join(checkout, path), { recursive: true });
				}
				// A link that leaves its bundle, or leads nowhere, is never carried: it points at a file beside it.
				mkdirSync(join(checkout, dirname(path)), { recursive: true });
				writeFileSync(join(checkout, dirname(path), `t-${id}.txt`), `target ${id}\n`);
				symlinkSync(`t-${id}.txt`, join(checkout, path));
				return done(`link ${path}`);
			}
			if (kind === 18 && isText && !rel.includes("idea")) {
				supersede(contentOf(file));
				rmSync(file);
				mkdirSync(file);
				writeFileSync(join(file, "inner.txt"), `inner ${id}\n`);
				return done(`a directory where ${rel} was`);
			}
			writeFileSync(
				join(checkout, "alpha/notes.txt"),
				`${contentOf(join(checkout, "alpha/notes.txt"))}note ${id}\n`,
				"latin1",
			);
			return done("appends to alpha/notes.txt");
		};
		const noteBinaries = Effect.gen(function* () {
			for (const rel of editable()) {
				const text = contentOf(join(checkout, rel));
				if (!text.includes("\u0000")) continue;
				const oid = (yield* need(checkout, ["hash-object", "--no-filters", "--", rel])).trim();
				for (const id of tokensIn(text)) oids.set(id, oid);
			}
		});

		const upstream = (random: Random, clash: boolean) =>
			Effect.gen(function* () {
				yield* need(other, ["fetch", "-q", "origin"]);
				yield* need(other, ["reset", "-q", "--hard", "origin/main"]);
				yield* need(other, ["clean", "-qfdx"]);
				const id = `m${++count}`;
				let paths = walkFiles(other).filter(
					(rel) => /^(alpha|beta)\//.test(rel) && !/okfit\.toml$|(index|log)\.md$/.test(rel),
				);
				if (clash) {
					const changed = (yield* need(checkout, ["diff", "--name-only", "-z", "--no-renames", "origin/main"])).split(
						"\0",
					);
					const touched = paths.filter((rel) =>
						changed.some((path) => Buffer.from(path, "latin1").toString("utf8") === rel),
					);
					if (touched.length > 0) paths = touched;
				}
				const rel = random.pick(paths);
				const file = join(other, rel);
				const text = contentOf(file);
				if (lstatSync(file).isSymbolicLink()) {
					rmSync(file);
					symlinkSync(id, file);
				} else if (text.includes("\u0000")) writeFileSync(file, `\u0000${id}`, "latin1");
				else if (random.chance(0.12) && !rel.includes("idea")) rmSync(file);
				else {
					const eol = text.includes("\r\n") ? "\r\n" : "\n";
					const lines = text.split(eol);
					const from = rel.endsWith(".md") ? Math.min(lines.length, 9) : 0;
					const mine = (yield* sh(checkout, ["diff", "-U0", "origin/main", "--", rel])).out.match(/^@@ -(\d+)/m)?.[1];
					const at = clash && mine !== undefined ? Number(mine) : from + random.below(Math.max(1, lines.length - from));
					if (random.chance(0.5)) lines.splice(Math.min(at, lines.length), 0, `upstream ${id}`);
					else lines[Math.min(at, lines.length - 1)] = `upstream ${id}`;
					writeFileSync(file, lines.join(eol), "latin1");
				}
				yield* need(other, ["add", "-A"]);
				yield* need(other, ["commit", "-q", "-m", id]);
				yield* need(other, ["push", "-q", "origin", "HEAD:main"]);
				say(`    main: ${id} in ${rel}`);
			});

		const openPulls = () =>
			[...github.pulls.pulls].filter(([, pull]) => pull.info.state === "open" && !pull.info.merged);
		const merge = (number: number) =>
			Effect.gen(function* () {
				const pull = github.pulls.pulls.get(number);
				if (pull === undefined) return false;
				yield* need(other, ["fetch", "-q", "origin"]);
				yield* need(other, ["reset", "-q", "--hard", "origin/main"]);
				yield* need(other, ["clean", "-qfdx"]);
				const { code } = yield* sh(other, ["merge", "-q", "--squash", `origin/${pull.info.head}`]);
				if (code !== 0) {
					yield* need(other, ["reset", "-q", "--hard", "origin/main"]);
					return false;
				}
				yield* need(other, ["commit", "-q", "--allow-empty", "-m", `squash #${number}`]);
				yield* need(other, ["push", "-q", "origin", "HEAD:main"]);
				pull.info = PullRequestInfo.make({ ...pull.info, merged: true, state: "closed" });
				failing.delete(number);
				say(`    merged #${number}`);
				return true;
			});

		/** The user resolves every file with conflict markers by keeping both sides. */
		const resolve = Effect.gen(function* () {
			for (const rel of editable()) {
				const file = join(checkout, rel);
				const text = contentOf(file);
				if (!/^(<{7}|>{7})/m.test(text)) continue;
				if (lstatSync(file).isSymbolicLink()) {
					// git writes the markers into the target text: the user keeps one side.
					const target =
						text.split("\n").find((line) => line !== "" && !/^(<{7}|\|{7}|={7}|>{7})/.test(line)) ?? "long.txt";
					supersede(text);
					rmSync(file);
					symlinkSync(target, file);
					say(`    resolves the link ${rel}`);
					continue;
				}
				writeFileSync(
					file,
					text
						.split("\n")
						.filter((line) => !/^(<{7}|\|{7}|={7}|>{7})/.test(line))
						.join("\n"),
					"latin1",
				);
				say(`    resolves ${rel}`);
			}
		});

		const markedTopic = Effect.map(
			readRecord(world),
			(file) => file.entries.find((entry) => entry.state === "needs-resolution")?.topic,
		);

		/** Something that makes the next foreground settle move the checkout: a merge, a close, a clash. */
		const causeMove = (random: Random) =>
			Effect.gen(function* () {
				const open = openPulls();
				if (open.length === 0) return;
				const [number, pull] = random.pick(open);
				const kind = random.below(5);
				if (kind <= 2) {
					if (random.chance(0.6)) yield* upstream(random, true);
					if (yield* merge(number)) return;
				}
				if (kind === 3) {
					pull.info = PullRequestInfo.make({ ...pull.info, state: "closed" });
					return say(`    closed #${number}`);
				}
				yield* upstream(random, true);
			});

		const act = (step: Step) =>
			Effect.gen(function* () {
				const random = randomOf(step.seed);
				const user = <A, E, R>(run: Effect.Effect<A, E, R>) =>
					run.pipe(Effect.andThen(noteBinaries), Effect.andThen(userTookOut));
				const gitAs = (args: ReadonlyArray<string>) =>
					user(
						sh(checkout, args).pipe(
							Effect.tap(({ code, err }) =>
								Effect.sync(() =>
									say(`    git ${args.join(" ")} -> ${code} ${code === 0 ? "" : err.trim().split("\n")[0]}`),
								),
							),
						),
					);
				switch (step.kind) {
					case "edit":
						return yield* user(Effect.sync(() => edit(random)));
					case "upstream":
						return yield* upstream(random, false);
					case "upstreamClash":
						return yield* upstream(random, true);
					case "submitA":
						return yield* submit("fix-a");
					case "submitB":
						return yield* submit((yield* markedTopic) ?? "fix-b");
					case "killSubmit":
						if ((yield* markedTopic) === undefined) yield* causeMove(random);
						else if (random.chance(0.7)) yield* upstream(random, true);
						return yield* submit((yield* markedTopic) ?? random.pick(["fix-a", "fix-b"]), {
							kill: killAt(random, checkout, say),
						});
					case "settle": {
						yield* settle("foreground");
						const was = yield* state;
						yield* settle("foreground");
						if ((yield* state) !== was) {
							// One more: a chain of moves may take a run each, but it must end.
							for (let i = 0; i < 4; i++) {
								const before = yield* state;
								yield* settle("foreground");
								if ((yield* state) === before) {
									say("    (settled only after another run)");
									return;
								}
							}
							throw new Broken({ rule: "d: settle never settles", detail: "five runs in a row changed something" });
						}
						return;
					}
					case "killSettle":
						if (random.chance(0.75)) yield* causeMove(random);
						return yield* settle("foreground", { kill: killAt(random, checkout, say) });
					case "killSwitched":
						yield* causeMove(random);
						return yield* settle("foreground", { kill: killAt(random, checkout, say, true) });
					case "remoteOnly":
						return yield* settle("remote-only");
					case "merge": {
						const open = openPulls();
						if (open.length > 0) yield* merge(random.pick(open)[0]);
						return;
					}
					case "close": {
						const open = openPulls();
						if (open.length === 0) return;
						const [number, pull] = random.pick(open);
						pull.info = PullRequestInfo.make({ ...pull.info, state: "closed" });
						return say(`    closed #${number}`);
					}
					case "failCheck":
						for (const [number] of openPulls()) failing.add(number);
						return;
					case "passCheck":
						return failing.clear();
					case "approval":
						for (const [, pull] of openPulls()) pull.standing = { ...pull.standing, review: "REVIEW_REQUIRED" };
						return;
					case "resolve":
						return yield* user(resolve);
					case "restore":
						return yield* settle("foreground", { restore: (yield* markedTopic) ?? "fix-a" });
					case "killRestore":
						return yield* settle("foreground", {
							restore: (yield* markedTopic) ?? "fix-a",
							kill: killAt(random, checkout, say),
						});
					case "stage":
						return yield* gitAs(random.chance(0.6) ? ["add", "-A"] : ["add", "--", random.pick(editable())]);
					case "gitRestore": {
						const changed = (yield* need(checkout, ["diff", "--name-only", "-z", "--no-renames"]))
							.split("\0")
							.filter((path) => path !== "");
						if (changed.length === 0) return;
						const some = random.chance(0.3) ? changed : [random.pick(changed)];
						return yield* gitAs(["restore", "--", ...some.map((path) => Buffer.from(path, "latin1").toString("utf8"))]);
					}
					case "gitSwitch": {
						if (random.chance(0.3)) {
							ownBranches.push(`mine-${ownBranches.length}`);
							return yield* gitAs(["switch", "-c", ownBranches.at(-1) ?? "mine"]);
						}
						return yield* gitAs(["switch", random.pick(["main", "okf/local", "okf/local", "-"])]);
					}
					case "gitCommit":
						yield* gitAs(["add", "-A"]);
						return yield* gitAs(["commit", "-q", "-m", "mine"]);
					case "gitBack": {
						const now = (yield* need(checkout, ["rev-parse", "HEAD"])).trim();
						const left = yield* sh(checkout, ["rev-parse", "--verify", "-q", "refs/worktree/okfit/carried^1"]);
						if (left.code === 0 && left.out.trim() !== now) {
							const back = random.pick([
								["reset", "--keep"],
								["reset", "--mixed"],
								["reset", "--hard"],
								["switch", "--detach"],
							]);
							yield* gitAs([...back, left.out.trim()]);
							return;
						}
						const past = (yield* sh(checkout, ["reflog", "--format=%H", "-12"])).out
							.split("\n")
							.find((id) => id !== "" && id !== now);
						if (past !== undefined) yield* gitAs(["reset", random.pick(["--keep", "--mixed", "--hard"]), past.trim()]);
						return;
					}
					case "dropBackup": {
						const files = backups();
						if (files.length === 0) return;
						const name = random.pick(files);
						yield* user(Effect.sync(() => rmSync(join(inspect, name), { force: true })));
						return say(`    deletes backup ${name}`);
					}
				}
			});

		let saves = 0;
		const told = (args: ReadonlyArray<string>) =>
			sh(checkout, args).pipe(
				Effect.tap(({ code, err }) =>
					Effect.sync(() =>
						say(`    by hand: git ${args.join(" ")} -> ${code} ${code === 0 ? "" : err.trim().split("\n")[0]}`),
					),
				),
			);
		/** What git says to do when a switch would overwrite an edit: the edits are committed on a branch, then it is made. */
		const commitAside = Effect.gen(function* () {
			yield* told(["switch", "-c", `saved-${++saves}`]);
			yield* told(["add", "-A"]);
			yield* told(["commit", "-q", "-m", "by hand"]);
			return yield* told(["switch", "main"]);
		});

		/** Runs the git commands a refusal prints, in order, as a person who reads it would. */
		const follow = (message: string) =>
			Effect.gen(function* () {
				const picks = /bring back what your commits change \(([^)]*)\)/.exec(message)?.[1]?.split(", ") ?? [];
				const found = [
					...message.matchAll(
						/git -C kb (?:branch <name>|switch -c <name>|switch (?:okf\/local|main)|add -[uA]|commit(?= *[)),;])|commit$|reset (?:--keep )?[0-9a-f]{7,40}|cherry-pick -n <commit>)|switch to the followed branch|delete okf\/local|on a branch of your own first|put (?:okf\/local|the followed branch) back to (?:[0-9a-f]{12}|its origin)|okfit bundles settle kb(?: --restore [a-z-]+)?/g,
					),
				].map(([text]) => text);
				let ran = 0;
				const run = (args: ReadonlyArray<string>) =>
					sh(checkout, args).pipe(
						Effect.tap(({ code, err }) =>
							Effect.sync(() => {
								ran++;
								say(`    printed: git ${args.join(" ")} -> ${code} ${code === 0 ? "" : err.trim().split("\n")[0]}`);
							}),
						),
					);
				for (const text of found) {
					const args = text.replace("git -C kb ", "").split(" ");
					if (text.includes("branch <name>") || text === "on a branch of your own first")
						yield* run(["branch", `saved-${++saves}`]);
					else if (text.includes("switch -c <name>")) yield* run(["switch", "-c", `saved-${++saves}`]);
					else if (text === "switch to the followed branch") {
						if ((yield* run(["switch", "main"])).code !== 0) yield* commitAside;
					} else if (text === "delete okf/local") yield* run(["branch", "-D", "okf/local"]);
					else if (/^put .* back to its origin/.test(text)) {
						if ((yield* run(["reset", "--keep", "origin/main"])).code !== 0) {
							yield* commitAside;
							yield* run(["reset", "--keep", "origin/main"]);
						}
					} else if (/^put /.test(text)) {
						const to = text.split(" ").at(-1) ?? "";
						// Git would overwrite an edit: the files stay as they are then, and only the branch goes back.
						if ((yield* run(["reset", "--keep", to])).code !== 0) yield* run(["reset", to]);
					} else if (text.startsWith("okfit bundles settle")) {
						const topic = / --restore ([a-z-]+)/.exec(text)?.[1];
						if (topic === undefined && !message.includes("bring") && !message.includes("which puts")) continue;
						ran++;
						yield* settle("foreground", topic === undefined ? {} : { restore: topic });
						if (topic !== undefined) break;
					} else if (args[0] === "commit") yield* run(["commit", "-q", "-m", "as told"]);
					else if (args[0] === "cherry-pick") {
						for (const commit of picks) {
							const { code } = yield* run(["cherry-pick", "-n", commit]);
							if (code !== 0) {
								yield* resolve;
								yield* run(["add", "-A"]);
							}
						}
					} else yield* run(args);
				}
				yield* noteBinaries;
				yield* userTookOut;
				return ran;
			});

		/** What a refusal asks for in words, without a command. */
		const unprinted = (message: string) =>
			Effect.gen(function* () {
				if (message.includes("HEAD is on neither okf/local nor")) {
					// A commit made on no branch is kept on one first, as git tells whoever leaves it.
					yield* told(["branch", `saved-${++saves}`]);
					if ((yield* told(["switch", "okf/local"])).code !== 0 && (yield* told(["switch", "main"])).code !== 0) {
						yield* commitAside;
					}
				} else if (message.includes("push them or drop them") || message.includes("settle will not reset it")) {
					if ((yield* told(["switch", "main"])).code !== 0 && (yield* commitAside).code !== 0) return;
					yield* told(["add", "-A"]);
					yield* told(["commit", "-q", "-m", "by hand"]);
					yield* told(["branch", `saved-${++saves}`]);
					yield* told(["reset", "--keep", "origin/main"]);
				} else return;
				yield* userTookOut;
			});
		/** A new change that conflicts is handed back to the user, who brings it onto the followed branch by hand. */
		const rebase = Effect.gen(function* () {
			const name = `saved-${++saves}`;
			yield* told(["switch", "-c", name]);
			yield* told(["add", "-A"]);
			yield* told(["commit", "-q", "-m", "by hand"]);
			yield* told(["switch", "main"]);
			yield* told(["reset", "--keep", "origin/main"]);
			if ((yield* told(["cherry-pick", "-n", name])).code !== 0) yield* resolve;
			yield* told(["reset", "-q"]);
			yield* noteBinaries;
			yield* userTookOut;
		});

		/** Moves the paths a refusal says no switch can carry out of the checkout, as it tells. */
		const moveAway = (message: string, round: number) =>
			Effect.gen(function* () {
				const paths = /would overwrite (.+?), which settle cannot carry/.exec(message)?.[1];
				if (paths === undefined) return false;
				say(`    moves ${paths} away, as told`);
				for (const rel of paths.split(", ")) {
					const file = join(checkout, rel);
					if (!exists(rel)) continue;
					const inside = lstatSync(file).isDirectory() ? walkFiles(file).map((name) => join(file, name)) : [file];
					for (const [at, from] of inside.entries()) {
						supersede(contentOf(from));
						writeFileSync(
							join(world.dir, `aside-${round}-${at}-${rel.replace(/\//g, "_")}`),
							contentOf(from),
							"latin1",
						);
					}
					rmSync(file, { recursive: true });
				}
				yield* userTookOut;
				return true;
			});

		/** Rule e: from here, what okfit prints leads to a checkout with nothing in flight and nothing edited. */
		const lead = Effect.gen(function* () {
			say("  -- what okfit prints, until nothing is left");
			failing.clear();
			let last = "";
			for (let round = 0; round < 24; round++) {
				const report = yield* settle("foreground");
				yield* resolve;
				const file = yield* readRecord(world);
				const drops = new Set<string>();
				if (report?._tag === "Settled") {
					for (const outcome of report.outcomes) {
						if (settleNext(outcome) === "drop") drops.add(outcome.topic);
						if (outcome._tag === "Failed") {
							last = `settle: ${outcome.operation}: ${outcome.message}`;
							yield* follow(outcome.message);
							yield* unprinted(outcome.message);
							yield* moveAway(outcome.message, round);
						}
					}
				} else if (report !== undefined) last = JSON.stringify(report);
				if (drops.size > 0) {
					yield* settle("foreground", { drop: [...drops] });
					continue;
				}
				const marked = file.entries.find((entry) => entry.state === "needs-resolution");
				const dirty =
					(yield* need(checkout, [
						"status",
						"--porcelain",
						"-uall",
						"--",
						"alpha",
						"beta",
						":(exclude)*index.md",
						":(exclude)*log.md",
					])).trim() !== "";
				if (marked === undefined && file.entries.length > 0) {
					let any = false;
					yield* sync;
					for (const [number, pull] of openPulls())
						if (pull.standing.status !== "DIRTY") any = (yield* merge(number)) || any;
					if (!any && dirty) last = JSON.stringify(yield* submit(file.entries[0]?.topic ?? "fix-a"));
					continue;
				}
				if (marked === undefined && !dirty) {
					const branch = (yield* sh(checkout, ["symbolic-ref", "--short", "-q", "HEAD"])).out.trim();
					if (file.carried !== undefined) continue;
					say(`    done, on ${branch}`);
					return;
				}
				const topic = marked?.topic ?? `end-${round}`;
				const outcome = yield* submit(topic);
				last = JSON.stringify(outcome);
				if (outcome?._tag === "Refused") {
					// A submit killed between its push and its record: the drop it prints is the way on.
					if (outcome.code === "foreign-commit") {
						say("    drops the entry, as told");
						yield* settle("foreground", { drop: [topic] });
					} else if (outcome.code === "change-incomplete" && round % 3 === 2) {
						const confirmed = yield* submit(topic, { confirm: true });
						// It was let through, and stopped by the text a resolution left: that is the user's to correct.
						if (confirmed?._tag === "Invalid") return;
					} else {
						yield* follow(outcome.message);
						yield* unprinted(outcome.message);
					}
				}
				if (outcome?._tag === "Failed") {
					const ran = yield* follow(outcome.message);
					const moved = yield* moveAway(outcome.message, round);
					if (ran === 0 && !moved) yield* unprinted(outcome.message);
					if (ran === 0 && !moved && outcome.message.endsWith("submit again") && !outcome.message.includes("settle"))
						stats.unexplained++;
				}
				if (outcome?._tag === "Conflict" && marked === undefined) yield* rebase;
				if (outcome !== undefined && "unrecorded" in outcome && outcome.unrecorded !== undefined)
					yield* follow(outcome.unrecorded);
				else if (outcome !== undefined && "dropTopic" in outcome && outcome.dropTopic !== undefined) {
					yield* settle("foreground", { drop: [outcome.dropTopic] });
				} else if (outcome?._tag === "NothingToSubmit") {
					if (outcome.notCarried.length > 0 && Option.isNone(outcome.alreadyOn)) {
						say(`    done, left in place: ${outcome.notCarried.join(", ")}`);
						return;
					}
					if (Option.isSome(outcome.alreadyOn)) {
						say("    discards what the followed branch has, as told");
						yield* sh(checkout, ["checkout", "-q", "HEAD", "--", "alpha", "beta"]);
						for (const rel of outcome.alreadyOn.value.paths) {
							if ((yield* sh(checkout, ["ls-files", "--error-unmatch", "--", `:(top,literal)${rel}`])).code !== 0) {
								rmSync(join(checkout, rel), { recursive: true, force: true });
							}
						}
						yield* userTookOut;
					} else {
						// Only generated files are left: nothing of the user's.
						yield* sh(checkout, ["checkout", "-q", "HEAD", "--", "alpha", "beta"]);
						yield* userTookOut;
					}
				}
				if (outcome?._tag === "Invalid") {
					say(`    invalid: ${JSON.stringify(outcome.verdict).slice(0, 300)}`);
					return;
				}
			}
			throw new Broken({ rule: "e: stuck", detail: last.slice(0, 900) });
		});

		for (const [at, step] of steps.entries()) {
			say(`${at}. ${step.kind} (${step.seed})`);
			yield* act(step);
			yield* assertHeld(`step ${at} (${step.kind})`);
		}
		yield* lead;
	});
	return Effect.gen(function* () {
		const exit = yield* Effect.exit(Effect.scoped(body));
		if (Exit.isSuccess(exit)) return { violation: undefined, log, ...stats } satisfies WalkResult;
		const defect = Cause.squash(exit.cause);
		const violation =
			defect instanceof Broken
				? defect.violation
				: { rule: "harness", detail: Cause.pretty(exit.cause).slice(0, 1500) };
		say(`!! ${violation.rule}: ${violation.detail}`);
		return { violation, log, ...stats } satisfies WalkResult;
	});
};

export type { SettleGitHub, SettleWorld };
