import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultCacheDir, loadSnapshot, runContext, unseenConfigs } from "../../src/guard/cache.js";
import { DeadlineExceeded } from "../../src/guard/deadline.js";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const isWin = process.platform === "win32";

let tmp: string;
let project: string;
let cacheDir: string;

const contextFor = (root: string) => ({
	project_root: root,
	cli_version: "1.0.0",
	config_sources: [{ path: join(root, "okfit.toml"), tier: "project" }],
	checkouts: [{ name: "up", path: "vendor/up", access: "read", state: "present", declared_in: "project" }],
	bundles: [],
});

const counting = (root: string) => {
	const state = { calls: 0 };
	return {
		state,
		context: (): unknown => {
			state.calls++;
			return contextFor(root);
		},
	};
};

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "okfit-cache-test-"));
	project = join(tmp, "project");
	mkdirSync(project);
	writeFileSync(join(project, "okfit.toml"), "x = 1\n");
	cacheDir = join(tmp, "cache");
});
afterEach(() => {
	try {
		chmodSync(cacheDir, 0o700);
	} catch {}
	rmSync(tmp, { recursive: true, force: true });
});

const cacheFile = (dir: string) =>
	join(cacheDir, `${createHash("sha256").update(dir).digest("hex").slice(0, 32)}.json`);

