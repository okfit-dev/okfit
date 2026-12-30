import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Git } from "@effected/git";
import type { LocalRemote } from "@effected/git/testing";
import { GitFixture } from "@effected/git/testing";
import type { RecordedCall } from "@effected/github";
import { GitHubClient } from "@effected/github";
import { Effect, FileSystem, Layer, Option, Path, Redacted } from "effect";
import { resolveBundleSet } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import type { SubmitOptions } from "../../src/submit/index.js";
import { InFlightRecord, SubmitGitHub, checkName } from "../../src/submit/index.js";
import { testEnv } from "./configEnv.js";
import { GitFixtureRewrite, networkUrl } from "./network.js";
import { TestPlatform } from "./platform.js";
import { resolvedAt } from "./set.js";
import { fakePulls } from "./submit.js";

/** Git, the profiles' history reader, the config environment and the in-flight record over the live platform. */
export const submitPlatform = Layer.mergeAll(Git.layer, GitHistory.layer, GitFixtureRewrite, InFlightRecord.layer).pipe(
	Layer.provideMerge(testEnv),
	Layer.provideMerge(TestPlatform),
);

export const NOTE = (extra: string): string =>
	`---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n\nAn idea.${extra}\n`;
const OWN = '[bundle]\npath = "."\nprofile = "none"\n';

/** A knowledge repository: bundles `alpha` and `beta` and a root config with `contribute` as its `[contribute]` body. */
export const knowledgeFiles = (contribute: string | null, config = "okfit.toml"): Record<string, string> => ({
	[config]: `[bundle_set]\ndiscover = ["*/okfit.toml"]\n${contribute === null ? "" : `[contribute]\n${contribute}`}`,
	"alpha/okfit.toml": OWN,
	"beta/okfit.toml": OWN,
	"alpha/idea.md": NOTE(""),
	"beta/idea.md": NOTE(""),
});

/** The rules route `readRules` walks; recorded as no rules at all. */
export const RULES_ROUTE = "GET /repos/{owner}/{repo}/rules/branches/{branch}";

/** The route a submit reads the consumer repository's visibility from. */
export const REPOSITORY_ROUTE = "GET /repos/{owner}/{repo}";

/**
 * A fake GitHub: in-memory pull requests, recorded empty rules, and a count of `connect` calls. `repository`, when
 * given, is what {@link REPOSITORY_ROUTE} answers (a payload, or a `GitHubFixtures.failure`); absent, the route is
 * unstubbed and a read of it dies.
 */
export const fakeGitHub = (options: { readonly repository?: unknown } = {}) => {
	const pulls = fakePulls();
	const requested: Array<RecordedCall> = [];
	const counter = { connects: 0 };
	// Required checks that failed, by pull request number, as GitHub names them: `headChecks` answers them through
	// `checkName`, as the live one does.
	const failedChecks = new Map<number, ReadonlyArray<string>>();
	const request = "repository" in options ? { [REPOSITORY_ROUTE]: options.repository } : {};
	const layer = Layer.succeed(SubmitGitHub)({
		headChecks: (pr) => Effect.sync(() => ({ failedRequired: (failedChecks.get(pr) ?? []).map(checkName) })),
		connect: () => {
			counter.connects++;
			return Layer.mergeAll(
				pulls.layer,
				GitHubClient.layerFixture({ paginate: { [RULES_ROUTE]: [] }, request, requested }),
			);
		},
	});
	return { pulls, requested, counter, failedChecks, layer };
};

/** A hash of every file under `dir` outside `.git`, plus the repository's index, refs and `HEAD`. */
export const repoState = (dir: string) =>
	Effect.gen(function* () {
		const files: Record<string, string> = {};
		const walk = (rel: string): void => {
			for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
				const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
				if (child === ".git") continue;
				if (entry.isDirectory()) walk(child);
				else
					files[child] = createHash("sha256")
						.update(readFileSync(join(dir, child)))
						.digest("hex");
			}
		};
		walk("");
		const index = createHash("sha256")
			.update(readFileSync(join(dir, ".git", "index")))
			.digest("hex");
		const refs = yield* GitFixture.git(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]);
		const head = yield* GitFixture.git(dir, ["rev-parse", "--symbolic-full-name", "HEAD"]);
		return { files, index, refs, head };
	});

