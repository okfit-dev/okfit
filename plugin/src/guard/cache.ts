import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { DeadlineExceeded } from "./deadline.js";
import type { Envelope } from "./roots.js";
import { isInside, isRecord, readEnvelope } from "./roots.js";

interface Stamp {
	readonly path: string;
	readonly mtimeMs: number | null;
	/** `device:inode`: a file moved into place keeps its mtime. */
	readonly id: string | null;
	readonly link?: true;
}

export interface Snapshot {
	readonly version: 2;
	readonly envelope: Envelope;
	/**
	 * Each config file, each directory that holds one, the `okfit.toml` of each listed bundle, each checkout's directory and the configs it can have, every
	 * other `okfit.toml` a write's target lay under when the CLI was asked, the project directory and its `.config`, and the
	 * project's own `okfit` link (by lstat), with mtime in ms and device and inode, or null when absent.
	 */
	readonly stamps: ReadonlyArray<Stamp>;
	/** When the snapshot was written, in ms since the epoch. */
	readonly at?: number;
}

export interface SnapshotDeps {
	readonly cacheDir: string;
	/** Runs `okfit context --format json` for the project; the parsed JSON, or undefined on any failure. */
	readonly context: () => unknown;
	/** The clock in ms since the epoch; defaults to Date.now. */
	readonly now?: () => number;
	/** Configs the stored snapshot does not know ({@link unseenConfigs}): the CLI is asked again and they are stamped. */
	readonly unseen?: ReadonlyArray<string>;
	/** When this call started, in ms since the epoch: an answer newer than that knows every config that is there. */
	readonly since?: number;
}

/** What is stored: a snapshot, or (envelope null) a remembered CLI failure. */
interface Stored {
	readonly version: 2;
	readonly envelope: Envelope | null;
	readonly stamps: Snapshot["stamps"];
	readonly at: number;
}

const TTL_MS = 60_000;

const isStringArray = (value: unknown): value is ReadonlyArray<string> =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

const isEnvelope = (value: unknown): value is Envelope =>
	isRecord(value) &&
	typeof value.projectRoot === "string" &&
	typeof value.cliVersion === "string" &&
	isStringArray(value.configFiles) &&
	// A snapshot from before these were stamped would not notice a bundle's config changing: ask the CLI again.
	isStringArray(value.bundleConfigs) &&
	isStringArray(value.mounts) &&
	isStringArray(value.checkoutDirs) &&
	Array.isArray(value.roots) &&
	value.roots.every(
		(root) =>
			isRecord(root) &&
			typeof root.path === "string" &&
			(root.kind === "checkout" || root.kind === "bundle") &&
			typeof root.name === "string" &&
			typeof root.where === "string",
	);

const isStored = (value: unknown): value is Stored =>
	isRecord(value) &&
	value.version === 2 &&
	typeof value.at === "number" &&
	(value.envelope === null || isEnvelope(value.envelope)) &&
	Array.isArray(value.stamps) &&
	value.stamps.every(
		(stamp) =>
			isRecord(stamp) &&
			typeof stamp.path === "string" &&
			(stamp.mtimeMs === null || typeof stamp.mtimeMs === "number") &&
			(stamp.id === null || typeof stamp.id === "string"),
	);

/** The config whose presence makes a directory a bundle or a checkout's root. */
const CONFIG = "okfit.toml";

/** Where a checkout says which bundle it gives: the names a repository's own project config goes by, and the directory of the last. */
const CHECKOUT_CONFIGS = [".okfit.toml", CONFIG, ".config", join(".config", CONFIG)];

/** What is at `path` now: a link to nothing is there, as itself. */
const stampOf = (path: string, link = false): Stamp => {
	const by = (stat: typeof statSync): Stamp => {
		const info = stat(path);
		return { path, mtimeMs: info.mtimeMs, id: `${info.dev}:${info.ino}`, ...(link ? { link: true as const } : {}) };
	};
	try {
		return by(link ? lstatSync : statSync);
	} catch {
		try {
			return by(lstatSync);
		} catch {
			return { path, mtimeMs: null, id: null, ...(link ? { link: true as const } : {}) };
		}
	}
};

const stampsFor = (
	projectDir: string,
	envelope: Envelope | null,
	seen: ReadonlyArray<string> = [],
): Snapshot["stamps"] => {
	const paths = new Set<string>([projectDir, join(projectDir, ".config"), ...seen]);
	if (envelope !== null) {
		paths.add(envelope.projectRoot);
		for (const file of envelope.bundleConfigs ?? []) paths.add(file);
		// A bundle that appears at the top of a checkout, or the checkout itself, changes its directory.
		for (const dir of envelope.checkoutDirs ?? []) {
			paths.add(dir);
			for (const name of CHECKOUT_CONFIGS) paths.add(join(dir, name));
		}
		for (const file of envelope.configFiles) {
			paths.add(file);
			paths.add(dirname(file));
		}
	}
	// The project's own CLI, by the link's own mtime, so a reinstall or upgrade is noticed.
	const bin = join(projectDir, "node_modules", ".bin", "okfit");
	return [...[...paths].map((path) => stampOf(path)), stampOf(bin, true)];
};