describe("loadSnapshot", () => {
	it("calls context once on a cold cache and zero more times after", () => {
		const { state, context } = counting(project);
		const first = loadSnapshot(project, { cacheDir, context });
		expect(first?.envelope.roots[0]?.name).toBe("up");
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(1);
		expect(existsSync(cacheFile(project))).toBe(true);
	});

	it("refreshes when a config file's mtime changes", () => {
		const { state, context } = counting(project);
		loadSnapshot(project, { cacheDir, context });
		const future = new Date(Date.now() + 60_000);
		utimesSync(join(project, "okfit.toml"), future, future);
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
	});

	it("refreshes when a config that declares the checkout around the project changes", () => {
		const outer = join(tmp, "okfit.toml");
		writeFileSync(outer, "x = 1\n");
		let calls = 0;
		const context = (): unknown => {
			calls++;
			return {
				project_root: project,
				cli_version: "1",
				config_sources: [],
				enclosing_checkout: {
					name: "up",
					path: project,
					read_only: [{ name: "up", path: project, config: outer }],
					sources: [outer],
				},
			};
		};
		loadSnapshot(project, { cacheDir, context });
		expect(loadSnapshot(project, { cacheDir, context })?.envelope.roots[0]?.enclosing).toBe(true);
		expect(calls).toBe(1);
		const future = new Date(Date.now() + 60_000);
		utimesSync(outer, future, future);
		loadSnapshot(project, { cacheDir, context });
		expect(calls).toBe(2);
		// A nearer or stronger config that appears above is seen when the snapshot is a minute old.
		loadSnapshot(project, { cacheDir, context, now: () => Date.now() + 61_000 });
		expect(calls).toBe(3);
	});

	it.each([".okfit.toml", "okfit.toml", ".config/okfit.toml"])("refreshes when a checkout's %s changes", (name) => {
		const { state, context } = counting(project);
		const file = join(project, "vendor", "up", name);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "x = 1\n");
		loadSnapshot(project, { cacheDir, context });
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(1);
		const later = new Date(Date.now() + 5000);
		utimesSync(file, later, later);
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
	});

	it("refreshes when a sibling file appears in the config's directory", () => {
		const { state, context } = counting(project);
		loadSnapshot(project, { cacheDir, context });
		writeFileSync(join(project, "okfit.local.toml"), "y = 1\n");
		const future = new Date(Date.now() + 60_000);
		utimesSync(project, future, future);
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
	});

	it("refreshes when a recorded config file is deleted", () => {
		const { state, context } = counting(project);
		loadSnapshot(project, { cacheDir, context });
		rmSync(join(project, "okfit.toml"));
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
	});

	it.each(["not json", "{}", '{ "version": 2 }', '{ "version": 2, "envelope": 5, "stamps": [] }'])(
		"ignores and rewrites a bad cache file (%s)",
		(content) => {
			const { state, context } = counting(project);
			mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
			writeFileSync(cacheFile(project), content);
			const snapshot = loadSnapshot(project, { cacheDir, context });
			expect(snapshot).toBeDefined();
			expect(state.calls).toBe(1);
			expect(JSON.parse(readFileSync(cacheFile(project), "utf8")).version).toBe(2);
		},
	);

	it("does not take a snapshot an earlier guard wrote: it lacks what decides when it expires", () => {
		const { state, context } = counting(project);
		loadSnapshot(project, { cacheDir, context });
		const file = cacheFile(project);
		writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: 1 }));
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
	});

	it("returns undefined when context gives nothing, and caches the failure", () => {
		const state = { calls: 0 };
		const failing = (): unknown => {
			state.calls++;
			return undefined;
		};
		expect(loadSnapshot(project, { cacheDir, context: failing })).toBeUndefined();
		expect(loadSnapshot(project, { cacheDir, context: failing })).toBeUndefined();
		expect(state.calls).toBe(1);
		expect(loadSnapshot(project, { cacheDir, context: () => ({ nope: true }) })).toBeUndefined();
	});

	it("lets a context cut short by the guard's deadline through, caching nothing", () => {
		const cut = (): unknown => {
			throw new DeadlineExceeded();
		};
		expect(() => loadSnapshot(project, { cacheDir, context: cut })).toThrow(DeadlineExceeded);
		const { state, context } = counting(project);
		expect(loadSnapshot(project, { cacheDir, context })).toBeDefined();
		expect(state.calls).toBe(1);
	});

	it("calls a failing context again after 60 seconds and when a file appears in the project", () => {
		const state = { calls: 0 };
		const failing = (): unknown => {
			state.calls++;
			return undefined;
		};
		let clock = 1_000_000;
		const deps = { cacheDir, context: failing, now: () => clock };
		loadSnapshot(project, deps);
		clock += 59_000;
		loadSnapshot(project, deps);
		expect(state.calls).toBe(1);
		clock += 2_000;
		loadSnapshot(project, deps);
		expect(state.calls).toBe(2);
		writeFileSync(join(project, "new.txt"), "x");
		const future = new Date(Date.now() + 120_000);
		utimesSync(project, future, future);
		loadSnapshot(project, deps);
		expect(state.calls).toBe(3);
	});

	describe("with no config files", () => {
		const bare = () => ({ project_root: project, cli_version: "1.0.0", config_sources: [] });
		const counter = () => {
			const state = { calls: 0 };
			return {
				state,
				context: (): unknown => {
					state.calls++;
					return bare();
				},
			};
		};

		it("notices an okfit.toml created in the project directory", () => {
			rmSync(join(project, "okfit.toml"));
			const { state, context } = counter();
			loadSnapshot(project, { cacheDir, context });
			writeFileSync(join(project, "okfit.toml"), "x = 1\n");
			const future = new Date(Date.now() + 120_000);
			utimesSync(project, future, future);
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(2);
		});

		it("is reused within 60 seconds and refreshed after", () => {
			const { state, context } = counter();
			let clock = 5_000_000;
			const deps = { cacheDir, context, now: () => clock };
			loadSnapshot(project, deps);
			clock += 59_000;
			loadSnapshot(project, deps);
			expect(state.calls).toBe(1);
			clock += 2_000;
			loadSnapshot(project, deps);
			expect(state.calls).toBe(2);
		});
	});

	it.skipIf(isWin)("does not use a cache directory that others can write", () => {
		mkdirSync(cacheDir, { mode: 0o777 });
		chmodSync(cacheDir, 0o777);
		const { state, context } = counting(project);
		expect(loadSnapshot(project, { cacheDir, context })).toBeDefined();
		expect(loadSnapshot(project, { cacheDir, context })).toBeDefined();
		expect(state.calls).toBe(2);
		expect(readdirSync(cacheDir)).toEqual([]);
	});

	it.skipIf(isWin)("ignores a planted cache file with group or other bits", () => {
		const { state, context } = counting(project);
		loadSnapshot(project, { cacheDir, context });
		chmodSync(cacheFile(project), 0o644);
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
	});

	it.skipIf(isWin)("does not follow a symbolic link in place of the cache directory", () => {
		const real = join(tmp, "real-cache");
		mkdirSync(real, { mode: 0o700 });
		symlinkSync(real, cacheDir);
		const { state, context } = counting(project);
		loadSnapshot(project, { cacheDir, context });
		loadSnapshot(project, { cacheDir, context });
		expect(state.calls).toBe(2);
		expect(readdirSync(real)).toEqual([]);
	});

	it.skipIf(isWin)("creates the directory 0700 and the file 0600", () => {
		loadSnapshot(project, { cacheDir, context: counting(project).context });
		expect(statSync(cacheDir).mode & 0o777).toBe(0o700);
		expect(statSync(cacheFile(project)).mode & 0o777).toBe(0o600);
	});

	describe("the project's okfit binary", () => {
		const bin = () => join(project, "node_modules", ".bin", "okfit");

		it("runs context again when the binary's mtime changes", () => {
			mkdirSync(dirname(bin()), { recursive: true });
			writeFileSync(bin(), "#!/bin/sh\n");
			const { state, context } = counting(project);
			loadSnapshot(project, { cacheDir, context });
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(1);
			utimesSync(bin(), new Date(1_000_000), new Date(1_000_000));
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(2);
		});

		it("runs context again when the binary appears where there was none", () => {
			mkdirSync(dirname(bin()), { recursive: true });
			const { state, context } = counting(project);
			loadSnapshot(project, { cacheDir, context });
			writeFileSync(bin(), "#!/bin/sh\n");
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(2);
		});

		it("runs context again for a cache file written before the CLI stamp existed", () => {
			const { state, context } = counting(project);
			loadSnapshot(project, { cacheDir, context });
			const file = cacheFile(project);
			const stored = JSON.parse(readFileSync(file, "utf8")) as { stamps: Array<{ link?: true }> };
			stored.stamps = stored.stamps.filter((stamp) => stamp.link !== true);
			writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(2);
			// and the rewritten file carries the stamp, so the next call is a hit
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(2);
		});
	});

	describe("bundles that come and go", () => {
		const up = () => join(project, "vendor", "up");
		const put = (dir: string, text = "x = 1\n") => {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "okfit.toml"), text);
			return join(dir, "okfit.toml");
		};

		it("asks again when a checkout is mounted, and when a directory appears in it", () => {
			const { state, context } = counting(project);
			loadSnapshot(project, { cacheDir, context });
			mkdirSync(up(), { recursive: true });
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(2);
			mkdirSync(join(up(), "infra"));
			utimesSync(up(), new Date(1_000_000), new Date(1_000_000));
			loadSnapshot(project, { cacheDir, context });
			expect(state.calls).toBe(3);
		});

		it("names a config it was not told of above a target, and not one it was", () => {
			const { context } = counting(project);
			const snapshot = loadSnapshot(project, { cacheDir, context });
			if (snapshot === undefined) throw new Error("no snapshot");
			const fresh = put(join(up(), "deep", "fresh"));
			put(join(tmp, "elsewhere"));
			expect(unseenConfigs(snapshot, [join(up(), "deep", "fresh", "sub", "a.md")])).toEqual([fresh]);
			expect(unseenConfigs(snapshot, [join(up(), "a.md"), join(project, "a.md")])).toEqual([]);
			expect(unseenConfigs(snapshot, [join(tmp, "elsewhere", "a.md")])).toEqual([]);
		});

		it("asks about one such config once, until it changes, a file moved into its place included", () => {
			const { state, context } = counting(project);
			const target = join(up(), "deep", "fresh", "a.md");
			const fresh = put(dirname(target));
			const ask = () => {
				const snapshot = loadSnapshot(project, { cacheDir, context });
				if (snapshot === undefined) throw new Error("no snapshot");
				const unseen = unseenConfigs(snapshot, [target]);
				if (unseen.length > 0) loadSnapshot(project, { cacheDir, context, unseen });
			};
			ask();
			expect(state.calls).toBe(2);
			ask();
			expect(state.calls).toBe(2);
			const other = join(tmp, "other.toml");
			writeFileSync(other, "y = 1\n");
			const { mtime } = statSync(fresh);
			utimesSync(other, mtime, mtime);
			utimesSync(fresh, mtime, mtime);
			ask();
			const before = state.calls;
			renameSync(other, fresh);
			ask();
			expect(state.calls).toBeGreaterThan(before);
		});

		it("does not ask twice in one call, and stamps what the answer covers", () => {
			const { state, context } = counting(project);
			const unseen = [put(join(up(), "deep", "fresh"))];
			const deps = { cacheDir, context, since: Date.now() };
			loadSnapshot(project, deps);
			const snapshot = loadSnapshot(project, { ...deps, unseen });
			expect(state.calls).toBe(1);
			if (snapshot === undefined) throw new Error("no snapshot");
			expect(unseenConfigs(snapshot, [join(up(), "deep", "fresh", "a.md")])).toEqual([]);
			loadSnapshot(project, { ...deps, since: Date.now() + 1000, unseen });
			expect(state.calls).toBe(2);
		});

		it("knows the root config of a checkout", () => {
			const { context } = counting(project);
			put(up());
			const snapshot = loadSnapshot(project, { cacheDir, context });
			expect(snapshot && unseenConfigs(snapshot, [join(up(), "a.md")])).toEqual([]);
		});

		it("still answers from what it knew when the CLI fails the second time, for a minute", () => {
			const { context } = counting(project);
			loadSnapshot(project, { cacheDir, context });
			const unseen = [put(join(up(), "fresh"))];
			// The checkout's own directory appeared too, so the first answer is refreshed before the second question.
			loadSnapshot(project, { cacheDir, context });
			const failed = loadSnapshot(project, { cacheDir, context: () => undefined, unseen });
			expect(failed?.envelope.roots.map(({ name }) => name)).toEqual(["up"]);
			const { state, context: later } = counting(project);
			loadSnapshot(project, { cacheDir, context: later });
			expect(state.calls).toBe(0);
			loadSnapshot(project, { cacheDir, context: later, now: () => Date.now() + 61_000 });
			expect(state.calls).toBe(1);
		});
	});

	it("keeps one file per project directory", () => {
		const other = join(tmp, "other");
		mkdirSync(other);
		writeFileSync(join(other, "okfit.toml"), "x = 1\n");
		loadSnapshot(project, { cacheDir, context: counting(project).context });
		loadSnapshot(other, { cacheDir, context: counting(other).context });
		expect(readdirSync(cacheDir).filter((f) => f.endsWith(".json"))).toHaveLength(2);
	});

	it.skipIf(isWin)("still returns the snapshot when the cache directory is unwritable", () => {
		mkdirSync(cacheDir, { mode: 0o500 });
		chmodSync(cacheDir, 0o500);
		const snapshot = loadSnapshot(project, { cacheDir, context: counting(project).context });
		expect(snapshot?.envelope.roots).toHaveLength(1);
	});

	it("agrees across twenty concurrent processes on a cold cache", async () => {
		const worker = join(here, "fixtures", "load-snapshot-worker.mjs");
		const json = JSON.stringify(contextFor(project));
		const results = await Promise.all(
			Array.from({ length: 20 }, () =>
				run(process.execPath, ["--import", "tsx", worker, project, cacheDir, json], {
					env: { ...process.env, NODE_OPTIONS: "" },
				}),
			),
		);
		const expected = join(project, "vendor/up");
		for (const { stdout } of results) expect(JSON.parse(stdout)).toEqual([expected]);
		expect(() => JSON.parse(readFileSync(cacheFile(project), "utf8"))).not.toThrow();
	});
});

