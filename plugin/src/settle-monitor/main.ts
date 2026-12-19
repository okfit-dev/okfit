import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runBounded as runBoundedChild } from "@effected/commands/node-bounded";
import { resolveCli } from "../guard/cache.js";
import { isRecord } from "../guard/roots.js";
import { CHECKOUT_NAME, hasInFlight } from "../stop/record.js";
import { linesFor } from "./lines.js";

/**
 * The settle monitor: a long-lived process that, while pull requests are in flight, polls
 * `okfit bundles settle --remote-only --format json` and prints one fixed-text line when something changes that the
 * agent should act on. Its stdout is the notification channel, so only `linesFor`'s lines go there; the CLI's stderr is
 * discarded and the monitor's own diagnostics go nowhere a model reads. It never runs git and never opens a network
 * connection itself: the CLI does, and only when a checkout's record shows something in flight.
 */

const DEFAULT_IDLE_MS = 60_000;
const DEFAULT_POLL_MS = 60_000;
const DEFAULT_CALL_MS = 120_000;
const MAX_BACKOFF_MS = 300_000;
const SETTLE_SCHEMA = "okfit.bundles.settle/1";

/** A positive whole number of milliseconds from the environment, else the default. */
export const millis = (value: string | undefined, fallback: number): number =>
	value !== undefined && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : fallback;

/** The wait after `failures` failed calls in a row: the poll interval doubled for each, up to five minutes. */
export const waitAfter = (pollMs: number, failures: number): number =>
	failures <= 0 ? pollMs : Math.min(pollMs * 2 ** Math.min(failures, 30), Math.max(MAX_BACKOFF_MS, pollMs));

interface Checkout {
	readonly name: string;
	readonly dir: string;
}

/** What one child run left: its exit status and standard output; `undefined` when it could not run, ran over, or was stopped. */
interface Ran {
	readonly status: number;
	readonly stdout: string;
}

/**
 * Runs `command` with `args`, never longer than `limitMs`, through the kit's dependency-free `runBounded`: SIGTERM at the
 * limit, SIGKILL a second later, on the child's own process group; over a megabyte of output, or an abort of `stop`,
 * ends it too. Only a child that exited answers, with its status and standard output; the rest answer `undefined`.
 */
const runBounded = async (
	command: ReadonlyArray<string>,
	args: ReadonlyArray<string>,
	cwd: string,
	env: NodeJS.ProcessEnv,
	limitMs: number,
	stop: AbortSignal,
): Promise<Ran | undefined> => {
	const [program, ...lead] = command;
	if (program === undefined || stop.aborted) return undefined;
	const result = await runBoundedChild(program, [...lead, ...args], {
		timeoutMs: limitMs,
		cwd,
		env,
		stderr: "ignore",
		onOverflow: "terminate",
		signal: stop,
		// The monitor owns its signals (it aborts `stop` on them), so the kit re-raises none.
		parentSignals: [],
	});
	return result._tag === "Exited" ? { status: result.code, stdout: result.stdout } : undefined;
};

/**
 * The environment the CLI runs in. The launcher drops the user's `NODE_OPTIONS` for the monitor's own node (an import
 * of a module the plugin does not ship would end it) and hands it over as `OKFIT_HOST_NODE_OPTIONS`, so the CLI still
 * runs the way the hooks run it: with `--use-system-ca`, say.
 */
export const childEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
	const { OKFIT_HOST_NODE_OPTIONS: host, ...rest } = env;
	return host === undefined ? rest : { ...rest, NODE_OPTIONS: host };
};

const parse = (text: string): unknown => {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
};

/** The writable, present, managed checkouts of an `okfit context --format json` document, with their directories. */
export const checkoutsOf = (document: unknown, fallbackRoot: string): ReadonlyArray<Checkout> => {
	if (!isRecord(document) || !Array.isArray(document.checkouts)) return [];
	const root =
		typeof document.project_root === "string" && isAbsolute(document.project_root)
			? document.project_root
			: fallbackRoot;
	const found: Array<Checkout> = [];
	for (const entry of (document.checkouts as ReadonlyArray<unknown>).slice(0, 200)) {
		if (
			isRecord(entry) &&
			entry.managed === true &&
			entry.state === "present" &&
			entry.access === "read-write" &&
			typeof entry.name === "string" &&
			CHECKOUT_NAME.test(entry.name) &&
			typeof entry.path === "string" &&
			entry.path !== ""
		) {
			found.push({ name: entry.name, dir: resolve(root, entry.path) });
		}
	}
	return found;
};

/**
 * The `checkouts` of a settle document whose exit status was 0, 1 or 64 (64 refused one checkout; the document still
 * holds every other checkout's row, and a refused row prints nothing); `undefined` for anything else.
 */
