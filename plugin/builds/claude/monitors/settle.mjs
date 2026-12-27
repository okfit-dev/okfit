import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import process$1 from "node:process";
// ../node_modules/.pnpm/@effected+commands@0.31.0_effect@4.2.2/node_modules/@effected/commands/node-bounded.js
const MAX_TIMER_MS = 0x7fffffff;
const DEFAULT_GRACE_MS = 1e3;
const DEFAULT_MAX_OUTPUT_BYTES = 1e6;
const globalTimer = (callback, ms) => {
	const timer = setTimeout(callback, ms);
	return () => clearTimeout(timer);
};
const withoutArguments = (error) => {
	if (!(error instanceof Error)) return error;
	Reflect.deleteProperty(error, "spawnargs");
	if (error.code === "ERR_INVALID_ARG_VALUE") {
		const said = error.message;
		const message = said.replace(/ Received [\s\S]*$/, "");
		const stack = error.stack?.replace(said, () => message);
		error.message = message;
		if (stack !== void 0) error.stack = stack;
	}
	return error;
};
const spawnFailed = (error) => {
	const failure = error instanceof Error ? error : new Error(String(error));
	const code = failure.code;
	return {
		_tag: "SpawnFailed",
		error: failure,
		code: typeof code === "string" ? code : void 0
	};
};
const count = (name, value, fallback) => {
	if (value === void 0) return fallback;
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
	throw Object.assign(/* @__PURE__ */ new RangeError(`runBounded: ${name} must be a finite number of zero or more`), { code: "ERR_OUT_OF_RANGE" });
};
const capture = (max, onOverflow) => {
	const chunks = [];
	let kept = 0;
	let truncated = false;
	return {
		push: (chunk) => {
			const room = max - kept;
			if (chunk.length <= room) {
				chunks.push(chunk);
				kept += chunk.length;
				return;
			}
			if (room > 0) {
				chunks.push(chunk.subarray(0, room));
				kept = max;
			}
			if (!truncated) {
				truncated = true;
				onOverflow();
			}
		},
		text: () => Buffer.concat(chunks).toString("utf8"),
		truncated: () => truncated
	};
};
const runBounded$1 = (command, args, options) => new Promise((resolve) => {
	let timeoutMs;
	let graceMs;
	let maxOutputBytes;
	try {
		timeoutMs = Math.min(count("timeoutMs", options.timeoutMs ?? NaN, 0), MAX_TIMER_MS);
		graceMs = Math.min(count("graceMs", options.graceMs, DEFAULT_GRACE_MS), MAX_TIMER_MS);
		maxOutputBytes = count("maxOutputBytes", options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES);
	} catch (error) {
		return resolve(spawnFailed(error));
	}
	const host = options.host ?? process$1;
	const setTimer = host.setTimer ?? globalTimer;
	const abort = options.signal;
	const grouped = process$1.platform !== "win32";
	if (abort?.aborted) return resolve({
		_tag: "Stopped",
		reason: "aborted",
		parentSignal: null,
		escalated: false,
		code: null,
		signal: null,
		stdout: "",
		stderr: "",
		stdoutTruncated: false,
		stderrTruncated: false
	});
	let stopped;
	let escalated = false;
	let settled = false;
	let ended;
	let received;
	const cancels = [];
	const stdout = capture(maxOutputBytes, () => overflow());
	const stderr = capture(maxOutputBytes, () => overflow());
	let child;
	try {
		child = spawn(command, [...args], {
			stdio: [
				"ignore",
				"pipe",
				options.stderr ?? "pipe"
			],
			detached: grouped,
			windowsHide: true,
			...options.cwd === void 0 ? {} : { cwd: options.cwd },
			...options.env === void 0 ? {} : { env: options.env }
		});
	} catch (error) {
		return resolve(spawnFailed(withoutArguments(error)));
	}
	const send = (signal) => {
		const pid = child.pid;
		if (pid === void 0) return;
		try {
			if (grouped) process$1.kill(-pid, signal);
			else child.kill(signal);
		} catch {
			try {
				child.kill(signal);
			} catch {}
		}
	};
	const finish = (result) => {
		if (settled) return;
		settled = true;
		for (const cancel of cancels) cancel();
		resolve(result);
		if (received !== void 0 && host.listenerCount(received) === 0) try {
			host.kill(host.pid, received);
		} catch {}
	};
	const close = () => {
		const output = {
			stdout: stdout.text(),
			stderr: stderr.text(),
			stdoutTruncated: stdout.truncated(),
			stderrTruncated: stderr.truncated()
		};
		const code = ended?.code ?? null;
		const signal = ended?.signal ?? null;
		if (stopped === "deadline") finish({
			_tag: "TimedOut",
			escalated,
			code,
			signal,
			...output
		});
		else if (stopped !== void 0) finish({
			_tag: "Stopped",
			...stopped,
			escalated,
			code,
			signal,
			...output
		});
		else if (signal !== null) finish({
			_tag: "Killed",
			signal,
			...output
		});
		else finish({
			_tag: "Exited",
			code: code ?? -1,
			...output
		});
	};
	const escalate = () => {
		if (escalated || settled) return;
		escalated = true;
		send("SIGKILL");
		cancels.push(setTimer(() => {
			child.stdout?.destroy();
			child.stderr?.destroy();
			close();
		}, graceMs));
	};
	const terminate = (why) => {
		if (stopped !== void 0 || settled) return;
		stopped = why;
		send("SIGTERM");
		cancels.push(setTimer(escalate, graceMs));
	};
	function overflow() {
		if (options.onOverflow === "terminate") terminate({
			reason: "output-limit",
			parentSignal: null
		});
	}
	cancels.push(setTimer(() => terminate("deadline"), timeoutMs));
	if (abort !== void 0) {
		const onAbort = () => terminate({
			reason: "aborted",
			parentSignal: null
		});
		abort.addEventListener("abort", onAbort, { once: true });
		cancels.push(() => abort.removeEventListener("abort", onAbort));
	}
	for (const parentSignal of new Set(options.parentSignals ?? ["SIGTERM", "SIGINT"])) {
		const onSignal = () => {
			received ??= parentSignal;
			if (stopped === void 0) terminate({
				reason: "parent-signal",
				parentSignal
			});
			else escalate();
		};
		host.on(parentSignal, onSignal);
		cancels.push(() => host.off(parentSignal, onSignal));
	}
	child.stdout?.on("data", stdout.push);
	child.stderr?.on("data", stderr.push);
	child.on("error", (error) => {
		if (child.pid === void 0) finish(spawnFailed(withoutArguments(error)));
	});
	child.on("exit", (code, signal) => {
		ended = {
			code,
			signal
		};
	});
	child.on("close", (code, signal) => {
		ended ??= {
			code,
			signal
		};
		close();
	});
});
// src/guard/roots.ts
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
join(".config", "okfit.toml");
const resolveCli = (projectDir, env) => {
	const override = env.OKFIT_CLI_CMD;
	if (override !== void 0 && override !== "") {
		const words = override.split(/\s+/).filter((word) => word !== "");
		return words.length === 0 ? void 0 : words;
	}
	const local = join(projectDir, "node_modules", ".bin", "okfit");
	return [existsSync(local) ? local : "okfit"];
};
// src/stop/record.ts
const isTopic = (text) => text.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);
const CHECKOUT_NAME = /^[a-z][a-z0-9-]{1,31}$/;
const MAX_RECORD_BYTES = 1048576;
const readRegular = (file, cap) => {
	try {
		const info = lstatSync(file);
		if (!info.isFile() || info.size > cap) return void 0;
		return readFileSync(file, "utf8");
	} catch {
		return;
	}
};
const gitDirOf = (dir) => {
	try {
		const dot = join(dir, ".git");
		const info = lstatSync(dot);
		if (info.isDirectory()) return dot;
		if (!info.isFile()) return void 0;
		const text = readRegular(dot, 4096);
		const named = text === void 0 ? void 0 : /^gitdir: ([^\r\n]+)/.exec(text)?.[1];
		return named === void 0 ? void 0 : resolve(dir, named);
	} catch {
		return;
	}
};
const readRecord = (dir) => {
	const gitDir = gitDirOf(dir);
	if (gitDir === void 0) return void 0;
	const text = readRegular(join(gitDir, "okfit-submit.json"), MAX_RECORD_BYTES);
	if (text === void 0) return void 0;
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		return;
	}
	return isRecord(parsed) && Array.isArray(parsed.entries) ? parsed : void 0;
};
const hasInFlight = (dir) => {
	const parsed = readRecord(dir);
	return parsed !== void 0 && (parsed.entries.length > 0 || Array.isArray(parsed.retired) && parsed.retired.length > 0);
};
// src/settle-monitor/lines.ts
const MAX_ROWS = 200;
const MAX_OUTCOMES = 1e3;
const MAX_ENTRIES = 1e3;
const isPr = (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const numberOf = (value) => value === 0 ? "" : isPr(value) ? ` (#${value})` : void 0;
const settleCommand = (checkout) => `run okfit bundles settle ${checkout}`;
const NEXT = /* @__PURE__ */ new Set([
	"submit",
	"drop",
	"settle",
	"none"
]);
const nextOf = (value) => NEXT.has(value) ? value : "settle";
const POSITION = /^#[1-9][0-9]{0,8}$/;
const subjectOf = (topic) => topic === "" ? { kind: "none" } : isTopic(topic) ? {
	kind: "topic",
	topic
} : POSITION.test(topic) ? {
	kind: "position",
	position: topic
} : void 0;
const entryOf = (subject) => subject.kind === "topic" ? subject.topic : subject.kind === "position" ? `entry ${subject.position.slice(1)}` : "";
const asksForDrop = (row) => isRecord(row) && row.status === "needs-resolution" && nextOf(row.next) === "drop";
const resolutionStep = (next, subject, checkout) => {
	if (next === "submit" && subject.kind === "topic") return `resolve it, then run okfit bundles submit ${checkout} --topic ${subject.topic} --title "<text>"`;
	const advice = `a submit cannot fix it; ${settleCommand(checkout)} to see why, or dropping it is the user's call:`;
	if (next === "drop" && subject.kind === "topic") return `${advice} okfit bundles settle ${checkout} --drop ${subject.topic}`;
	if (next === "drop" && subject.kind === "position") return `${advice} okfit bundles settle ${checkout} --drop '${subject.position}'`;
	return settleCommand(checkout);
};
const FOREGROUND = {
	land: (topic, checkout, pr) => `okfit: the pull request for ${topic} in ${checkout} merged${pr}; ${settleCommand(checkout)}`,
	withdraw: (topic, checkout, pr) => `okfit: the pull request for ${topic} in ${checkout} was closed${pr}; ${settleCommand(checkout)}`,
	resolve: (topic, checkout, pr) => `okfit: the pull request for ${topic} in ${checkout}${pr} conflicts with the followed branch; ${settleCommand(checkout)}`,
	sign: (topic, checkout, pr) => `okfit: the repair for ${topic} in ${checkout}${pr} needs a signature okfit cannot make in the background; ${settleCommand(checkout)}`,
	finish: (topic, checkout, pr) => `okfit: an earlier update's checkout move for ${topic} in ${checkout}${pr} is unfinished; ${settleCommand(checkout)}`
};
const isForegroundAction = (value) => typeof value === "string" && Object.hasOwn(FOREGROUND, value);
const verdictOf = (checkout, row, manyDrops) => {
	if (!isRecord(row) || typeof row.status !== "string" || typeof row.topic !== "string") return void 0;
	const subject = subjectOf(row.topic);
	if (subject === void 0) return void 0;
	const key = `${checkout}/${row.topic}`;
	if (row.status === "failed") return {
		key,
		verdict: {
			state: "failed",
			line: `okfit: okfit could not settle ${subject.kind === "none" ? checkout : `${entryOf(subject)} in ${checkout}`}; ${settleCommand(checkout)}`
		}
	};
	if (row.status === "needs-resolution" && subject.kind === "position") {
		const number = numberOf(row.pr);
		if (number === void 0) return void 0;
		const next = nextOf(row.next);
		return {
			key,
			verdict: {
				state: `needs-resolution:${next}:${row.pr}`,
				line: `okfit: the pull request${number} for ${entryOf(subject)} in ${checkout} needs your resolution; ${resolutionStep(manyDrops && next === "drop" ? "settle" : next, subject, checkout)}`
			}
		};
	}
	if (row.status === "needs-foreground" && subject.kind !== "none") {
		const number = numberOf(row.pr);
		if (number === void 0 || subject.kind === "position" && row.action !== "finish") return void 0;
		const known = isForegroundAction(row.action) ? row.action : void 0;
		return {
			key,
			verdict: {
				state: `needs-foreground${known === void 0 ? "" : `:${known}`}:${row.pr}`,
				line: known === void 0 ? void 0 : FOREGROUND[known](entryOf(subject), checkout, number)
			}
		};
	}
	if (subject.kind !== "topic") return void 0;
	const topic = subject.topic;
	const quiet = (state) => ({
		key,
		verdict: {
			state,
			line: void 0
		}
	});
	if (row.status === "needs-resolution") {
		const number = numberOf(row.pr);
		if (number === void 0) return void 0;
		const next = nextOf(row.next);
		return {
			key,
			verdict: {
				state: `needs-resolution:${next}:${row.pr}`,
				line: `okfit: the pull request for ${topic} in ${checkout}${number} needs your resolution; ${resolutionStep(manyDrops && next === "drop" ? "settle" : next, subject, checkout)}`
			}
		};
	}
	if (!isPr(row.pr)) return void 0;
	const pr = row.pr;
	const state = (kind) => `${kind}:${pr}`;
	switch (row.status) {
		case "repaired": return {
			key,
			verdict: {
				state: state("repaired"),
				line: `okfit: okfit rebuilt the pull request for ${topic} in ${checkout} (#${pr}) on the followed branch and pushed it`
			}
		};
		case "waiting": return row.on === "approval" ? {
			key,
			verdict: {
				state: state("waiting:approval"),
				line: `okfit: the pull request for ${topic} in ${checkout} (#${pr}) is waiting for a review`
			}
		} : quiet(state("waiting"));
		case "requeued":
		case "landed":
		case "withdrawn":
		case "dropped":
		case "restored": return quiet(state(row.status));
		default: return;
	}
};
const linesFor = (previous, reports, allowed) => {
	const lines = [];
	const printed = /* @__PURE__ */ new Set();
	const next = /* @__PURE__ */ new Map();
	for (const report of reports.slice(0, MAX_ROWS)) {
		if (!isRecord(report) || report.status !== "settled" || !Array.isArray(report.outcomes)) continue;
		const checkout = report.checkout;
		if (typeof checkout !== "string" || !CHECKOUT_NAME.test(checkout) || !allowed.has(checkout)) continue;
		const outcomes = report.outcomes;
		const manyDrops = outcomes.filter(asksForDrop).length > 1;
		for (const row of outcomes.slice(0, MAX_OUTCOMES)) {
			if (next.size >= MAX_ENTRIES) break;
			const found = verdictOf(checkout, row, manyDrops);
			if (found === void 0) continue;
			next.set(found.key, found.verdict.state);
			const line = found.verdict.line;
			if (line !== void 0 && previous.get(found.key) !== found.verdict.state && !printed.has(line)) {
				printed.add(line);
				lines.push(line);
			}
		}
	}
	return {
		lines,
		next
	};
};
// src/settle-monitor/main.ts
const DEFAULT_IDLE_MS = 6e4;
const DEFAULT_POLL_MS = 6e4;
const DEFAULT_CALL_MS = 12e4;
const MAX_BACKOFF_MS = 3e5;
const SETTLE_SCHEMA = "okfit.bundles.settle/1";
const millis = (value, fallback) => value !== void 0 && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : fallback;
const waitAfter = (pollMs, failures) => failures <= 0 ? pollMs : Math.min(pollMs * 2 ** Math.min(failures, 30), Math.max(MAX_BACKOFF_MS, pollMs));
const runBounded = async (command, args, cwd, env, limitMs, stop) => {
	const [program, ...lead] = command;
	if (program === void 0 || stop.aborted) return void 0;
	const result = await runBounded$1(program, [...lead, ...args], {
		timeoutMs: limitMs,
		cwd,
		env,
		stderr: "ignore",
		onOverflow: "terminate",
		signal: stop,
		parentSignals: []
	});
	return result._tag === "Exited" ? {
		status: result.code,
		stdout: result.stdout
	} : void 0;
};
const childEnv = (env) => {
	const { OKFIT_HOST_NODE_OPTIONS: host, ...rest } = env;
	return host === void 0 ? rest : {
		...rest,
		NODE_OPTIONS: host
	};
};
const parse = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return;
	}
};
const checkoutsOf = (document, fallbackRoot) => {
	if (!isRecord(document) || !Array.isArray(document.checkouts)) return [];
	const root = typeof document.project_root === "string" && isAbsolute(document.project_root) ? document.project_root : fallbackRoot;
	const found = [];
	for (const entry of document.checkouts.slice(0, 200)) if (isRecord(entry) && entry.managed === true && entry.state === "present" && entry.access === "read-write" && typeof entry.name === "string" && CHECKOUT_NAME.test(entry.name) && typeof entry.path === "string" && entry.path !== "") found.push({
		name: entry.name,
		dir: resolve(root, entry.path)
	});
	return found;
};
const settleReports = (ran) => {
	if (ran === void 0 || ran.status !== 0 && ran.status !== 1 && ran.status !== 64) return void 0;
	const document = parse(ran.stdout);
	return isRecord(document) && document.schema === SETTLE_SCHEMA && Array.isArray(document.checkouts) ? document.checkouts : void 0;
};
const sleep = (ms, stop) => new Promise((done) => {
	if (stop.aborted) return done();
	const finish = () => {
		clearTimeout(timer);
		stop.removeEventListener("abort", finish);
		done();
	};
	const timer = setTimeout(finish, ms);
	stop.addEventListener("abort", finish, { once: true });
});
const monitor = async (options) => {
	const { projectDir, env, emit, stop } = options;
	const idleMs = millis(env.OKFIT_SETTLE_IDLE_MS, DEFAULT_IDLE_MS);
	const pollMs = millis(env.OKFIT_SETTLE_POLL_MS, DEFAULT_POLL_MS);
	const callMs = millis(env.OKFIT_SETTLE_CALL_MS, DEFAULT_CALL_MS);
	let previous = /* @__PURE__ */ new Map();
	let failures = 0;
	for (let tick = 1; !stop.aborted; tick++) {
		let wait = idleMs;
		const cli = resolveCli(projectDir, env);
		if (cli !== void 0) {
			const context = await runBounded(cli, [
				"context",
				"--format",
				"json"
			], projectDir, env, Math.min(callMs, 3e4), stop);
			const document = context?.status === 0 ? parse(context.stdout) : void 0;
			const checkouts = isRecord(document) ? checkoutsOf(document, projectDir) : void 0;
			if (stop.aborted) return;
			if (checkouts === void 0) {
				failures++;
				wait = waitAfter(idleMs, failures);
			} else if (checkouts.some((checkout) => hasInFlight(checkout.dir))) {
				const ran = await runBounded(cli, [
					"bundles",
					"settle",
					"--remote-only",
					"--format",
					"json"
				], projectDir, env, callMs, stop);
				const reports = stop.aborted ? void 0 : settleReports(ran);
				if (reports === void 0) {
					if (!stop.aborted) failures++;
				} else {
					failures = 0;
					const found = linesFor(previous, reports, new Set(checkouts.map((checkout) => checkout.name)));
					previous = found.next;
					for (const line of found.lines) emit(line);
				}
				wait = waitAfter(pollMs, failures);
			} else {
				previous = /* @__PURE__ */ new Map();
				failures = 0;
			}
		}
		if (options.maxTicks !== void 0 && tick >= options.maxTicks) return;
		await sleep(wait, stop);
	}
};
const isEntry = () => {
	const entry = process.argv[1];
	if (entry === void 0) return false;
	try {
		return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
};
if (isEntry() && process.argv.includes("--probe")) process.exitCode = 0;
else if (isEntry()) {
	const controller = new AbortController();
	const quit = () => controller.abort();
	process.on("SIGTERM", quit);
	process.on("SIGINT", quit);
	process.on("SIGHUP", quit);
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
			...ticks > 0 ? { maxTicks: ticks } : {}
		});
	} catch {}
	process.exitCode = 0;
}
export { checkoutsOf, childEnv, millis, monitor, settleReports, waitAfter };
