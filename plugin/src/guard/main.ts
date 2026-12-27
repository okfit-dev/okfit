import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "./cache.js";
import { CLI_TIMEOUT_MS, defaultCacheDir, loadSnapshot, runContext, unseenConfigs } from "./cache.js";
import { DeadlineExceeded, TooComplex, deadlineAt } from "./deadline.js";
import { patchTargets } from "./patch.js";
import type { ReadLink, RealPath } from "./path.js";
import { globRootOf, nodeReadLink, nodeRealPath, placesOf, rootOf, tooLong } from "./path.js";
import type { ReadOnlyRoot } from "./roots.js";
import { isRecord, readEnvelope } from "./roots.js";
import type { WriteTarget } from "./targets.js";
import { MAX_COMMAND_LENGTH, guardTargets } from "./targets.js";
import { findTrust, trustDenyReason } from "./trust.js";

export interface GuardRequest {
	readonly tool: string; // "Write" | "Edit" | "Bash" | "Patch" | any other
	readonly file_path?: string;
	readonly command?: string;
	/** An apply_patch body, for the tool "Patch". */
	readonly patch?: string;
	readonly notebook_path?: string;
	readonly cwd: string;
	readonly project_dir: string;
	/** When the hook itself started, in the clock's milliseconds (guard.sh passes epoch ms). */
	readonly started_ms?: number;
}

export type Verdict = { readonly decision: "allow" } | { readonly decision: "deny"; readonly reason: string };

export interface Deps {
	/**
	 * The snapshot, given how long a CLI call may take (what the time budget has left, at most `CLI_TIMEOUT_MS`). With
	 * `unseen`, configs the last one does not know, the CLI is asked again.
	 */
	readonly snapshot: (projectDir: string, timeoutMs: number, unseen?: ReadonlyArray<string>) => Snapshot | undefined;
	readonly real: RealPath;
	readonly readLink?: ReadLink;
	readonly targets?: (command: string, cwd: string) => ReadonlyArray<{ path: string; cwd: string }>;
	/** The clock, in milliseconds (default `performance.now`). */
	readonly now?: () => number;
	/** When this invocation started on that clock (default: when `decide` was called). */
	readonly startedAt?: number;
	/** Called once when `decide` catches an error and allows. */
	readonly onError?: (error: unknown) => void;
}

/** The tools whose `file_path` (or `notebook_path`) is a write. Each host's edit-tool names map onto these. */
export const WRITE_TOOLS: ReadonlyArray<string> = ["Write", "Edit", "MultiEdit", "NotebookEdit"];

const FAILED_UNEXPECTEDLY = "okfit: the access guard failed unexpectedly; allowing this call.\n";
const CLI_FAILED = "okfit: could not ask the okfit CLI what is read-only; allowing this call.\n";

const ALLOW: Verdict = { decision: "allow" };

/** The refusal for a bundle its own config makes read-only, or whose config cannot be read: what else holds it is named. */
const ceilingReason = (path: string, root: ReadOnlyRoot, ceiling: NonNullable<ReadOnlyRoot["ceiling"]>): string =>
	[
		`okfit: refusing to write ${path}.`,
		`It is inside bundle "${root.name}", ${
			ceiling.state === "read"
				? 'which its own okfit.toml makes read-only wherever it is mounted (access = "read" under [bundle])'
				: "whose own okfit.toml could not be read, so whether this project may write it is not known"
		}${ceiling.also.length === 0 ? "" : `; this project mounts it read-only too (${ceiling.also.join(", ")}, in ${root.where})`}.`,
		ceiling.state === "read"
			? "Make the change in the repository that holds the bundle: no setting of this project can lift this."
			: "Ask the user, or a session in the repository that holds the bundle, to repair that file; then try again.",
	].join("\n");

/** The exact refusal text: three lines joined by a newline, no trailing newline. */
export const denyReason = (path: string, root: ReadOnlyRoot): string => {
	if (root.ceiling !== undefined) return ceilingReason(path, root, root.ceiling);
	if (root.repository === true) {
		return [
			`okfit: refusing to write ${path}.`,
			`It is inside bundle "${root.name}", which belongs to a code repository, which okfit never writes from another project.`,
			"Make the change in that repository itself: no setting of this project can lift this.",
		].join("\n");
	}
	return [
		`okfit: refusing to write ${path}.`,
		`It is inside ${root.kind} "${root.name}", which ${root.enclosing === true ? "the project around it" : "this project"} mounts read-only (access = "read" in ${root.where}).`,
		root.enclosing === true
			? 'Make the change in a separate clone of that repository, or ask the user to set access = "read-write" for it there if it should be edited in place.'
			: 'Make the change in that repository itself, or ask the user to set access = "read-write" for it if this project should write there.',
	].join("\n");
};