/**
 * The `okfit.toml` files at or above each of `targets` (absolute, as written and by real path) that `snapshot` does not
 * know: any of them may be that of a bundle that appeared since the CLI was asked, by a mount, a clone, a branch switch or a
 * write. Only what lies where a bundle can appear is looked at. A target needs no more than one `stat` per directory
 * above it, and `noted` keeps each directory's answer between targets.
 */
export const unseenConfigs = (
	snapshot: Snapshot,
	targets: Iterable<string>,
	noted: Map<string, string | undefined> = new Map(),
): ReadonlyArray<string> => {
	const mounts = snapshot.envelope.mounts ?? [];
	if (mounts.length === 0) return [];
	const real = (path: string): string => {
		try {
			return realpathSync.native(path);
		} catch {
			return path;
		}
	};
	const bases = [...new Set(mounts.flatMap((path) => [path, real(path)]))];
	const known = new Set(snapshot.stamps.flatMap(({ path, id }) => (id === null ? [] : [path, id])));
	const unseen = new Set<string>();
	for (const target of targets) {
		for (let at = target; bases.some((base) => isInside(at, base)); at = dirname(at)) {
			if (!noted.has(at)) {
				const file = join(at, CONFIG);
				const { id } = stampOf(file);
				noted.set(at, id === null || known.has(file) || known.has(id) ? undefined : file);
			}
			const file = noted.get(at);
			if (file !== undefined) unseen.add(file);
			if (dirname(at) === at) break;
		}
	}
	return [...unseen];
};

const isFresh = (stored: Stored, now: number): boolean => {
	// A file from before the CLI stamp existed has none, so a CLI upgrade would go unnoticed: treat it as stale.
	if (!stored.stamps.some((stamp) => stamp.link === true)) return false;
	const same = (stamp: Stamp): boolean => {
		const now = stampOf(stamp.path, stamp.link === true);
		return now.mtimeMs === stamp.mtimeMs && now.id === stamp.id;
	};
	if (!stored.stamps.every(same)) return false;
	const expires =
		stored.envelope === null || stored.envelope.expires === true || stored.envelope.configFiles.length === 0;
	return !expires || (now >= stored.at && now - stored.at < TTL_MS);
};

const fileFor = (cacheDir: string, projectDir: string): string =>
	join(cacheDir, `${createHash("sha256").update(projectDir).digest("hex").slice(0, 32)}.json`);

const ownerOnly = (path: string, wantDirectory: boolean): boolean => {
	try {
		const info = lstatSync(path);
		if (wantDirectory ? !info.isDirectory() : !info.isFile()) return false;
		if (typeof process.getuid !== "function") return true;
		return info.uid === process.getuid() && (info.mode & 0o077) === 0;
	} catch {
		return false;
	}
};

const readCached = (file: string): Stored | undefined => {
	if (!ownerOnly(file, false)) return undefined;
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
		return isStored(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
};

const store = (file: string, stored: Stored): void => {
	const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify(stored), { mode: 0o600 });
		renameSync(temp, file);
	} catch {
		try {
			rmSync(temp, { force: true });
		} catch {
			// nothing more to do: the cache is an optimisation
		}
	}
};

const prepareCacheDir = (cacheDir: string): boolean => {
	try {
		mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
	} catch {
		// fall through: the check below decides
	}
	return ownerOnly(cacheDir, true);
};

/**
 * The current snapshot for a project, from the cache when it is still valid, else from the CLI (and stored). `undefined` when
 * neither works. With `unseen` the CLI is asked whatever the cache holds; when that fails, what it holds still answers, for a
 * minute, so what was read-only stays so.
 */
export const loadSnapshot = (projectDir: string, deps: SnapshotDeps): Snapshot | undefined => {
	const now = (deps.now ?? Date.now)();
	const usable = prepareCacheDir(deps.cacheDir);
	const file = fileFor(deps.cacheDir, projectDir);
	const read = usable ? readCached(file) : undefined;
	const cached = read !== undefined && isFresh(read, now) ? read : undefined;
	const { unseen = [] } = deps;
	if (cached !== undefined && unseen.length === 0) {
		return cached.envelope === null
			? undefined
			: { version: 2, envelope: cached.envelope, stamps: cached.stamps, at: cached.at };
	}

	const answered =
		cached !== undefined && cached.envelope !== null && cached.at >= (deps.since ?? Number.POSITIVE_INFINITY);
	let envelope: Envelope | undefined;
	try {
		envelope = answered ? (cached.envelope ?? undefined) : readEnvelope(deps.context());
	} catch (error) {
		// Cut short by the guard's own deadline: not an answer, so nothing is cached.
		if (error instanceof DeadlineExceeded) throw error;
		envelope = undefined;
	}
	if (envelope === undefined && unseen.length > 0 && cached !== undefined && cached.envelope !== null) {
		envelope = { ...cached.envelope, expires: true };
	}
	// What was asked about stays known while it is there, so it costs one question and not one per call.
	const seen = unseen.length === 0 ? [] : [...unseen, ...(cached?.stamps ?? []).flatMap(configOf)];
	const stored: Stored = {
		version: 2,
		envelope: envelope ?? null,
		stamps: stampsFor(projectDir, envelope ?? null, seen),
		at: answered ? cached.at : now,
	};
	if (usable) store(file, stored);
	return envelope === undefined ? undefined : { version: 2, envelope, stamps: stored.stamps, at: now };
};