/** The consumer's own repository state: the checkout inside it is excluded (it is its own repository). */
const consumerState = (dir: string) =>
	Effect.gen(function* () {
		const index = createHash("sha256")
			.update(readFileSync(join(dir, ".git", "index")))
			.digest("hex");
		const refs = yield* GitFixture.git(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]);
		const head = yield* GitFixture.git(dir, ["rev-parse", "HEAD"]);
		const files = {
			okfit: readFileSync(join(dir, "okfit.toml"), "utf8"),
			ignore: readFileSync(join(dir, ".gitignore"), "utf8"),
		};
		return { index, refs, head, files };
	});

/**
 * A consumer repository declaring the writable clone `kb` of a local bare remote seeded with {@link knowledgeFiles}.
 * `contribute` is the remote root config's `[contribute]` body (`null`: no table). The checkout and its declaration name
 * the remote by its network-looking address (`networkUrl`), which the user-scope rewrite maps back to the bare
 * repository; `localOrigin` wires both to the bare repository's own `file://` URL instead.
 */
export const makeWorld = (
	contribute: string | null = "",
	options: {
		readonly localOrigin?: boolean;
		readonly consumerRepo?: string;
		/** Where the knowledge repository keeps its config, when not in its root `okfit.toml`. */
		readonly config?: string;
		/** Appended to the consumer's `okfit.toml`. */
		readonly consumerExtra?: string;
	} = {},
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-submit-run-" }));
		const remote: LocalRemote = yield* GitFixture.makeRemote(dir, knowledgeFiles(contribute, options.config));
		const consumer = path.join(dir, "consumer");
		const checkout = path.join(consumer, "kb");
		const url = options.localOrigin === true ? remote.url : networkUrl(remote.url);
		yield* fs.makeDirectory(consumer, { recursive: true });
		yield* GitFixture.git(consumer, ["init", "-q", "-b", "main"]);
		yield* fs.writeFileString(
			path.join(consumer, "okfit.toml"),
			`${options.consumerRepo === undefined ? "" : `repo = "${options.consumerRepo}"\n`}[checkouts.kb]\nrepo = "o/kb"\nurl = "${url}"\nkind = "clone"\npath = "kb"\naccess = "read-write"\n${options.consumerExtra ?? ""}`,
		);
		yield* fs.writeFileString(path.join(consumer, ".gitignore"), "kb/\n");
		yield* GitFixture.git(consumer, ["add", "-A"]);
		yield* GitFixture.git(consumer, ["commit", "-q", "-m", "consumer"]);
		yield* GitFixture.git(consumer, ["clone", "-q", remote.url, checkout]);
		if (url !== remote.url) yield* GitFixture.git(checkout, ["remote", "set-url", "origin", url]);
		const consumerBefore = yield* consumerState(consumer);

		const set = Effect.gen(function* () {
			return yield* resolveBundleSet(yield* resolvedAt(consumer));
		});
		const write = (rel: string, text: string) =>
			Effect.sync(() => {
				mkdirSync(dirname(join(checkout, rel)), { recursive: true });
				writeFileSync(join(checkout, rel), text);
			});
		const remove = (rel: string) => Effect.sync(() => rmSync(join(checkout, rel)));
		const remoteHeads = GitFixture.git(remote.path, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"]).pipe(
			Effect.map((out) =>
				out
					.split("\n")
					.filter((line) => line !== "")
					.sort(),
			),
		);
		const record = Effect.sync(() => {
			try {
				return JSON.parse(readFileSync(join(checkout, ".git", "okfit-submit.json"), "utf8")) as {
					readonly entries: ReadonlyArray<{
						readonly topic: string;
						readonly branch: string;
						readonly pr: number | null;
						readonly localCommit: string;
						readonly paths: ReadonlyArray<string>;
					}>;
				};
			} catch {
				return { entries: [] };
			}
		});
		const branch = GitFixture.git(checkout, ["rev-parse", "--abbrev-ref", "HEAD"]);
		const localCommits = GitFixture.git(checkout, ["rev-list", "--count", "origin/main..HEAD"]).pipe(
			Effect.map(Number),
		);
		const consumerUnchanged = consumerState(consumer);
		return {
			dir,
			remote,
			consumer,
			checkout,
			set,
			write,
			remove,
			remoteHeads,
			record,
			branch,
			localCommits,
			consumerBefore,
			consumerUnchanged,
		};
	});