/** The refusal for a command the guard could neither parse nor scan within its budget. */
export const TOO_COMPLEX_REASON = [
	"okfit: refusing to run this command unchecked.",
	"The access guard could not check it against what this project mounts read-only in time: it is too long or too complex to read, or names a path too long to resolve.",
	"Split it into smaller commands, or ask the user to run it.",
].join("\n");

/** How long the guard may spend reading and resolving one call's targets, in milliseconds. */
export const GUARD_BUDGET_MS = 3000;

/**
 * The latest the guard may still be working, in milliseconds after the invocation started, whatever the CLI call
 * took: under the hook's 10 s timeout, past which the host runs the tool unchecked.
 */
export const GUARD_TOTAL_MS = 9000;

/** A path function that resolves each argument once per call to `decide`. */
const memo = <T>(fn: (path: string) => T): ((path: string) => T) => {
	const cache = new Map<string, T>();
	return (path) => {
		if (cache.has(path)) return cache.get(path) as T;
		const value = fn(path);
		cache.set(path, value);
		return value;
	};
};

/** The target as written when it is absolute, else resolved against its own working directory. */
const shownPath = (target: { path: string; cwd: string }): string =>
	isAbsolute(target.path) ? target.path : resolve(target.cwd, target.path);

const asRequest = (value: unknown): GuardRequest | undefined => {
	if (!isRecord(value)) return undefined;
	const r = value;
	if (typeof r.tool !== "string" || typeof r.cwd !== "string" || typeof r.project_dir !== "string") return undefined;
	return {
		tool: r.tool,
		cwd: r.cwd,
		project_dir: r.project_dir,
		...(typeof r.file_path === "string" ? { file_path: r.file_path } : {}),
		...(typeof r.command === "string" ? { command: r.command } : {}),
		...(typeof r.patch === "string" ? { patch: r.patch } : {}),
		...(typeof r.notebook_path === "string" ? { notebook_path: r.notebook_path } : {}),
		...(typeof r.started_ms === "number" && Number.isFinite(r.started_ms) ? { started_ms: r.started_ms } : {}),
	};
};

/**
 * Allow or deny one tool call. Never throws: anything unexpected is an allow, except running out of time, which is
 * the too-complex deny. The time budget starts once the snapshot is loaded: `GUARD_BUDGET_MS` of reading and
 * resolving, and never past `GUARD_TOTAL_MS` after the invocation started.
 */
