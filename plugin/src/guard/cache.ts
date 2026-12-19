import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { DeadlineExceeded } from "./deadline.js";
import type { Envelope } from "./roots.js";
import { MAX_CHECKOUT_REFS, isRecord, readEnvelope } from "./roots.js";

export interface Snapshot {
	readonly version: 1;
	readonly envelope: Envelope;
	/** Each config file, each directory that holds one, the project directory and its `.config`, and the project's own `okfit` link (by lstat), with mtime in ms, or null when absent. */
	readonly stamps: ReadonlyArray<{ readonly path: string; readonly mtimeMs: number | null; readonly link?: true }>;
	/** When the snapshot was written, in ms since the epoch. */
	readonly at?: number;
}

export interface SnapshotDeps {
	readonly cacheDir: string;
	/** Runs `okfit context --format json` for the project; the parsed JSON, or undefined on any failure. */
	readonly context: () => unknown;
	/** The clock in ms since the epoch; defaults to Date.now. */
	readonly now?: () => number;
}

/** What is stored: a snapshot, or (envelope null) a remembered CLI failure. */
interface Stored {
	readonly version: 1;
	readonly envelope: Envelope | null;
	readonly stamps: Snapshot["stamps"];
	readonly at: number;
}

const TTL_MS = 60_000;

const isStringArray = (value: unknown): value is ReadonlyArray<string> =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

/** A named checkout: both strings, the directory non-empty and free of NUL, which no path holds. */
const isCheckoutRef = (value: unknown): boolean =>
	isRecord(value) &&
	typeof value.name === "string" &&
	typeof value.path === "string" &&
	value.path !== "" &&
	!value.path.includes("\0");

/** Absent (a snapshot from before the refs were kept) or a bounded list of well-formed refs; anything else rejects the snapshot. */
const isRefList = (value: unknown): boolean =>
	value === undefined || (Array.isArray(value) && value.length <= MAX_CHECKOUT_REFS && value.every(isCheckoutRef));

const isEnvelope = (value: unknown): value is Envelope =>
	isRecord(value) &&
	typeof value.projectRoot === "string" &&
	typeof value.cliVersion === "string" &&
	isStringArray(value.configFiles) &&
	isRefList(value.writableCheckoutRefs) &&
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
	value.version === 1 &&
	typeof value.at === "number" &&
	(value.envelope === null || isEnvelope(value.envelope)) &&
	Array.isArray(value.stamps) &&
	value.stamps.every(
		(stamp) =>
			isRecord(stamp) &&
			typeof stamp.path === "string" &&
			(stamp.mtimeMs === null || typeof stamp.mtimeMs === "number"),
	);

const mtimeOf = (path: string, link = false): number | null => {
	try {
		return (link ? lstatSync(path) : statSync(path)).mtimeMs;
	} catch {
		return null;
	}
};

const stampsFor = (projectDir: string, envelope: Envelope | null): Snapshot["stamps"] => {
	const paths = new Set<string>([projectDir, join(projectDir, ".config")]);
	if (envelope !== null) {
		paths.add(envelope.projectRoot);
		for (const file of envelope.configFiles) {
			paths.add(file);
			paths.add(dirname(file));
		}
	}
	// The project's own CLI, by the link's own mtime, so a reinstall or upgrade is noticed.
	const bin = join(projectDir, "node_modules", ".bin", "okfit");
	return [
		...[...paths].map((path) => ({ path, mtimeMs: mtimeOf(path) })),
		{ path: bin, mtimeMs: mtimeOf(bin, true), link: true },
	];
};

const isFresh = (stored: Stored, now: number): boolean => {
	// A file from before the CLI stamp existed has none, so a CLI upgrade would go unnoticed: treat it as stale.
	if (!stored.stamps.some((stamp) => stamp.link === true)) return false;
	if (!stored.stamps.every((stamp) => mtimeOf(stamp.path, stamp.link === true) === stamp.mtimeMs)) return false;
	const expires = stored.envelope === null || stored.envelope.configFiles.length === 0;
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

/** The current snapshot for a project, from the cache when it is still valid, else from the CLI (and stored). `undefined` when neither works. */
export const loadSnapshot = (projectDir: string, deps: SnapshotDeps): Snapshot | undefined => {
	const now = (deps.now ?? Date.now)();
	const usable = prepareCacheDir(deps.cacheDir);
	const file = fileFor(deps.cacheDir, projectDir);
	if (usable) {
		const cached = readCached(file);
		if (cached !== undefined && isFresh(cached, now)) {
			return cached.envelope === null
				? undefined
				: { version: 1, envelope: cached.envelope, stamps: cached.stamps, at: cached.at };
		}
	}

	let envelope: Envelope | undefined;
	try {
		envelope = readEnvelope(deps.context());
	} catch (error) {
		// Cut short by the guard's own deadline: not an answer, so nothing is cached.
		if (error instanceof DeadlineExceeded) throw error;
		envelope = undefined;
	}
	const stored: Stored = {
		version: 1,
		envelope: envelope ?? null,
		stamps: stampsFor(projectDir, envelope ?? null),
		at: now,
	};
	if (usable) store(file, stored);
	return envelope === undefined ? undefined : { version: 1, envelope, stamps: stored.stamps, at: now };
};

/** The stored snapshot for a project when it is present and still valid, else `undefined`. Never runs the CLI and never writes. */
export const cachedSnapshot = (
	projectDir: string,
	cacheDir: string,
	now: number = Date.now(),
): Snapshot | undefined => {
	if (!ownerOnly(cacheDir, true)) return undefined;
	const cached = readCached(fileFor(cacheDir, projectDir));
	if (cached === undefined || cached.envelope === null || !isFresh(cached, now)) return undefined;
	return { version: 1, envelope: cached.envelope, stamps: cached.stamps, at: cached.at };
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