describe("defaultCacheDir", () => {
	it("lives under the temp directory", () => {
		expect(defaultCacheDir().startsWith(join(tmpdir(), "okfit-guard-"))).toBe(true);
	});
});

describe.skipIf(isWin)("runContext", () => {
	const stub = (name: string, body: string) => {
		const path = join(tmp, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return path;
	};

	it("returns the parsed JSON a stub prints", () => {
		const path = stub("ok.sh", `echo '{"project_root":"/p"}'`);
		expect(runContext(project, { OKFIT_CLI_CMD: path })).toEqual({ project_root: "/p" });
	});

	it("word-splits OKFIT_CLI_CMD", () => {
		const path = stub("args.sh", `printf '{"argc":%s}' "$#"`);
		expect(runContext(project, { OKFIT_CLI_CMD: `${path} a b` })).toEqual({ argc: 5 });
	});

	it("runs in the project directory", () => {
		const path = stub("pwd.sh", `printf '{"cwd":"%s"}' "$(pwd -P)"`);
		const out = runContext(project, { OKFIT_CLI_CMD: path }) as { cwd: string };
		expect(out.cwd).toBe(realpathSync(project));
	});

	it("gives undefined on exit 1, bad JSON or a missing command", () => {
		expect(runContext(project, { OKFIT_CLI_CMD: stub("fail.sh", "exit 1") })).toBeUndefined();
		expect(runContext(project, { OKFIT_CLI_CMD: stub("bad.sh", "echo not json") })).toBeUndefined();
		expect(runContext(project, { OKFIT_CLI_CMD: join(tmp, "missing") })).toBeUndefined();
	});

	it("falls through an empty OKFIT_CLI_CMD to the project's node_modules/.bin/okfit", () => {
		const bin = join(project, "node_modules", ".bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "okfit"), `#!/bin/sh\necho '{"from":"bin"}'\n`, { mode: 0o755 });
		expect(runContext(project, { OKFIT_CLI_CMD: "" })).toEqual({ from: "bin" });
	});
});