/**
 * Commits `files` to the knowledge repository's `main` and brings the checkout to that commit, so they are tracked
 * there: the machinery (workflows, a README) a submit must never carry.
 */
export const seedKnowledge = (
	world: Effect.Success<ReturnType<typeof makeWorld>>,
	files: Readonly<Record<string, string>>,
) =>
	Effect.gen(function* () {
		yield* world.remote.push(files, "seed");
		yield* GitFixture.git(world.checkout, [
			"fetch",
			"-q",
			world.remote.path,
			"+refs/heads/main:refs/remotes/origin/main",
		]);
		yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "origin/main"]);
	});

/**
 * Another clone pushes `files` to the knowledge repository's `main`, force-adding them past any ignore rule: the
 * upstream change a submit replays onto, and so what the move afterwards writes into the checkout.
 */
export const upstreamAdds = (
	world: Effect.Success<ReturnType<typeof makeWorld>>,
	files: Readonly<Record<string, string>>,
) =>
	Effect.gen(function* () {
		const other = join(world.dir, "other");
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(dirname(join(other, rel)), { recursive: true });
			writeFileSync(join(other, rel), text);
		}
		yield* GitFixture.git(other, ["add", "-f", "--", ...Object.keys(files)]);
		yield* GitFixture.git(other, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "upstream"]);
		yield* GitFixture.git(other, ["push", "-q", "origin", "HEAD:main"]);
		rmSync(other, { recursive: true, force: true });
	});

/** Whether the filesystem under `dir` finds a file by a name that differs from it as `alias` says (case, normalization). */
export const folds = (dir: string, name: string, alias: string): boolean => {
	const probe = join(dir, name);
	writeFileSync(probe, "probe\n");
	try {
		return existsSync(join(dir, alias));
	} finally {
		rmSync(probe, { force: true });
	}
};

/** Submit options for `topic`: a fixed title and an injected token (no gh or environment is asked). */
export const optionsFor = (topic: string, over: Partial<SubmitOptions> = {}): SubmitOptions => ({
	names: [],
	topic,
	title: `Edit for ${topic}`,
	body: Option.none(),
	check: false,
	token: Option.some(Redacted.make("injected-test-token")),
	...over,
});

/** Every hook name git documents (githooks(5)), the client and server side alike. */
export const HOOK_NAMES = [
	"applypatch-msg",
	"pre-applypatch",
	"post-applypatch",
	"pre-commit",
	"pre-merge-commit",
	"prepare-commit-msg",
	"commit-msg",
	"post-commit",
	"pre-rebase",
	"post-checkout",
	"post-merge",
	"pre-push",
	"pre-receive",
	"update",
	"proc-receive",
	"post-receive",
	"post-update",
	"reference-transaction",
	"push-to-checkout",
	"pre-auto-gc",
	"post-rewrite",
	"sendemail-validate",
	"fsmonitor-watchman",
	"p4-changelist",
	"p4-prepare-changelist",
	"p4-post-changelist",
	"p4-pre-submit",
	"post-index-change",
] as const;

/** An executable script that appends to `marker` each time it runs and succeeds, reading and ignoring stdin. */
export const markerScript = (file: string, marker: string, after = ""): string => {
	writeFileSync(file, `#!/bin/sh\nprintf ran >> '${marker}'\n${after}exit 0\n`);
	chmodSync(file, 0o755);
	return file;
};

/** Installs every hook in `<repo>/.git/hooks`, each writing `<markers>/<hook name>` (outside the repository). */
export const armHooks = (repo: string, markers: string): void => {
	mkdirSync(markers, { recursive: true });
	for (const name of HOOK_NAMES) markerScript(join(repo, ".git", "hooks", name), join(markers, name));
};

/** The marker files present in `markers`, sorted. */
export const markersIn = (markers: string): ReadonlyArray<string> => {
	try {
		return readdirSync(markers).sort();
	} catch {
		return [];
	}
};

/** A fake gpg that records its run in `marker` and answers like a signer that succeeded. */
export const fakeGpg = (file: string, marker: string): string =>
	markerScript(
		file,
		marker,
		"cat >/dev/null\necho '[GNUPG:] SIG_CREATED D 1 8 00 0 FP' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\n\\nZm9yZ2Vk\\n-----END PGP SIGNATURE-----\\n'\n",
	);