export const settleReports = (ran: Ran | undefined): ReadonlyArray<unknown> | undefined => {
	if (ran === undefined || (ran.status !== 0 && ran.status !== 1 && ran.status !== 64)) return undefined;
	const document = parse(ran.stdout);
	return isRecord(document) && document.schema === SETTLE_SCHEMA && Array.isArray(document.checkouts)
		? (document.checkouts as ReadonlyArray<unknown>)
		: undefined;
};

const sleep = (ms: number, stop: AbortSignal): Promise<void> =>
	new Promise((done) => {
		if (stop.aborted) return done();
		const finish = () => {
			clearTimeout(timer);
			stop.removeEventListener("abort", finish);
			done();
		};
		const timer = setTimeout(finish, ms);
		stop.addEventListener("abort", finish, { once: true });
	});

export interface MonitorOptions {
	readonly projectDir: string;
	readonly env: NodeJS.ProcessEnv;
	readonly emit: (line: string) => void;
	readonly stop: AbortSignal;
	/** Stop after this many checks (the plugin library's PLUGINFINITY_MONITOR_MAX_TICKS contract); unbounded when absent. */
	readonly maxTicks?: number;
}

/** The monitor's loop. Resolves when `stop` is aborted or `maxTicks` checks have run. */
export const monitor = async (options: MonitorOptions): Promise<void> => {
	const { projectDir, env, emit, stop } = options;
	const idleMs = millis(env.OKFIT_SETTLE_IDLE_MS, DEFAULT_IDLE_MS);
	const pollMs = millis(env.OKFIT_SETTLE_POLL_MS, DEFAULT_POLL_MS);
	const callMs = millis(env.OKFIT_SETTLE_CALL_MS, DEFAULT_CALL_MS);
	let previous: ReadonlyMap<string, string> = new Map();
	let failures = 0;
	for (let tick = 1; !stop.aborted; tick++) {
		let wait = idleMs;
		const cli = resolveCli(projectDir, env);
		if (cli !== undefined) {
			const context = await runBounded(
				cli,
				["context", "--format", "json"],
				projectDir,
				env,
				Math.min(callMs, 30_000),
				stop,
			);
			const document = context?.status === 0 ? parse(context.stdout) : undefined;
			// `undefined` is a context call that failed or timed out: it says nothing about what is in flight, so the
			// previous poll's state stands (resetting it would print every line again on the next good tick).
			const checkouts = isRecord(document) ? checkoutsOf(document, projectDir) : undefined;
			if (stop.aborted) return;
			if (checkouts === undefined) {
				failures++;
				wait = waitAfter(idleMs, failures);
			} else if (checkouts.some((checkout) => hasInFlight(checkout.dir))) {
				const ran = await runBounded(
					cli,
					["bundles", "settle", "--remote-only", "--format", "json"],
					projectDir,
					env,
					callMs,
					stop,
				);
				const reports = stop.aborted ? undefined : settleReports(ran);
				if (reports === undefined) {
					if (!stop.aborted) failures++;
				} else {
					failures = 0;
					const found = linesFor(previous, reports, new Set(checkouts.map((checkout) => checkout.name)));
					previous = found.next;
					for (const line of found.lines) emit(line);
				}
				wait = waitAfter(pollMs, failures);
			} else {
				previous = new Map();
				failures = 0;
			}
		}
		if (options.maxTicks !== undefined && tick >= options.maxTicks) return;
		await sleep(wait, stop);
	}
};

/** True when this module is the script node was started on, not merely imported (by a test). */
const isEntry = (): boolean => {
	const entry = process.argv[1];
	if (entry === undefined) return false;
	try {
		return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
};

if (isEntry() && process.argv.includes("--probe")) {
	// The launcher's check that node can load this script at all: reaching here is the answer, so it runs nothing.
	process.exitCode = 0;
} else if (isEntry()) {
	const controller = new AbortController();
	const quit = () => controller.abort();
	process.on("SIGTERM", quit);
	process.on("SIGINT", quit);
	process.on("SIGHUP", quit);
	// A closed stdout means nobody is listening any more.
	process.stdout.on("error", quit);
	const ticks = millis(process.env.PLUGINFINITY_MONITOR_MAX_TICKS, 0);
	try {
		await monitor({
			projectDir: process.cwd(),
			env: childEnv(process.env),
			emit: (line) => {
				process.stdout.write(`${line}\n`);
			},
			stop: controller.signal,
			...(ticks > 0 ? { maxTicks: ticks } : {}),
		});
	} catch {
		// the monitor never fails loudly: nothing here may reach a model
	}
	process.exitCode = 0;
}