/** A stamp's path when it is that of an `okfit.toml` that was there. */
const configOf = ({ path, id }: Stamp): ReadonlyArray<string> =>
	id !== null && basename(path) === CONFIG ? [path] : [];

/** The stored snapshot for a project when it is present and still valid, else `undefined`. Never runs the CLI and never writes. */
export const cachedSnapshot = (
	projectDir: string,
	cacheDir: string,
	now: number = Date.now(),
): Snapshot | undefined => {
	if (!ownerOnly(cacheDir, true)) return undefined;
	const cached = readCached(fileFor(cacheDir, projectDir));
	if (cached === undefined || cached.envelope === null || !isFresh(cached, now)) return undefined;
	return { version: 2, envelope: cached.envelope, stamps: cached.stamps, at: cached.at };
};

export const defaultCacheDir = (): string => {
	let who: string;
	try {
		const info = userInfo();
		who = info.uid >= 0 ? String(info.uid) : info.username;
	} catch {
		who = process.env.USER ?? process.env.USERNAME ?? "user";
	}
	return join(tmpdir(), `okfit-guard-${who}`);
};

/** How long the guard waits for `okfit context` at most, in milliseconds. */
export const CLI_TIMEOUT_MS = 8000;

/** What one CLI run left: its standard output and exit status. */
export interface CliRun {
	readonly stdout: string;
	readonly status: number;
}

/**
 * The command that runs the okfit CLI, as the hooks resolve it: $OKFIT_CLI_CMD (word-split),
 * <projectDir>/node_modules/.bin/okfit, then `okfit` on PATH. `undefined` for an override with no words.
 */
export const resolveCli = (projectDir: string, env: NodeJS.ProcessEnv): ReadonlyArray<string> | undefined => {
	const override = env.OKFIT_CLI_CMD;
	if (override !== undefined && override !== "") {
		const words = override.split(/\s+/).filter((word) => word !== "");
		return words.length === 0 ? undefined : words;
	}
	const local = join(projectDir, "node_modules", ".bin", "okfit");
	return [existsSync(local) ? local : "okfit"];
};

/**
 * Runs the okfit CLI with `args`, resolved by `resolveCli`. A non-zero exit still returns what was printed;
 * `undefined` when the CLI could not run at all (not found, timed out, printed nothing). `timeoutMs` is floored at
 * 1, since 0 would mean no timeout at all.
 */
export const runCli = (
	projectDir: string,
	env: NodeJS.ProcessEnv,
	args: ReadonlyArray<string>,
	timeoutMs: number,
): CliRun | undefined => {
	try {
		const [program, ...lead] = resolveCli(projectDir, env) ?? [];
		if (program === undefined) return undefined;
		try {
			const stdout = execFileSync(program, [...lead, ...args], {
				cwd: projectDir,
				env,
				timeout: Math.max(1, timeoutMs),
				// A CLI blocked in a read (a named pipe where a config should be) does not act on SIGTERM.
				killSignal: "SIGKILL",
				maxBuffer: 16 * 1024 * 1024,
				stdio: ["ignore", "pipe", "ignore"],
				encoding: "utf8",
			});
			return { stdout, status: 0 };
		} catch (error) {
			const failed = error as { status?: unknown; stdout?: unknown; signal?: unknown };
			if (typeof failed.status === "number" && typeof failed.stdout === "string" && failed.stdout !== "") {
				return { stdout: failed.stdout, status: failed.status };
			}
			return undefined;
		}
	} catch {
		return undefined;
	}
};

/**
 * Runs `okfit context --format json` for the project; the parsed JSON, or undefined on any failure. `timeoutMs`
 * (at most `CLI_TIMEOUT_MS`) is what the guard's time budget has left.
 */
export const runContext = (projectDir: string, env: NodeJS.ProcessEnv, timeoutMs = CLI_TIMEOUT_MS): unknown => {
	try {
		const run = runCli(projectDir, env, ["context", "--format", "json"], Math.min(timeoutMs, CLI_TIMEOUT_MS));
		return run === undefined || run.status !== 0 ? undefined : (JSON.parse(run.stdout) as unknown);
	} catch {
		return undefined;
	}
};