export const decide = (input: unknown, deps: Deps): Verdict => {
	const now = deps.now ?? Date.now;
	let startedAt = deps.startedAt ?? now();
	try {
		const request = asRequest(input);
		if (request === undefined) return ALLOW;
		const isBash = request.tool === "Bash";
		const isPatch = request.tool === "Patch";
		if (!isBash && !isPatch && !WRITE_TOOLS.includes(request.tool)) return ALLOW;
		const filePath = request.file_path ?? (request.tool === "NotebookEdit" ? request.notebook_path : undefined);
		const subject = isBash ? request.command : isPatch ? request.patch : filePath;
		if (subject === undefined) return ALLOW;
		// Too long to read: refused before the CLI is asked, so a slow CLI cannot push the answer past the timeout.
		if (isBash && subject.length > MAX_COMMAND_LENGTH) return { decision: "deny", reason: TOO_COMPLEX_REASON };
		// The hook's own start, when it says (guard.sh, before jq and node), and never later than ours.
		if (request.started_ms !== undefined) startedAt = Math.min(startedAt, request.started_ms);
		const hardCap = startedAt + GUARD_TOTAL_MS;
		const left = hardCap - now();
		if (left <= 0) return { decision: "deny", reason: TOO_COMPLEX_REASON };
		// Only the user grants profile code: `okfit trust` and `OKFIT_TRUSTED_ROOTS` are refused whatever the project's config
		// says and even when the CLI cannot be asked, so this runs before the snapshot and does not depend on it.
		if (isBash) {
			const found = findTrust(subject, deadlineAt(Math.min(now() + GUARD_BUDGET_MS, hardCap), now));
			if (found !== undefined) return { decision: "deny", reason: trustDenyReason(found.finding, found.words) };
		}
		const snapshot = deps.snapshot(request.project_dir, Math.min(left, CLI_TIMEOUT_MS));
		if (snapshot === undefined) return ALLOW;
		let { roots } = snapshot.envelope;
		// Nothing is read-only and nothing else is mounted that could become so.
		if (roots.length === 0 && (snapshot.envelope.mounts ?? []).length === 0) return ALLOW;
		let check = deadlineAt(Math.min(now() + GUARD_BUDGET_MS, hardCap), now);
		check();
		let targets: ReadonlyArray<WriteTarget>;
		if (isBash) {
			const read =
				deps.targets === undefined
					? guardTargets(subject, request.cwd, check)
					: { targets: deps.targets(subject, request.cwd), complete: true };
			if (!read.complete) return { decision: "deny", reason: TOO_COMPLEX_REASON };
			targets = read.targets;
		} else {
			targets = isPatch ? patchTargets(subject, request.cwd) : [{ path: subject, cwd: request.cwd }];
		}
		// Each directory a target passes through is resolved once, however many targets share it.
		const real = memo(deps.real);
		const readLink = memo(deps.readLink ?? nodeReadLink);
		// A bundle that appeared since the CLI was asked has a config the snapshot does not know, at or above the target.
		const reached = function* () {
			for (const target of targets) {
				if (tooLong(target.path, target.cwd)) continue;
				yield* placesOf(target.path, target.cwd, real, readLink, check);
			}
		};
		const unseen = unseenConfigs(snapshot, reached());
		if (unseen.length > 0) {
			const again = hardCap - now();
			if (again <= 0) return { decision: "deny", reason: TOO_COMPLEX_REASON };
			roots = deps.snapshot(request.project_dir, Math.min(again, CLI_TIMEOUT_MS), unseen)?.envelope.roots ?? roots;
			check = deadlineAt(Math.min(now() + GUARD_BUDGET_MS, hardCap), now);
		}
		for (const target of targets) {
			check();
			if (tooLong(target.path, target.cwd)) return { decision: "deny", reason: TOO_COMPLEX_REASON };
			const root =
				target.glob === undefined
					? rootOf(target.path, target.cwd, roots, real, readLink, check)
					: globRootOf(target.path, target.cwd, target.glob, roots, real, readLink, check);
			if (root !== undefined) return { decision: "deny", reason: denyReason(shownPath(target), root) };
		}
		return ALLOW;
	} catch (error) {
		if (error instanceof TooComplex) return { decision: "deny", reason: TOO_COMPLEX_REASON };
		deps.onError?.(error);
		return ALLOW;
	}
};

const readStdin = async (): Promise<string> => {
	const chunks: Array<Buffer> = [];
	for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
	return Buffer.concat(chunks).toString("utf8");
};

const run = async (): Promise<void> => {
	let verdict: Verdict = ALLOW;
	try {
		const input: unknown = JSON.parse(await readStdin());
		// Say so on stderr only when this call itself ran the CLI and got no usable answer.
		let cliFailed = false;
		const started = Date.now();
		const snapshot = (projectDir: string, timeoutMs: number, unseen?: ReadonlyArray<string>): Snapshot | undefined =>
			loadSnapshot(projectDir, {
				...(unseen === undefined ? {} : { unseen }),
				since: started,
				cacheDir: defaultCacheDir(),
				context: () => {
					const asked = Date.now();
					const answer = runContext(projectDir, process.env, timeoutMs);
					if (readEnvelope(answer) === undefined) {
						// Killed at what the budget had left, not at the CLI's own timeout: out of time, and not cached.
						if (timeoutMs < CLI_TIMEOUT_MS && Date.now() - asked >= timeoutMs) throw new DeadlineExceeded();
						cliFailed = true;
					}
					return answer;
				},
			});
		let threw = false;
		verdict = decide(input, {
			snapshot,
			real: nodeRealPath,
			// Node's own start, in epoch ms, so the total budget covers its startup; guard.sh's started_ms is earlier still.
			startedAt: Date.now() - performance.now(),
			onError: () => {
				threw = true;
			},
		});
		// One line at most: a throw is the more serious report.
		if (threw) process.stderr.write(FAILED_UNEXPECTEDLY);
		else if (cliFailed) process.stderr.write(CLI_FAILED);
	} catch {
		verdict = ALLOW;
		process.stderr.write(FAILED_UNEXPECTEDLY);
	}
	stdout.write(`${JSON.stringify(verdict)}\n`);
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

if (isEntry()) {
	process.on("uncaughtException", () => {
		process.stderr.write(FAILED_UNEXPECTEDLY);
		stdout.write(`${JSON.stringify(ALLOW)}\n`);
		process.exit(0);
	});
	await run();
	process.exitCode = 0;
}
