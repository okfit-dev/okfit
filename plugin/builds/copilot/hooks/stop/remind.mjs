import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
// src/guard/roots.ts
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
// src/guard/cache.ts
const TTL_MS = 6e4;
const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
const isCheckoutRef = (value) => isRecord(value) && typeof value.name === "string" && typeof value.path === "string" && value.path !== "" && !value.path.includes("\0");
const isRefList = (value) => value === void 0 || Array.isArray(value) && value.length <= 200 && value.every(isCheckoutRef);
const isEnvelope = (value) => isRecord(value) && typeof value.projectRoot === "string" && typeof value.cliVersion === "string" && isStringArray(value.configFiles) && isRefList(value.writableCheckoutRefs) && Array.isArray(value.roots) && value.roots.every((root) => isRecord(root) && typeof root.path === "string" && (root.kind === "checkout" || root.kind === "bundle") && typeof root.name === "string" && typeof root.where === "string");
const isStored = (value) => isRecord(value) && value.version === 1 && typeof value.at === "number" && (value.envelope === null || isEnvelope(value.envelope)) && Array.isArray(value.stamps) && value.stamps.every((stamp) => isRecord(stamp) && typeof stamp.path === "string" && (stamp.mtimeMs === null || typeof stamp.mtimeMs === "number"));
const mtimeOf = (path, link = false) => {
	try {
		return (link ? lstatSync(path) : statSync(path)).mtimeMs;
	} catch {
		return null;
	}
};
const isFresh = (stored, now) => {
	if (!stored.stamps.some((stamp) => stamp.link === true)) return false;
	if (!stored.stamps.every((stamp) => mtimeOf(stamp.path, stamp.link === true) === stamp.mtimeMs)) return false;
	return !(stored.envelope === null || stored.envelope.configFiles.length === 0) || now >= stored.at && now - stored.at < TTL_MS;
};
const fileFor = (cacheDir, projectDir) => join(cacheDir, `${createHash("sha256").update(projectDir).digest("hex").slice(0, 32)}.json`);
const ownerOnly = (path, wantDirectory) => {
	try {
		const info = lstatSync(path);
		if (wantDirectory ? !info.isDirectory() : !info.isFile()) return false;
		if (typeof process.getuid !== "function") return true;
		return info.uid === process.getuid() && (info.mode & 63) === 0;
	} catch {
		return false;
	}
};
const readCached = (file) => {
	if (!ownerOnly(file, false)) return void 0;
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		return isStored(parsed) ? parsed : void 0;
	} catch {
		return;
	}
};
const cachedSnapshot = (projectDir, cacheDir, now = Date.now()) => {
	if (!ownerOnly(cacheDir, true)) return void 0;
	const cached = readCached(fileFor(cacheDir, projectDir));
	if (cached === void 0 || cached.envelope === null || !isFresh(cached, now)) return void 0;
	return {
		version: 1,
		envelope: cached.envelope,
		stamps: cached.stamps,
		at: cached.at
	};
};
const defaultCacheDir = () => {
	let who;
	try {
		const info = userInfo();
		who = info.uid >= 0 ? String(info.uid) : info.username;
	} catch {
		who = process.env.USER ?? process.env.USERNAME ?? "user";
	}
	return join(tmpdir(), `okfit-guard-${who}`);
};
const resolveCli = (projectDir, env) => {
	const override = env.OKFIT_CLI_CMD;
	if (override !== void 0 && override !== "") {
		const words = override.split(/\s+/).filter((word) => word !== "");
		return words.length === 0 ? void 0 : words;
	}
	const local = join(projectDir, "node_modules", ".bin", "okfit");
	return [existsSync(local) ? local : "okfit"];
};
const runCli = (projectDir, env, args, timeoutMs) => {
	try {
		const [program, ...lead] = resolveCli(projectDir, env) ?? [];
		if (program === void 0) return void 0;
		try {
			return {
				stdout: execFileSync(program, [...lead, ...args], {
					cwd: projectDir,
					env,
					timeout: Math.max(1, timeoutMs),
					maxBuffer: 16777216,
					stdio: [
						"ignore",
						"pipe",
						"ignore"
					],
					encoding: "utf8"
				}),
				status: 0
			};
		} catch (error) {
			const failed = error;
			if (typeof failed.status === "number" && typeof failed.stdout === "string" && failed.stdout !== "") return {
				stdout: failed.stdout,
				status: failed.status
			};
			return;
		}
	} catch {
		return;
	}
};
const isBeneath = (inside) => inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
const readContained = (dir, file) => {
	try {
		const absolute = resolve(dir, file);
		if (!isBeneath(relative(dir, absolute))) return void 0;
		const info = lstatSync(absolute);
		if (!info.isFile() || info.size > 2097152) return void 0;
		if (!isBeneath(relative(realpathSync(dir), realpathSync(absolute)))) return void 0;
		return readFileSync(absolute);
	} catch {
		return;
	}
};
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const fingerprint = (items, projectDir, read = readContained, extra = []) => {
	const lines = items.flatMap((item) => {
		const dir = item.path === void 0 ? void 0 : resolve(projectDir, item.path);
		return item.paths.map((path) => {
			const line = JSON.stringify([item.checkout, path]);
			const bytes = dir === void 0 ? void 0 : read(dir, path);
			return bytes === void 0 ? line : `${line} ${sha256(bytes)}`;
		});
	});
	return sha256([...lines, ...extra.map((line) => JSON.stringify(line))].sort().join("\n"));
};
// ../node_modules/.pnpm/@effected+git@0.49.1_effect@4.2.1/node_modules/@effected/git/conflict-marker.js
const MARKER_KINDS = {
	"<": "ours",
	"|": "base",
	"=": "separator",
	">": "theirs"
};
const MARKER_SIZE = 7;
const isMarkerSpace = (char) => char === void 0 || char === " " || char === "	" || char === "\r" || char === "\n" || char === "\v" || char === "\f";
const conflictMarkerKind = (line) => {
	const char = line[0];
	if (char !== "<" && char !== "|" && char !== "=" && char !== ">") return void 0;
	for (let index = 1; index < MARKER_SIZE; index++) if (line[index] !== char) return void 0;
	return isMarkerSpace(line[MARKER_SIZE]) ? MARKER_KINDS[char] : void 0;
};
const scanConflictMarkers = (text) => {
	const found = [];
	let line = 1;
	let start = 0;
	while (start <= text.length) {
		const feed = text.indexOf("\n", start);
		const end = feed === -1 ? text.length : feed;
		const kind = conflictMarkerKind(text.slice(start, Math.min(end, start + MARKER_SIZE + 1)));
		if (kind !== void 0) found.push({
			line,
			kind
		});
		if (feed === -1) break;
		start = feed + 1;
		line++;
	}
	return found;
};
// src/stop/record.ts
const isTopic = (text) => text.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);
const CHECKOUT_NAME = /^[a-z][a-z0-9-]{1,31}$/;
const markerLines = (text) => scanConflictMarkers(text).filter((marker) => marker.kind === "ours" || marker.kind === "theirs").length;
const MAX_RECORD_BYTES = 1048576;
const MAX_MARKER_FILE_BYTES = 5242880;
const MAX_LISTED = 1e3;
const isPlainPath = (path) => path !== "" && !path.startsWith("/") && !path.includes("\0") && path.split("/").every((segment) => segment !== "" && segment !== "..");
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
const validPaths = (value) => Array.isArray(value) && value.length <= MAX_LISTED && value.every((item) => typeof item === "string") ? value : void 0;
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
const readInFlight = (dir) => {
	const parsed = readRecord(dir);
	if (parsed === void 0) return void 0;
	const entries = [];
	for (const item of parsed.entries.slice(0, MAX_LISTED)) {
		if (!isRecord(item) || item.state !== "needs-resolution") continue;
		const conflictPaths = validPaths(item.conflictPaths);
		if (typeof item.topic !== "string" || !isTopic(item.topic) || conflictPaths === void 0) continue;
		entries.push({
			topic: item.topic,
			conflictPaths
		});
	}
	const baselines = /* @__PURE__ */ new Map();
	if (Array.isArray(parsed.conflicted)) {
		for (const item of parsed.conflicted.slice(0, MAX_LISTED)) if (typeof item === "string") baselines.set(item, 0);
		else if (isRecord(item) && typeof item.path === "string") {
			const baseline = item.baseline;
			if (typeof baseline === "number" && Number.isSafeInteger(baseline) && baseline >= 0) baselines.set(item.path, baseline);
		}
	}
	return {
		entries,
		baselines,
		retired: Array.isArray(parsed.retired) && parsed.retired.length > 0
	};
};
const markerState = (dir, path) => {
	if (!isPlainPath(path)) return "unreadable";
	try {
		const file = resolve(dir, path);
		if (!isBeneath(relative(dir, file))) return "unreadable";
		let info;
		try {
			info = lstatSync(file);
		} catch (error) {
			const code = error.code;
			return code === "ENOENT" || code === "ENOTDIR" ? "gone" : "unreadable";
		}
		if (!info.isFile() || info.size > MAX_MARKER_FILE_BYTES) return "unreadable";
		const root = realpathSync(dir);
		const parent = relative(root, realpathSync(dirname(file)));
		if (parent !== "" && !isBeneath(parent)) return "unreadable";
		const text = new TextDecoder().decode(readFileSync(file));
		return markerLines(text);
	} catch {
		return "unreadable";
	}
};
const isClear = (state, baseline) => state === "gone" || state !== "unreadable" && state <= baseline;
// src/stop/main.ts
const ALLOW = { decision: "allow" };
const reasonFor = (checkout) => `okfit: ${checkout} has unsubmitted knowledge edits. Finish the okf-finalize sweep and run \`okfit bundles submit --topic <slug> --title <text>\`.`;
const submitFor = (checkout, topic) => `\`okfit bundles submit ${checkout} --topic ${topic} --title "<text>"\``;
const readRecords = (request, rows, deps) => {
	const inFlight = deps.inFlight ?? readInFlight;
	const markers = deps.markers ?? markerState;
	const lines = [];
	const extra = [];
	const covered = /* @__PURE__ */ new Set();
	const marked = /* @__PURE__ */ new Map();
	for (const ref of deps.checkouts?.(request.project_dir) ?? []) {
		if (!CHECKOUT_NAME.test(ref.checkout) || ref.path === void 0) continue;
		const dir = resolve(request.project_dir, ref.path);
		const view = inFlight(dir);
		if (view === void 0) continue;
		if (view.retired) {
			lines.push(`okfit: ${ref.checkout}: an earlier update's checkout move is unfinished; run okfit bundles settle ${ref.checkout} to see why. If it keeps failing, dropping the entry is the user's call: okfit bundles settle ${ref.checkout} --drop <topic>.`);
			extra.push(`${ref.checkout}\tretired`);
			covered.add(ref.checkout);
			continue;
		}
		const still = /* @__PURE__ */ new Set();
		for (const [path, baseline] of view.baselines) if (!isClear(markers(dir, path), baseline)) still.add(path);
		marked.set(ref.checkout, still);
		const hasEdits = rows.some((row) => row.checkout === ref.checkout && row.paths.some((path) => !still.has(path)));
		for (const entry of view.entries) {
			const clear = entry.conflictPaths.map((path) => isClear(markers(dir, path), view.baselines.get(path) ?? 0));
			for (const [i, path] of entry.conflictPaths.entries()) extra.push(`${ref.checkout}\t${entry.topic}\t${path}\t${clear[i] === true ? "clear" : "marked"}`);
			if (entry.conflictPaths.length > 0) {
				if (!clear.every(Boolean)) continue;
				lines.push(`okfit: ${ref.checkout} has a resolved conflict for ${entry.topic}. Run ${submitFor(ref.checkout, entry.topic)}.`);
			} else {
				if (!hasEdits) continue;
				lines.push(`okfit: ${ref.checkout} has a change for ${entry.topic} that needs a new submit. Run ${submitFor(ref.checkout, entry.topic)}.`);
			}
			covered.add(ref.checkout);
		}
	}
	return {
		lines,
		covered,
		marked,
		extra
	};
};
const mergeCheckouts = (seen, snapshot) => {
	const known = new Map(snapshot.map((ref) => [ref.checkout, ref]));
	const merged = seen.map((ref) => ref.path === void 0 ? known.get(ref.checkout) ?? ref : ref);
	const named = new Set(seen.map((ref) => ref.checkout));
	return [...merged, ...snapshot.filter((ref) => !named.has(ref.checkout))];
};
const snapshotCheckouts = (snapshot) => snapshot?.envelope.writableCheckoutRefs?.map((ref) => ({
	checkout: ref.name,
	path: ref.path
})) ?? [];
const decideStop = (request, deps) => {
	try {
		if (request.stop_hook_active) return ALLOW;
		if (request.session_id === "") {
			deps.note("okfit: the stop hook was given no session id; not reminding about unsubmitted edits.");
			return ALLOW;
		}
		const pending = deps.mayHaveEdits?.(request.project_dir) === false ? [] : deps.check(request.project_dir);
		if (pending === void 0) {
			deps.note("okfit: could not ask the okfit CLI what a submit would send; not reminding.");
			return ALLOW;
		}
		const records = readRecords(request, pending, deps);
		const rows = pending.map((row) => ({
			...row,
			paths: row.paths.filter((path) => records.marked.get(row.checkout)?.has(path) !== true)
		})).filter((row) => row.paths.length > 0 && !records.covered.has(row.checkout));
		if (rows.length === 0 && records.lines.length === 0) return ALLOW;
		const current = fingerprint(rows, request.project_dir, deps.read, records.extra);
		if (deps.state.read(request.session_id) === current) return ALLOW;
		try {
			deps.state.write(request.session_id, current);
		} catch {
			deps.note("okfit: could not record the stop reminder; not reminding about unsubmitted edits.");
			return ALLOW;
		}
		return {
			decision: "block",
			reason: [...records.lines, ...rows.map((row) => reasonFor(row.checkout))].join("\n")
		};
	} catch {
		deps.note("okfit: the stop reminder failed unexpectedly; allowing the stop.");
		return ALLOW;
	}
};
const CHECK_SCHEMA = "okfit.bundles.submit/1";
const QUIET_REFUSALS = /* @__PURE__ */ new Set([
	"no-contribute",
	"read-only",
	"unmanaged",
	"not-present"
]);
const NOTED = /* @__PURE__ */ new Set([
	"refused",
	"conflict",
	"invalid",
	"failed"
]);
const readOutcomes = (value, note) => {
	if (!isRecord(value) || value.schema !== CHECK_SCHEMA || !Array.isArray(value.outcomes)) return void 0;
	const rows = [];
	for (const entry of value.outcomes) {
		if (!isRecord(entry) || typeof entry.checkout !== "string" || typeof entry.outcome !== "string") continue;
		if (NOTED.has(entry.outcome)) {
			if (!(entry.outcome === "refused" && typeof entry.code === "string" && QUIET_REFUSALS.has(entry.code))) note(`okfit: ${entry.checkout} is ${entry.outcome} for a submit check; not reminding about it.`);
			continue;
		}
		if (entry.outcome !== "submitted" || entry.pr !== void 0 || entry.branch !== void 0) continue;
		const paths = Array.isArray(entry.paths) ? entry.paths.filter((p) => typeof p === "string") : [];
		rows.push({
			checkout: entry.checkout,
			...typeof entry.path === "string" ? { path: entry.path } : {},
			paths
		});
	}
	return rows;
};
const readCheckouts = (value) => {
	if (!isRecord(value) || value.schema !== CHECK_SCHEMA || !Array.isArray(value.outcomes)) return [];
	return value.outcomes.flatMap((entry) => isRecord(entry) && typeof entry.checkout === "string" ? [{
		checkout: entry.checkout,
		...typeof entry.path === "string" ? { path: entry.path } : {}
	}] : []);
};
const safeSessionFile = (dir, sessionId) => {
	const name = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
	const tag = createHash("sha256").update(sessionId).digest("hex").slice(0, 12);
	return join(dir, `${name === "" ? "_" : name}-${tag}.json`);
};
const STALE_MS = 2592e6;
const prune = (dir) => {
	try {
		const cutoff = Date.now() - STALE_MS;
		for (const name of readdirSync(dir)) {
			if (!name.endsWith(".json")) continue;
			try {
				const file = join(dir, name);
				if (statSync(file).mtimeMs < cutoff) unlinkSync(file);
			} catch {}
		}
	} catch {}
};
const fileState = (dir) => ({
	read: (sessionId) => {
		try {
			const parsed = JSON.parse(readFileSync(safeSessionFile(dir, sessionId), "utf8"));
			return isRecord(parsed) && typeof parsed.fingerprint === "string" ? parsed.fingerprint : void 0;
		} catch {
			return;
		}
	},
	write: (sessionId, value) => {
		mkdirSync(dir, {
			recursive: true,
			mode: 448
		});
		const file = safeSessionFile(dir, sessionId);
		const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
		writeFileSync(temp, JSON.stringify({ fingerprint: value }), {
			mode: 384,
			flag: "wx"
		});
		renameSync(temp, file);
		prune(dir);
	}
});
const defaultStateDir = (env) => {
	const xdg = env.XDG_STATE_HOME;
	const base = xdg !== void 0 && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state");
	return join(base, "okfit", "stop-remind");
};
const asRequest = (value) => {
	if (!isRecord(value) || typeof value.project_dir !== "string") return void 0;
	return {
		stop_hook_active: value.stop_hook_active === true,
		session_id: typeof value.session_id === "string" ? value.session_id : "",
		project_dir: value.project_dir
	};
};
const readStdin = async () => {
	const chunks = [];
	for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
	return Buffer.concat(chunks).toString("utf8");
};
const parseJson = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return;
	}
};
const run = async () => {
	let verdict = ALLOW;
	const note = (text) => {
		process.stderr.write(`${text}\n`);
	};
	try {
		const request = asRequest(parseJson(await readStdin()));
		if (request !== void 0) {
			let seen = [];
			let snapshot;
			let snapshotRead = false;
			const cached = (projectDir) => {
				if (!snapshotRead) {
					snapshot = cachedSnapshot(projectDir, defaultCacheDir());
					snapshotRead = true;
				}
				return snapshot;
			};
			verdict = decideStop(request, {
				mayHaveEdits: (projectDir) => cached(projectDir)?.envelope.writableCheckouts !== 0,
				check: (projectDir) => {
					const checked = runCli(projectDir, process.env, [
						"bundles",
						"submit",
						"--check",
						"--format",
						"json"
					], 1e4);
					if (checked === void 0) return void 0;
					const document = parseJson(checked.stdout);
					seen = readCheckouts(document);
					return readOutcomes(document, note);
				},
				checkouts: (projectDir) => mergeCheckouts(seen, snapshotCheckouts(cached(projectDir))),
				state: fileState(defaultStateDir(process.env)),
				note
			});
		}
	} catch {
		note("okfit: the stop reminder failed unexpectedly; allowing the stop.");
	}
	stdout.write(`${JSON.stringify(verdict)}\n`);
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
if (isEntry()) {
	process.on("uncaughtException", () => {
		process.stderr.write("okfit: the stop reminder failed unexpectedly; allowing the stop.\n");
		stdout.write(`${JSON.stringify(ALLOW)}\n`);
		process.exit(0);
	});
	await run();
	process.exitCode = 0;
}
export { decideStop, fileState, mergeCheckouts, readOutcomes, safeSessionFile };
