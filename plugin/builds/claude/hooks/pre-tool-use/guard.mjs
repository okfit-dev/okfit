import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename as basename$1, dirname, isAbsolute, join, posix, relative, resolve as resolve$2, sep } from "node:path";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir, userInfo } from "node:os";
// src/guard/deadline.ts
var TooComplex = class extends Error {};
var DeadlineExceeded = class extends TooComplex {};
const noDeadline = () => {};
const deadlineAt = (at, now) => () => {
	if (now() > at) throw new DeadlineExceeded();
};
// src/guard/roots.ts
const OWN_CONFIG = "okfit.toml";
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const asArray = (value) => Array.isArray(value) ? value : [];
const readSource = (value) => isRecord(value) && typeof value.path === "string" && typeof value.tier === "string" ? {
	path: value.path,
	tier: value.tier
} : void 0;
const readEntry = (value) => isRecord(value) && typeof value.name === "string" && typeof value.path === "string" && typeof value.access === "string" ? {
	name: value.name,
	path: value.path,
	access: value.access,
	declaredIn: typeof value.declared_in === "string" ? value.declared_in : "project",
	state: typeof value.state === "string" ? value.state : "",
	readOnlyBy: asArray(value.read_only_by).filter((name) => typeof name === "string")
} : void 0;
const defined = (value) => value !== void 0;
const MERGED_TIERS = [
	"system",
	"user",
	"project"
];
const tierList = (tiers) => tiers.length <= 1 ? tiers[0] ?? "project" : `${tiers.slice(0, -1).join(", ")} or ${tiers[tiers.length - 1]}`;
const whereText = (declaredIn, sources) => {
	if (declaredIn === "local") {
		const local = sources.filter((source) => source.tier === "local");
		return local.length === 1 && local[0] !== void 0 ? `the local config file (${local[0].path})` : "the local config file";
	}
	const merged = sources.filter((source) => source.tier !== "local");
	const tiers = MERGED_TIERS.filter((tier) => merged.some((source) => source.tier === tier));
	const label = `the ${tierList(tiers)} config`;
	if (merged.length === 1 && merged[0] !== void 0) return `${label} (${merged[0].path})`;
	return tiers.length > 1 ? `${label} (${merged.map((source) => source.path).join(", ")})` : label;
};
const readMounted = (value) => isRecord(value) && typeof value.name === "string" && typeof value.path === "string" && typeof value.config === "string" ? {
	path: value.path,
	kind: "checkout",
	name: value.name,
	where: value.config,
	enclosing: true
} : void 0;
const readEnclosing = (value) => isRecord(value) ? {
	roots: value.own_config === true ? [] : asArray(value.read_only).map(readMounted).filter(defined),
	sources: asArray(value.sources).filter((source) => typeof source === "string")
} : void 0;
const isInside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
const readEnvelope = (value) => {
	if (!isRecord(value) || typeof value.project_root !== "string") return void 0;
	const projectRoot = value.project_root;
	const sources = asArray(value.config_sources).map(readSource).filter(defined);
	const roots = [];
	const readCheckoutPaths = [];
	for (const checkout of asArray(value.checkouts).map(readEntry).filter(defined)) {
		if (checkout.access !== "read") continue;
		const path = resolve$2(projectRoot, checkout.path);
		readCheckoutPaths.push(path);
		roots.push({
			path,
			kind: "checkout",
			name: checkout.name,
			where: whereText(checkout.declaredIn, sources)
		});
	}
	const held = [];
	const bundleConfigs = [];
	for (const bundle of asArray(value.bundles).map(readEntry).filter(defined)) {
		const path = resolve$2(projectRoot, bundle.path);
		bundleConfigs.push(join(path, OWN_CONFIG));
		if (bundle.access !== "read") continue;
		const where = whereText(bundle.declaredIn, sources);
		if (bundle.readOnlyBy.includes(OWN_CONFIG)) {
			const also = bundle.readOnlyBy.filter((name) => name !== OWN_CONFIG).map((name) => name.startsWith("[") ? name : `checkout "${name}"`);
			held.push({
				path,
				kind: "bundle",
				name: bundle.name,
				where,
				ceiling: {
					state: bundle.state === "invalid" ? "unread" : "read",
					also
				}
			});
			continue;
		}
		if (readCheckoutPaths.some((root) => isInside(path, root))) continue;
		roots.push({
			path,
			kind: "bundle",
			name: bundle.name,
			where
		});
	}
	roots.unshift(...held);
	const ownConfig = sources.some((source) => source.tier === "project" || source.tier === "local");
	const enclosing = ownConfig ? void 0 : readEnclosing(value.enclosing_checkout);
	roots.push(...enclosing?.roots ?? []);
	const checkoutDirs = asArray(value.checkouts).map(readEntry).filter(defined).map(({ path }) => resolve$2(projectRoot, path));
	const alone = checkoutDirs.length === 0 && bundleConfigs.length <= 1 && typeof value.bundle_root === "string";
	return {
		projectRoot,
		writableCheckouts: asArray(value.checkouts).filter((entry) => isRecord(entry) && entry.access === "read-write" && entry.managed === true && entry.state === "present").length,
		cliVersion: typeof value.cli_version === "string" ? value.cli_version : "",
		roots,
		configFiles: [...sources.map((source) => source.path), ...enclosing?.sources ?? []],
		bundleConfigs,
		checkoutDirs,
		mounts: alone ? [] : [
			projectRoot,
			...checkoutDirs,
			...bundleConfigs.map((file) => dirname(file))
		],
		...ownConfig ? {} : { expires: true }
	};
};
// src/guard/cache.ts
const TTL_MS = 6e4;
const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
const isEnvelope = (value) => isRecord(value) && typeof value.projectRoot === "string" && typeof value.cliVersion === "string" && isStringArray(value.configFiles) && isStringArray(value.bundleConfigs) && isStringArray(value.mounts) && isStringArray(value.checkoutDirs) && Array.isArray(value.roots) && value.roots.every((root) => isRecord(root) && typeof root.path === "string" && (root.kind === "checkout" || root.kind === "bundle") && typeof root.name === "string" && typeof root.where === "string");
const isStored = (value) => isRecord(value) && value.version === 2 && typeof value.at === "number" && (value.envelope === null || isEnvelope(value.envelope)) && Array.isArray(value.stamps) && value.stamps.every((stamp) => isRecord(stamp) && typeof stamp.path === "string" && (stamp.mtimeMs === null || typeof stamp.mtimeMs === "number") && (stamp.id === null || typeof stamp.id === "string"));
const CONFIG = "okfit.toml";
const stampOf = (path, link = false) => {
	const by = (stat) => {
		const info = stat(path);
		return {
			path,
			mtimeMs: info.mtimeMs,
			id: `${info.dev}:${info.ino}`,
			...link ? { link: true } : {}
		};
	};
	try {
		return by(link ? lstatSync : statSync);
	} catch {
		try {
			return by(lstatSync);
		} catch {
			return {
				path,
				mtimeMs: null,
				id: null,
				...link ? { link: true } : {}
			};
		}
	}
};
const stampsFor = (projectDir, envelope, seen = []) => {
	const paths = /* @__PURE__ */ new Set([
		projectDir,
		join(projectDir, ".config"),
		...seen
	]);
	if (envelope !== null) {
		paths.add(envelope.projectRoot);
		for (const file of envelope.bundleConfigs ?? []) paths.add(file);
		for (const dir of envelope.checkoutDirs ?? []) paths.add(dir).add(join(dir, CONFIG));
		for (const file of envelope.configFiles) {
			paths.add(file);
			paths.add(dirname(file));
		}
	}
	const bin = join(projectDir, "node_modules", ".bin", "okfit");
	return [...[...paths].map((path) => stampOf(path)), stampOf(bin, true)];
};
const unseenConfigs = (snapshot, targets, noted = /* @__PURE__ */ new Map()) => {
	const mounts = snapshot.envelope.mounts ?? [];
	if (mounts.length === 0) return [];
	const real = (path) => {
		try {
			return realpathSync.native(path);
		} catch {
			return path;
		}
	};
	const bases = [...new Set(mounts.flatMap((path) => [path, real(path)]))];
	const known = new Set(snapshot.stamps.flatMap(({ path, id }) => id === null ? [] : [path, id]));
	const unseen = /* @__PURE__ */ new Set();
	for (const target of targets) for (let at = target; bases.some((base) => isInside(at, base)); at = dirname(at)) {
		if (!noted.has(at)) {
			const file = join(at, CONFIG);
			const { id } = stampOf(file);
			noted.set(at, id === null || known.has(file) || known.has(id) ? void 0 : file);
		}
		const file = noted.get(at);
		if (file !== void 0) unseen.add(file);
		if (dirname(at) === at) break;
	}
	return [...unseen];
};
const isFresh = (stored, now) => {
	if (!stored.stamps.some((stamp) => stamp.link === true)) return false;
	const same = (stamp) => {
		const now = stampOf(stamp.path, stamp.link === true);
		return now.mtimeMs === stamp.mtimeMs && now.id === stamp.id;
	};
	if (!stored.stamps.every(same)) return false;
	return !(stored.envelope === null || stored.envelope.expires === true || stored.envelope.configFiles.length === 0) || now >= stored.at && now - stored.at < TTL_MS;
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
const store = (file, stored) => {
	const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify(stored), { mode: 384 });
		renameSync(temp, file);
	} catch {
		try {
			rmSync(temp, { force: true });
		} catch {}
	}
};
const prepareCacheDir = (cacheDir) => {
	try {
		mkdirSync(cacheDir, {
			recursive: true,
			mode: 448
		});
	} catch {}
	return ownerOnly(cacheDir, true);
};
const loadSnapshot = (projectDir, deps) => {
	const now = (deps.now ?? Date.now)();
	const usable = prepareCacheDir(deps.cacheDir);
	const file = fileFor(deps.cacheDir, projectDir);
	const read = usable ? readCached(file) : void 0;
	const cached = read !== void 0 && isFresh(read, now) ? read : void 0;
	const { unseen = [] } = deps;
	if (cached !== void 0 && unseen.length === 0) return cached.envelope === null ? void 0 : {
		version: 2,
		envelope: cached.envelope,
		stamps: cached.stamps,
		at: cached.at
	};
	const answered = cached !== void 0 && cached.envelope !== null && cached.at >= (deps.since ?? Number.POSITIVE_INFINITY);
	let envelope;
	try {
		envelope = answered ? cached.envelope ?? void 0 : readEnvelope(deps.context());
	} catch (error) {
		if (error instanceof DeadlineExceeded) throw error;
		envelope = void 0;
	}
	if (envelope === void 0 && unseen.length > 0 && cached !== void 0 && cached.envelope !== null) envelope = {
		...cached.envelope,
		expires: true
	};
	const seen = unseen.length === 0 ? [] : [...unseen, ...(cached?.stamps ?? []).flatMap(configOf)];
	const stored = {
		version: 2,
		envelope: envelope ?? null,
		stamps: stampsFor(projectDir, envelope ?? null, seen),
		at: answered ? cached.at : now
	};
	if (usable) store(file, stored);
	return envelope === void 0 ? void 0 : {
		version: 2,
		envelope,
		stamps: stored.stamps,
		at: now
	};
};
const configOf = ({ path, id }) => id !== null && basename$1(path) === CONFIG ? [path] : [];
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
const CLI_TIMEOUT_MS = 8e3;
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
					killSignal: "SIGKILL",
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
const runContext = (projectDir, env, timeoutMs = CLI_TIMEOUT_MS) => {
	try {
		const run = runCli(projectDir, env, [
			"context",
			"--format",
			"json"
		], Math.min(timeoutMs, CLI_TIMEOUT_MS));
		return run === void 0 || run.status !== 0 ? void 0 : JSON.parse(run.stdout);
	} catch {
		return;
	}
};
// src/guard/patch.ts
const HEADER = /^\*\*\*\s*(?:add\s+file|update\s+file|delete\s+file|move\s+to)\s*:\s*(.+)$/i;
const patchTargets = (patch, cwd) => {
	const out = [];
	for (const line of patch.split(/\r?\n/)) {
		const path = HEADER.exec(line.trim())?.[1]?.trim();
		if (path !== void 0 && path !== "") out.push({
			path,
			cwd
		});
	}
	return out;
};
// src/guard/path.ts
const nodeRealPath = (path) => {
	try {
		return realpathSync.native(path);
	} catch {
		return;
	}
};
const nodeReadLink = (path) => {
	try {
		return readlinkSync(path);
	} catch {
		return;
	}
};
const MAX_LINK_HOPS = 16;
const realWithRemainder = (absolute, real, readLink, hops, check) => {
	let current = absolute;
	const pieces = [];
	const withRest = (base) => pieces.length === 0 ? base : join(base, ...pieces.reverse());
	for (;;) {
		check();
		const resolved = real(current);
		if (resolved !== void 0) return withRest(resolved);
		const link = readLink(current);
		if (link !== void 0) {
			if (hops <= 0) return absolute;
			return withRest(realWithRemainder(resolve$2(dirname(current), link), real, readLink, hops - 1, check));
		}
		const parent = dirname(current);
		if (parent === current) return absolute;
		pieces.push(relative(parent, current));
		current = parent;
	}
};
const MAX_PATH_BYTES = 4096;
const tooLong = (target, cwd) => Buffer.byteLength(isAbsolute(target) ? target : join(cwd, target)) > MAX_PATH_BYTES;
const placesOf = (target, cwd, real, readLink = nodeReadLink, check = noDeadline) => {
	const written = resolve$2(isAbsolute(target) ? target : join(cwd, target));
	return [written, realWithRemainder(written, real, readLink, MAX_LINK_HOPS, check)];
};
const rootOf = (target, cwd, roots, real, readLink = nodeReadLink, check = noDeadline) => {
	const candidates = placesOf(target, cwd, real, readLink, check);
	for (const root of roots) {
		const realRoot = real(root.path);
		if (realRoot === void 0) continue;
		const bases = [resolve$2(root.path), realRoot];
		if (candidates.some((candidate) => bases.some((base) => isInside(candidate, base)))) return root;
	}
};
const globRootOf = (dir, cwd, glob, roots, real, readLink = nodeReadLink, check = noDeadline) => {
	const candidates = placesOf(dir, cwd, real, readLink, check);
	for (const root of roots) {
		const realRoot = real(root.path);
		if (realRoot === void 0) continue;
		for (const base of [resolve$2(root.path), realRoot]) for (const candidate of candidates) {
			check();
			if (isInside(candidate, base)) return root;
			if (!isInside(base, candidate)) continue;
			if (glob === "open") return root;
			const parts = relative(candidate, base).split(sep);
			if (glob.slice(0, parts.length).every((pattern, i) => pattern.test(parts[i] ?? ""))) return root;
		}
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Function.js
const dual = function(arity, body) {
	switch (arity) {
		case 0:
		case 1: throw new RangeError(`Invalid arity ${arity}`);
		case 2: return function(a, b) {
			if (arguments.length >= 2) return body(a, b);
			return function(self) {
				return body(self, a);
			};
		};
		case 3: return function(a, b, c) {
			if (arguments.length >= 3) return body(a, b, c);
			return function(self) {
				return body(self, a, b);
			};
		};
	}
	return function() {
		if (typeof arity === "function" ? arity(arguments) : arguments.length >= arity) return body.apply(this, arguments);
		const args = Array.prototype.slice.call(arguments);
		return (self) => body(self, ...args);
	};
};
const identity = (a) => a;
const constant = (value) => () => value;
const constTrue = /*#__PURE__*/ constant(true);
const constFalse = /*#__PURE__*/ constant(false);
const constUndefined = /*#__PURE__*/ constant(void 0);
const constVoid = constUndefined;
function memoize(f) {
	const cache = /* @__PURE__ */ new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		return result;
	};
}
function memoizeIdempotent(f) {
	const cache = /* @__PURE__ */ new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		if (result !== a) cache.set(result, result);
		return result;
	};
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/equal.js
const errorSiteKeys = [
	"line",
	"column",
	"sourceURL",
	"originalLine",
	"originalColumn"
];
const ownKeys = (obj) => {
	const names = Object.getOwnPropertyNames(obj);
	const syms = Object.getOwnPropertySymbols(obj);
	return syms.length > 0 ? [...names, ...syms] : names;
};
const getAllObjectKeys = (obj) => {
	const own = ownKeys(obj);
	const proto = Object.getPrototypeOf(obj);
	if (proto === Object.prototype || proto === null) return own;
	const keys = new Set(own);
	if (obj instanceof Error) {
		keys.delete("stack");
		for (const key of errorSiteKeys) if (!Object.prototype.propertyIsEnumerable.call(obj, key)) keys.delete(key);
	}
	let current = proto;
	while (current !== null && current !== Object.prototype && !(typeof current === "function" && Object.getOwnPropertyDescriptor(current, "caller")?.get)) {
		for (const key of ownKeys(current)) keys.add(key);
		current = Object.getPrototypeOf(current);
	}
	if (typeof obj.constructor === "function" && proto === obj.constructor.prototype) keys.delete("constructor");
	return keys;
};
const byReferenceInstances = /*#__PURE__*/ new WeakSet();
const iteratorPrototype = /*#__PURE__*/ Object.getPrototypeOf(/*#__PURE__*/ Object.getPrototypeOf(/*#__PURE__*/ [][Symbol.iterator]()));
const asyncIteratorPrototype = /*#__PURE__*/ Object.getPrototypeOf(/*#__PURE__*/ Object.getPrototypeOf(async function* () {}.prototype));
const opaqueKey = (u) => {
	for (let p = Object.getPrototypeOf(u); p !== null; p = Object.getPrototypeOf(p)) {
		const tag = Object.getOwnPropertyDescriptor(p, Symbol.toStringTag)?.value;
		const serialize = tag === "URLSearchParams" && Object.getOwnPropertyDescriptor(p, "toString")?.value;
		if (typeof serialize === "function") return "" + serialize.call(u);
		if (p === iteratorPrototype || p === asyncIteratorPrototype || tag === "AbstractRange" || tag === "Headers" || tag === "FormData" || Object.hasOwn(p, "DOCUMENT_NODE") && Object.hasOwn(p, "nodeType") || Object.hasOwn(p, "compareBoundaryPoints") && Object.hasOwn(p, "startOffset")) return u;
	}
};
const objectKind = (u) => Array.isArray(u) ? 5 : ArrayBuffer.isView(u) ? u instanceof DataView ? 7 : 6 : Object.getPrototypeOf(u) === Object.prototype ? 0 : u instanceof Date ? 1 : u instanceof RegExp ? 2 : u instanceof Map ? 3 : u instanceof Set ? 4 : u instanceof ArrayBuffer ? 8 : typeof SharedArrayBuffer !== "undefined" && u instanceof SharedArrayBuffer ? 9 : 0;
const toBytes = (u, kind) => {
	try {
		return kind === 7 ? new Uint8Array(u.buffer, u.byteOffset, u.byteLength) : new Uint8Array(u);
	} catch {
		return;
	}
};
let backEdges = 0;
const addBackEdge = () => {
	backEdges++;
};
const hashCache = /*#__PURE__*/ new WeakMap();
const mix = (h) => {
	h ^= h >>> 16;
	h = Math.imul(h, 0x85ebca6b);
	h ^= h >>> 13;
	h = Math.imul(h, 0xc2b2ae35);
	return h ^ h >>> 16;
};
const combine$1 = (self, b) => mix(Math.imul(self, 0x9e3779b1) + Math.imul(b, 0x85ebca6b));
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/predicate.js
const hasProperty$1 = (self, property) => (typeof self === "object" && self !== null || typeof self === "function") && property in self;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Hash.js
const symbol$1 = "~effect/Hash";
const hash = (self) => {
	switch (typeof self) {
		case "number": return number$1(self);
		case "bigint": return string$1(self.toString(10));
		case "string": return string$1(self);
		case "function":
		case "object": {
			if (self === null) break;
			const kind = objectKind(self);
			if (kind === 1) {
				if (Number.isNaN(self.getTime())) return string$1("Invalid Date");
				return string$1(self.toISOString());
			} else if (kind === 2) return string$1(self.toString());
			else {
				if (byReferenceInstances.has(self)) return random$1(self);
				const cached = hashCache.get(self);
				if (cached !== void 0) return cached;
				if (visitedObjects.has(self)) {
					addBackEdge();
					return string$1("[Circular]");
				}
				visitedObjects.add(self);
				const seen = backEdges;
				let h;
				try {
					if (isHash(self)) h = self[symbol$1]();
					else if (typeof self === "function") h = random$1(self);
					else if (kind >= 7) {
						const bytes = toBytes(self, kind);
						h = bytes === void 0 ? random$1(self) : hashIndexed(bytes);
					} else if (kind >= 5) h = hashIndexed(self);
					else if (kind === 3) h = hashUnordered(mapSeed, self, hashMapEntry);
					else if (kind === 4) h = hashUnordered(setSeed, self, hashSetElement);
					else {
						const key = opaqueKey(self);
						h = typeof key === "string" ? string$1(key) : key ? random$1(self) : structure(self);
					}
				} finally {
					visitedObjects.delete(self);
				}
				if (seen === backEdges) hashCache.set(self, h);
				return h;
			}
		}
	}
	return optimize(mix(string$1(String(self))));
};
const random$1 = (self) => {
	let h = randomHashCache.get(self);
	if (h === void 0) randomHashCache.set(self, h = optimize(Math.random() * 4294967296 | 0));
	return h;
};
const combine = /*#__PURE__*/ dual(2, combine$1);
const optimize = (n) => n & 0xbfffffff | n >>> 1 & 0x40000000;
const isHash = (u) => hasProperty$1(u, "~effect/Hash") && typeof u["~effect/Hash"] === "function";
const float64 = /*#__PURE__*/ new DataView(/*#__PURE__*/ new ArrayBuffer(8));
const number$1 = (n) => {
	const h = n | 0;
	if (h === n) return optimize(h);
	float64.setFloat64(0, n !== n ? NaN : n);
	return optimize(combine$1(float64.getInt32(0), float64.getInt32(4)));
};
const string$1 = (str) => {
	let h = 5381, i = str.length;
	while (i) h = h * 33 ^ str.charCodeAt(--i);
	return optimize(h);
};
const structureKeys = (o, keys) => hashUnordered(12289, keys, (key) => combine$1(hash(key), hash(o[key])));
const structure = (o) => structureKeys(o, getAllObjectKeys(o));
const hashUnordered = (seed, iter, f) => {
	let h = seed;
	for (const element of iter) h ^= f(element);
	return optimize(h);
};
const array = (arr) => {
	let h = 6151;
	for (const element of arr) h = combine$1(h, hash(element));
	return optimize(h);
};
const hashIndexed = (arr) => {
	let h = 6151;
	for (let i = 0; i < arr.length; i++) h = combine$1(h, hash(arr[i]));
	return optimize(h);
};
const mapSeed = /*#__PURE__*/ string$1("Map");
const setSeed = /*#__PURE__*/ string$1("Set");
const hashMapEntry = ([k, v]) => combine$1(hash(k), hash(v));
const hashSetElement = (element) => combine$1(setSeed, hash(element));
const randomHashCache = /*#__PURE__*/ new WeakMap();
const visitedObjects = /*#__PURE__*/ new WeakSet();
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Equal.js
const symbol = "~effect/Equal";
function equals$1() {
	if (arguments.length === 1) return (self) => compareBoth(self, arguments[0]);
	return compareBoth(arguments[0], arguments[1]);
}
function compareBoth(self, that) {
	if (self == null || that == null) return self === that;
	const selfType = typeof self;
	if (selfType !== "object" && selfType !== "function") return self === that || self !== self && that !== that;
	if (self === that) {
		if (pathLeft.length > 0 && !hashCache.has(self)) hash(self);
		return true;
	}
	if (selfType !== typeof that || byReferenceInstances.has(self) || byReferenceInstances.has(that)) return false;
	return compareObjects(self, that);
}
function compareObjects(self, that) {
	const depth = pathLeft.length;
	const prev = seen.get(self);
	if (prev === that) return true;
	let known;
	if (!depth || prev !== void 0) {
		known = results.get(self);
		const cached = known?.get(that);
		if (cached !== void 0) return cached;
	}
	let revisited = false;
	for (let i = depth; i-- > 0;) {
		const sameLeft = pathLeft[i] === self;
		if (sameLeft || pathRight[i] === that) {
			addBackEdge();
			if (sameLeft && pathRight[i] === that) return true;
			revisited = true;
		}
	}
	if (revisited && hash(self) !== hash(that)) return false;
	const seenBack = backEdges;
	pathLeft.push(self);
	pathRight.push(that);
	let result;
	try {
		result = compareStructure(self, that);
	} finally {
		pathLeft.pop();
		pathRight.pop();
		if (!depth) seen.clear();
	}
	if (seenBack !== backEdges) return result && hash(self) === hash(that);
	if (depth && prev === void 0) {
		if (result) seen.set(self, that);
	} else {
		if (!known) results.set(self, known = /* @__PURE__ */ new WeakMap());
		known.set(that, result);
	}
	return result;
}
const pathLeft = [];
const pathRight = [];
const seen = /*#__PURE__*/ new Map();
const results = /*#__PURE__*/ new WeakMap();
function compareStructure(self, that) {
	const selfHash = hashCache.get(self);
	if (selfHash !== void 0 && selfHash !== (hashCache.get(that) ?? selfHash)) return false;
	const kind = objectKind(self);
	if (kind === 1 || kind === 2) {
		if (objectKind(that) !== kind) return false;
		if (kind === 2) return self.toString() === that.toString();
		if (hash(self) !== hash(that)) return false;
		const a = self.getTime();
		const b = that.getTime();
		return a === b || a !== a && b !== b;
	}
	const bothEquals = isEqual(self);
	if (bothEquals !== isEqual(that) || typeof self === "function" && !bothEquals) return false;
	if ((bothEquals || isHash(self) || isHash(that)) && hash(self) !== hash(that)) return false;
	if (bothEquals) return self[symbol](that);
	if (kind !== objectKind(that)) return false;
	if (kind >= 7) {
		const selfBytes = toBytes(self, kind);
		const thatBytes = toBytes(that, kind);
		return selfBytes !== void 0 && thatBytes !== void 0 && compareTypedArrays(selfBytes, thatBytes);
	} else if (kind === 5) return compareArrays(self, that);
	else if (kind === 6) return self.byteLength === that.byteLength && compareTypedArrays(self, that);
	else if (kind === 3) return self.size === that.size && compareHashed(self, that, entryHash, equalEntries);
	else if (kind === 4) return self.size === that.size && compareHashed(self, that, hash, compareBoth);
	const key = opaqueKey(self);
	return key === opaqueKey(that) && (key !== void 0 || compareRecords(self, that));
}
function compareArrays(self, that) {
	if (self.length !== that.length) return false;
	for (let i = 0; i < self.length; i++) if (i in self !== i in that || !compareBoth(self[i], that[i])) return false;
	return true;
}
function compareTypedArrays(self, that) {
	if (self.length !== that.length) return false;
	for (let i = 0; i < self.length; i++) if (self[i] !== that[i]) return false;
	return true;
}
function compareRecords(self, that) {
	const selfKeys = getAllObjectKeys(self);
	const thatKeys = getAllObjectKeys(that);
	const thatIsSet = thatKeys instanceof Set;
	if ((selfKeys instanceof Set ? selfKeys.size : selfKeys.length) !== (thatIsSet ? thatKeys.size : thatKeys.length)) return false;
	for (const key of selfKeys) if (!(thatIsSet ? thatKeys.has(key) : Object.hasOwn(that, key)) || !compareBoth(self[key], that[key])) return false;
	return true;
}
function compareHashed(self, that, hashOf, equivalent) {
	const groups = /* @__PURE__ */ new Map();
	let remaining = 0;
	for (const item of that) {
		const h = hashOf(item);
		const group = groups.get(h);
		if (group) group.push(item);
		else groups.set(h, [item]);
		remaining++;
	}
	outer: for (const item of self) {
		const group = groups.get(hashOf(item));
		if (group) {
			for (let i = 0; i < group.length; i++) if (equivalent(item, group[i])) {
				group[i] = group[group.length - 1];
				group.pop();
				remaining--;
				continue outer;
			}
		}
		return false;
	}
	return remaining === 0;
}
const entryHash = (entry) => hash(entry[0]);
const equalEntries = (self, that) => compareBoth(self[0], that[0]) && compareBoth(self[1], that[1]);
const isEqual = (u) => hasProperty$1(u, "~effect/Equal") && typeof u["~effect/Equal"] === "function";
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Pipeable.js
const pipeArguments = (self, args) => {
	let ret = self;
	for (let i = 0; i < args.length; i++) ret = args[i](ret);
	return ret;
};
const Prototype$1 = { pipe() {
	return pipeArguments(this, arguments);
} };
const Class$2 = class {
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/record.js
function ownEnumerableKeys(self) {
	const keys = Object.keys(self);
	for (const key of Object.getOwnPropertySymbols(self)) if (Object.prototype.propertyIsEnumerable.call(self, key)) keys.push(key);
	return keys;
}
function assignProperty(self, key, value) {
	if (key === "__proto__") Object.defineProperty(self, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else self[key] = value;
}
function assignProperties(self, source) {
	if (!Object.hasOwn(source, "__proto__")) {
		Object.assign(self, source);
		return;
	}
	for (const key of ownEnumerableKeys(source)) assignProperty(self, key, source[key]);
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Predicate.js
function isString$1(input) {
	return typeof input === "string";
}
function isNumber(input) {
	return typeof input === "number";
}
function isBoolean(input) {
	return typeof input === "boolean";
}
function isFunction(input) {
	return typeof input === "function";
}
function isNotNullish(input) {
	return input != null;
}
function isUnknown(_) {
	return true;
}
function isObject(input) {
	return typeof input === "object" && input !== null && !Array.isArray(input);
}
function isObjectKeyword(input) {
	return typeof input === "object" && input !== null || isFunction(input);
}
const hasProperty = /*#__PURE__*/ dual(2, hasProperty$1);
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Redactable.js
const symbolRedactable = /*#__PURE__*/ Symbol.for("~effect/Redactable");
const isRedactable = (u) => hasProperty(u, symbolRedactable);
function redact$2(u) {
	if (isRedactable(u)) return getRedacted(u);
	return u;
}
function getRedacted(redactable) {
	return redactable[symbolRedactable](globalThis["~effect/Fiber/currentFiber"]?.context ?? emptyContext$1);
}
const currentFiberTypeId = "~effect/Fiber/currentFiber";
const emptyMap = /*#__PURE__*/ new Map();
const emptyContext$1 = {
	"~effect/Context": {},
	base: emptyMap,
	depth: 0,
	mapUnsafe: emptyMap,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Formatter.js
function format$1(input, options) {
	if (activeDiagnostic) return activeDiagnostic(input, options?.ignoreToString === true);
	const space = options?.space ?? 0;
	const ancestors = /* @__PURE__ */ new WeakSet();
	const gap = !space ? "" : typeof space === "number" ? " ".repeat(space) : space;
	const ind = (d) => gap.repeat(d);
	const wrap = (v, body) => {
		const ctor = v?.constructor;
		return ctor && ctor !== Object.prototype.constructor && ctor.name ? `${ctor.name}(${body})` : body;
	};
	const ownKeys = (o) => {
		try {
			return Reflect.ownKeys(o);
		} catch {
			return ["[ownKeys threw]"];
		}
	};
	function recur(v, d = 0) {
		try {
			return recurUnsafe(v, d);
		} catch {
			if (typeof v === "object" && v !== null || typeof v === "function") ancestors.delete(v);
			return "[inspection threw]";
		}
	}
	function recurUnsafe(v, d = 0) {
		if (typeof v === "string") return JSON.stringify(v);
		if (typeof v === "number" || v == null || typeof v === "boolean" || typeof v === "symbol") return Object.is(v, -0) ? "-0" : String(v);
		if (typeof v === "bigint") return String(v) + "n";
		if (typeof v === "object" || typeof v === "function") {
			if (ancestors.has(v)) return CIRCULAR;
			ancestors.add(v);
			let output;
			if (symbolRedactable in v) output = recur(getRedacted(v), d);
			else if (Array.isArray(v)) output = !gap || v.length <= 1 ? `[${v.map((x) => recur(x, d)).join(",")}]` : `[\n${ind(d + 1)}${v.map((x) => recur(x, d + 1)).join(",\n" + ind(d + 1))}\n${ind(d)}]`;
			else if (v instanceof Date) output = formatDate(v);
			else if (!options?.ignoreToString && hasProperty$1(v, "toString") && typeof v["toString"] === "function" && v["toString"] !== Object.prototype.toString && v["toString"] !== Array.prototype.toString) {
				const s = safeToString(v);
				output = v instanceof Error && v.cause !== void 0 ? `${s} (cause: ${recur(v.cause, d)})` : s;
			} else if (Symbol.iterator in v) output = `${v.constructor.name}(${recur(Array.from(v), d)})`;
			else {
				const keys = ownKeys(v);
				if (!gap || keys.length <= 1) {
					const body = `{${keys.map((k) => `${formatPropertyKey(k)}:${recur(safeGet(v, k), d)}`).join(",")}}`;
					output = wrap(v, body);
				} else {
					const body = `{\n${keys.map((k) => `${ind(d + 1)}${formatPropertyKey(k)}: ${recur(safeGet(v, k), d + 1)}`).join(",\n")}\n${ind(d)}}`;
					output = wrap(v, body);
				}
			}
			ancestors.delete(v);
			return output;
		}
		return String(v);
	}
	return recur(input, 0);
}
let activeDiagnostic;
const CIRCULAR = "[Circular]";
function formatPropertyKey(name) {
	return typeof name === "string" ? JSON.stringify(name) : String(name);
}
function formatDate(date) {
	try {
		return date.toISOString();
	} catch {
		return "Invalid Date";
	}
}
function safeToString(input) {
	try {
		const s = input.toString();
		return typeof s === "string" ? s : String(s);
	} catch {
		return "[toString threw]";
	}
}
function safeGet(input, key) {
	try {
		return input[key];
	} catch {
		return "[property access threw]";
	}
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Inspectable.js
const NodeInspectSymbol = /*#__PURE__*/ Symbol.for("nodejs.util.inspect.custom");
const toJson = (input) => {
	try {
		input = redact$2(input);
		if (hasProperty(input, "toJSON") && isFunction(input["toJSON"]) && input["toJSON"].length === 0) return input.toJSON();
		else if (Array.isArray(input)) return input.map(toJson);
		return input;
	} catch {
		return "[toJSON threw]";
	}
};
const BaseProto = {
	toJSON() {
		return toJson(this);
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	toString() {
		return format$1(this.toJSON());
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/stackTraceLimit.js
const isStackTraceLimitWritable = () => {
	const desc = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit");
	if (desc === void 0) return Object.isExtensible(Error);
	return Object.hasOwn(desc, "writable") ? desc.writable === true : desc.set !== void 0;
};
let canWriteStackTraceLimit = /*#__PURE__*/ isStackTraceLimitWritable();
const getStackTraceLimit = () => Error.stackTraceLimit;
const setStackTraceLimit = (value) => {
	if (canWriteStackTraceLimit) try {
		Error.stackTraceLimit = value;
	} catch {
		canWriteStackTraceLimit = false;
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Utils.js
var SingleShotGen = class {
	constructor(self) {
		this.value = self;
		this.done = false;
	}
	next(a) {
		if (this.done) {
			this.value = a;
			return this;
		}
		this.done = true;
		return {
			value: this.value,
			done: false
		};
	}
};
const pickInternalCall = () => {
	const InternalTypeId = "~effect/Utils/internal";
	const standard = { [InternalTypeId]: (body) => {
		return body();
	} };
	const forced = { [InternalTypeId]: (body) => {
		try {
			return body();
		} finally {}
	} };
	const limit = getStackTraceLimit();
	if (limit === 0) return forced[InternalTypeId];
	let error;
	setStackTraceLimit(2);
	try {
		error = standard[InternalTypeId](() => /* @__PURE__ */ new Error());
	} finally {
		setStackTraceLimit(limit);
	}
	return error.stack?.includes(InternalTypeId) === true ? standard[InternalTypeId] : forced[InternalTypeId];
};
const internalCall = /*#__PURE__*/ pickInternalCall();
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/core.js
const EffectTypeId = `~effect/Effect`;
const ExitTypeId = `~effect/Exit`;
const effectVariance = {
	_A: identity,
	_E: identity,
	_R: identity
};
const identifier = `${EffectTypeId}/identifier`;
const args = `${EffectTypeId}/args`;
const evaluate = `${EffectTypeId}/evaluate`;
const contA = `${EffectTypeId}/successCont`;
const contE = `${EffectTypeId}/failureCont`;
const contAll = `${EffectTypeId}/ensureCont`;
const Yield = /*#__PURE__*/ Symbol.for("effect/Effect/Yield");
const PipeInspectableProto = {
	pipe() {
		return pipeArguments(this, arguments);
	},
	toJSON() {
		return { ...this };
	},
	toString() {
		return format$1(this.toJSON(), {
			ignoreToString: true,
			space: 2
		});
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
};
const EffectProto = {
	[EffectTypeId]: effectVariance,
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
const isEffect = (u) => hasProperty$1(u, EffectTypeId);
const isExit = (u) => hasProperty$1(u, ExitTypeId);
const CauseTypeId = "~effect/Cause";
const CauseReasonTypeId = "~effect/Cause/Reason";
const isCause = (self) => hasProperty$1(self, CauseTypeId);
var CauseImpl = class {
	constructor(failures) {
		this[CauseTypeId] = CauseTypeId;
		this.reasons = failures;
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	toJSON() {
		return {
			_id: "Cause",
			reasons: this.reasons.map((f) => f.toJSON())
		};
	}
	toString() {
		return `Cause(${format$1(this.reasons)})`;
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	[symbol](that) {
		return isCause(that) && this.reasons.length === that.reasons.length && this.reasons.every((e, i) => equals$1(e, that.reasons[i]));
	}
	[symbol$1]() {
		return array(this.reasons);
	}
};
const annotationsMap = /*#__PURE__*/ new WeakMap();
const annotateReasonMap = (reason, annotations, options) => {
	if (annotations.size === 0) return reason;
	const overwrite = options?.overwrite === true;
	const newAnnotations = new Map(reason.annotations);
	for (const [key, value] of annotations) if (overwrite || !newAnnotations.has(key)) newAnnotations.set(key, value);
	if (!overwrite && newAnnotations.size === reason.annotations.size) return reason;
	const self = Object.assign(Object.create(Object.getPrototypeOf(reason)), reason);
	self.annotations = newAnnotations;
	return self;
};
var ReasonBase = class {
	constructor(_tag, annotations, originalError) {
		if (annotations !== constEmptyAnnotations && typeof originalError === "object" && originalError !== null && annotations.size > 0) {
			const prevAnnotations = annotationsMap.get(originalError);
			if (prevAnnotations) annotations = new Map([...prevAnnotations, ...annotations]);
			annotationsMap.set(originalError, annotations);
		}
		this[CauseReasonTypeId] = CauseReasonTypeId;
		this.annotations = annotations;
		this._tag = _tag;
	}
	annotate(annotations, options) {
		return annotateReasonMap(this, annotations.mapUnsafe, options);
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	[NodeInspectSymbol]() {
		return this.toString();
	}
};
const constEmptyAnnotations = /*#__PURE__*/ new Map();
var Fail = class extends ReasonBase {
	constructor(error, annotations = constEmptyAnnotations) {
		super("Fail", annotations, error);
		this.error = error;
	}
	toString() {
		return `Fail(${format$1(this.error)})`;
	}
	toJSON() {
		return {
			_tag: "Fail",
			error: this.error
		};
	}
	[symbol](that) {
		return isFailReason$1(that) && equals$1(this.error, that.error) && equals$1(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const error = hash(this.error);
		return combine$1(combine$1(hash(this.annotations), error), string$1(this._tag));
	}
};
const causeFromReasons = (reasons) => new CauseImpl(reasons);
const dedupeReasons = (self, that) => {
	const buckets = /* @__PURE__ */ new Map();
	const out = [];
	for (const reason of self.concat(that)) {
		const hash$2 = hash(reason);
		const bucket = buckets.get(hash$2);
		if (bucket === void 0) buckets.set(hash$2, [reason]);
		else if (bucket.some((previous) => equals$1(previous, reason))) continue;
		else bucket.push(reason);
		out.push(reason);
	}
	return out;
};
const causeCombine = /*#__PURE__*/ dual(2, (self, that) => {
	if (self.reasons.length === 0) return that;
	else if (that.reasons.length === 0) return self;
	const reasons = dedupeReasons(self.reasons, that.reasons);
	return reasons.length === self.reasons.length && reasons.every((reason, i) => reason === self.reasons[i]) ? self : new CauseImpl(reasons);
});
const causeAddInterrupts = (self, interrupts) => {
	const reasons = self.reasons.slice();
	for (const reason of interrupts.reasons) if (isInterruptReason(reason) && !reasons.some((r) => isInterruptReason(r) && r.fiberId === reason.fiberId && r.annotations === reason.annotations)) reasons.push(reason);
	return reasons.length === self.reasons.length ? self : new CauseImpl(reasons);
};
const causeFail = (error) => new CauseImpl([new Fail(error)]);
var Die = class extends ReasonBase {
	constructor(defect, annotations = constEmptyAnnotations) {
		super("Die", annotations, defect);
		this.defect = defect;
	}
	toString() {
		return `Die(${format$1(this.defect)})`;
	}
	toJSON() {
		return {
			_tag: "Die",
			defect: this.defect
		};
	}
	[symbol](that) {
		return isDieReason(that) && equals$1(this.defect, that.defect) && equals$1(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const defect = hash(this.defect);
		return combine$1(combine$1(hash(this.annotations), defect), string$1(this._tag));
	}
};
const causeDie = (defect) => new CauseImpl([new Die(defect)]);
const causeAnnotateMap = (self, annotations, options) => {
	if (annotations.size === 0) return self;
	return new CauseImpl(self.reasons.map((f) => annotateReasonMap(f, annotations, options)));
};
const isFailReason$1 = (self) => self._tag === "Fail";
const isDieReason = (self) => self._tag === "Die";
const isInterruptReason = (self) => self._tag === "Interrupt";
function defaultEvaluate(_fiber) {
	return exitDie(`Effect.evaluate: Not implemented`);
}
const makePrimitiveProto = (options) => ({
	...EffectProto,
	toJSON() {
		return {
			_id: "Effect",
			op: this[identifier],
			..."~effect/Effect/args" in this ? { args: this[args] } : void 0
		};
	},
	[identifier]: options.op,
	[evaluate]: options["~effect/Effect/evaluate"] ?? defaultEvaluate,
	[contA]: options[contA],
	[contE]: options[contE],
	[contAll]: options[contAll]
});
const makePrimitive = (options) => {
	const Proto = makePrimitiveProto(options);
	const PrimitiveImpl = function(value) {
		this[args] = value;
	};
	PrimitiveImpl.prototype = Proto;
	return function(value) {
		return new PrimitiveImpl(value);
	};
};
const makeExit = (options) => {
	const opHash = string$1(options.op);
	const Proto = {
		[ExitTypeId]: ExitTypeId,
		_tag: options.op,
		get [options.prop]() {
			return this[args];
		},
		...EffectProto,
		[identifier]: options.op,
		[evaluate]: options[evaluate],
		toString() {
			return `${options.op}(${format$1(this[args])})`;
		},
		toJSON() {
			return {
				_id: "Exit",
				_tag: options.op,
				[options.prop]: this[args]
			};
		},
		[symbol](that) {
			return isExit(that) && that._tag === this._tag && equals$1(this["~effect/Effect/args"], that["~effect/Effect/args"]);
		},
		[symbol$1]() {
			return combine$1(opHash, hash(this[args]));
		}
	};
	const ExitPrimitive = function(value) {
		this[args] = value;
	};
	ExitPrimitive.prototype = Proto;
	return function(value) {
		return new ExitPrimitive(value);
	};
};
const exitSucceed = /*#__PURE__*/ makeExit({
	op: "Success",
	prop: "value",
	[evaluate](fiber) {
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](this[args], fiber, this) : fiber.yieldWith(this);
	}
});
const StackTraceKey = "effect/Cause/StackTrace";
const InterruptorStackTrace = { key: "effect/Cause/InterruptorStackTrace" };
const needsStackFrame = (cause) => {
	for (let i = 0; i < cause.reasons.length; i++) if (!cause.reasons[i].annotations.has("effect/Cause/StackTrace")) return true;
	return false;
};
const exitFailCause = /*#__PURE__*/ makeExit({
	op: "Failure",
	prop: "cause",
	[evaluate](fiber) {
		let cause = this[args];
		let annotated = false;
		if (fiber.cache.stackFrame && needsStackFrame(cause)) {
			cause = causeAnnotateMap(cause, /* @__PURE__ */ new Map([[StackTraceKey, fiber.cache.stackFrame]]));
			annotated = true;
		}
		let cont = fiber.getCont(contE);
		const interruptedCause = fiber._interruptedCause;
		if (interruptedCause && fiber.interruptible) {
			let skippedHandler = false;
			while (cont && fiber.interruptible) {
				skippedHandler ||= identifier in cont;
				cont = fiber.getCont(contE);
			}
			if (skippedHandler) cause = causeFromReasons(cause.reasons.filter((reason) => reason._tag !== "Fail"));
			cause = causeAddInterrupts(cause, interruptedCause);
			annotated = true;
		}
		return cont ? cont[contE](cause, fiber, annotated ? void 0 : this) : fiber.yieldWith(annotated ? exitFailCause(cause) : this);
	}
});
const exitFail = (e) => exitFailCause(causeFail(e));
const exitDie = (defect) => exitFailCause(causeDie(defect));
const withFiber = /*#__PURE__*/ makePrimitive({
	op: "WithFiber",
	[evaluate](fiber) {
		return this[args](fiber);
	}
});
const YieldableError = /*#__PURE__*/ function() {
	class YieldableError extends globalThis.Error {}
	const proto = /*#__PURE__*/ makePrimitiveProto({
		op: "YieldableError",
		[evaluate]() {
			return exitFail(this);
		}
	});
	delete proto.toString;
	Object.assign(YieldableError.prototype, proto);
	return YieldableError;
}();
const Error$2 = /*#__PURE__*/ function() {
	const plainArgsSymbol = /*#__PURE__*/ Symbol.for("effect/Data/Error/plainArgs");
	return class Base extends YieldableError {
		constructor(args) {
			super(args?.message, args?.cause ? { cause: args.cause } : void 0);
			if (args) {
				assignProperties(this, args);
				Object.defineProperty(this, plainArgsSymbol, {
					value: args,
					enumerable: false
				});
			}
		}
		toJSON() {
			return {
				...this[plainArgsSymbol],
				...this
			};
		}
	};
}();
const TaggedError$1 = (tag) => {
	class Base extends Error$2 {
		_tag = tag;
	}
	Base.prototype.name = tag;
	return Base;
};
const DoneTypeId = "~effect/Cause/Done";
const isDone = (u) => hasProperty$1(u, DoneTypeId);
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Effectable.js
const Prototype = (options) => makePrimitiveProto({
	op: options.label,
	[evaluate]: options.evaluate
});
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/fiberCachedKeys.js
const SchedulerKey = "effect/Scheduler";
const MaxOpsBeforeYieldKey = "effect/Scheduler/MaxOpsBeforeYield";
const PreventSchedulerYieldKey = "effect/Scheduler/PreventSchedulerYield";
const TracerKey = "effect/Tracer";
const ParentSpanKey$1 = "effect/Tracer/ParentSpan";
const TracerEnabledKey = "effect/References/TracerEnabled";
const CurrentStackFrameKey = "effect/References/CurrentStackFrame";
const CurrentLogLevelKey = "effect/References/CurrentLogLevel";
const MinimumLogLevelKey = "effect/References/MinimumLogLevel";
const FiberRuntimeMetricsKey = "effect/Metric/FiberRuntimeMetrics";
const SupervisorKey = "effect/Supervisor";
const fiberCachedKeys = /*#__PURE__*/ new Set([
	SchedulerKey,
	TracerKey,
	TracerEnabledKey,
	ParentSpanKey$1,
	CurrentLogLevelKey,
	MinimumLogLevelKey,
	CurrentStackFrameKey,
	FiberRuntimeMetricsKey,
	SupervisorKey,
	MaxOpsBeforeYieldKey,
	PreventSchedulerYieldKey
]);
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/option.js
const TypeId$16 = "~effect/Option";
const CommonProto$1 = {
	[TypeId$16]: { _A: (_) => _ },
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
const SomeProto = /*#__PURE__*/ Object.defineProperty(/*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto$1), {
	_tag: "Some",
	_op: "Some",
	[symbol](that) {
		return isOption$1(that) && isSome$1(that) && equals$1(this.value, that.value);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.value));
	},
	toString() {
		return `some(${format$1(this.value)})`;
	},
	toJSON() {
		return {
			_id: "Option",
			_tag: this._tag,
			value: toJson(this.value)
		};
	}
}), "valueOrUndefined", { get() {
	return this.value;
} });
const NoneHash = /*#__PURE__*/ hash("None");
const NoneProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto$1), {
	_tag: "None",
	_op: "None",
	valueOrUndefined: void 0,
	[symbol](that) {
		return isOption$1(that) && isNone$1(that);
	},
	[symbol$1]() {
		return NoneHash;
	},
	toString() {
		return `none()`;
	},
	toJSON() {
		return {
			_id: "Option",
			_tag: this._tag
		};
	}
});
const isOption$1 = (input) => hasProperty(input, TypeId$16);
const isNone$1 = (fa) => fa._tag === "None";
const isSome$1 = (fa) => fa._tag === "Some";
const none$2 = /*#__PURE__*/ Object.create(NoneProto);
const SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
const some$1 = (value) => new SomeImpl(value);
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/result.js
const TypeId$15 = "~effect/Result";
const CommonProto = {
	[TypeId$15]: {
		/* v8 ignore next 2 */
		_A: (_) => _,
		_E: (_) => _
	},
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
const SuccessProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto), {
	_tag: "Success",
	_op: "Success",
	[symbol](that) {
		return isResult(that) && isSuccess$2(that) && equals$1(this.success, that.success);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.success));
	},
	toString() {
		return `success(${format$1(this.success)})`;
	},
	toJSON() {
		return {
			_id: "Result",
			_tag: this._tag,
			success: toJson(this.success)
		};
	}
});
const FailureProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto), {
	_tag: "Failure",
	_op: "Failure",
	[symbol](that) {
		return isResult(that) && isFailure$1(that) && equals$1(this.failure, that.failure);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.failure));
	},
	toString() {
		return `failure(${format$1(this.failure)})`;
	},
	toJSON() {
		return {
			_id: "Result",
			_tag: this._tag,
			failure: toJson(this.failure)
		};
	}
});
const isResult = (input) => hasProperty(input, TypeId$15);
const isFailure$1 = (result) => result._tag === "Failure";
const isSuccess$2 = (result) => result._tag === "Success";
const FailureImpl = function(failure) {
	this.failure = failure;
};
FailureImpl.prototype = FailureProto;
const SuccessImpl = function(success) {
	this.success = success;
};
SuccessImpl.prototype = SuccessProto;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Order.js
function make$10(compare) {
	return (self, that) => self === that ? 0 : compare(self, that);
}
const String$5 = /*#__PURE__*/ make$10((self, that) => self < that ? -1 : 1);
const Number$4 = /*#__PURE__*/ make$10((self, that) => {
	if (globalThis.Number.isNaN(self) && globalThis.Number.isNaN(that)) return 0;
	if (globalThis.Number.isNaN(self)) return -1;
	if (globalThis.Number.isNaN(that)) return 1;
	return self < that ? -1 : 1;
});
const mapInput = /*#__PURE__*/ dual(2, (self, f) => make$10((b1, b2) => self(f(b1), f(b2))));
const isGreaterThan = (O) => dual(2, (self, that) => O(self, that) === 1);
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Option.js
const none$1 = () => none$2;
const some = some$1;
const isOption = isOption$1;
const isNone = isNone$1;
const isSome = isSome$1;
const getOrElse = /*#__PURE__*/ dual(2, (self, onNone) => isNone(self) ? onNone() : self.value);
const fromUndefinedOr = (a) => a === void 0 ? none$1() : some(a);
const getOrUndefined = /*#__PURE__*/ getOrElse(constUndefined);
const map$3 = /*#__PURE__*/ dual(2, (self, f) => isNone(self) ? none$1() : some(f(self.value)));
const exists = /*#__PURE__*/ dual(2, (self, refinement) => isNone(self) ? false : refinement(self.value));
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Context.js
const ServiceTypeId = "~effect/Context/Service";
const Service = function() {
	function KeyClass() {}
	const self = KeyClass;
	Object.setPrototypeOf(self, ServiceProto);
	const init = (key, options) => {
		self.key = key;
		if (options?.defaultValue) {
			self[ReferenceTypeId] = ReferenceTypeId;
			self.defaultValue = options.defaultValue;
		}
		if (options?.make) self.make = options.make;
		if (options?.fiberCached) fiberCachedKeys.add(key);
		return self;
	};
	return arguments.length > 0 ? init(arguments[0], arguments[1]) : init;
};
const ServiceProto = /*#__PURE__*/ Object.assign({ [ServiceTypeId]: ServiceTypeId }, /*#__PURE__*/ Prototype({
	label: "Service",
	evaluate(fiber) {
		return exitSucceed(get(fiber.context, this));
	}
}), {
	toJSON() {
		return {
			_id: "Service",
			key: this.key
		};
	},
	of(self) {
		return self;
	},
	context(self) {
		return make$9(this, self);
	},
	use(f) {
		return withFiber((fiber) => f(get(fiber.context, this)));
	},
	useSync(f) {
		return withFiber((fiber) => exitSucceed(f(get(fiber.context, this))));
	}
});
const ReferenceTypeId = "~effect/Context/Reference";
const TypeId$14 = "~effect/Context";
const FlattenAfterBaseHits = 8;
const makeFlat = (cacheRoot, base, maxDepth) => {
	const self = Object.create(Proto$5);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.depth = 0;
	self.maxDepth = maxDepth;
	return self;
};
const makeOverlay = (cacheRoot, base, overlay, depth, maxDepth) => {
	const self = Object.create(OverlayProto);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.overlay = overlay;
	self.depth = depth;
	self._flat = void 0;
	self.baseHits = 0;
	self.maxDepth = maxDepth;
	return self;
};
const applyOverlays = (map, overlay) => {
	if (!overlay) return;
	applyOverlays(map, overlay.parent);
	map.set(overlay.key, overlay.value);
};
const replaceOverlay = (overlay, key, value) => {
	let target = overlay;
	while (target !== void 0 && target.key !== key) target = target.parent;
	if (target === void 0) return void 0;
	const replaced = {
		key,
		value,
		parent: target.parent
	};
	let head;
	let tail;
	for (let node = overlay; node !== target; node = node.parent) {
		const copy = {
			key: node.key,
			value: node.value,
			parent: replaced
		};
		if (tail === void 0) head = copy;
		else tail.parent = copy;
		tail = copy;
	}
	return head ?? replaced;
};
const flatten = (self) => {
	if (self._flat) return self._flat;
	if (!self.overlay) return self._flat = self.base;
	const map = new Map(self.base);
	applyOverlays(map, self.overlay);
	return self._flat = map;
};
const copyMap = (self) => {
	const map = new Map(self._flat ?? self.base);
	if (!self._flat) applyOverlays(map, self.overlay);
	return map;
};
const notFound = /*#__PURE__*/ Symbol();
const lookup = (self, key) => {
	const impl = self;
	if (impl.overlay !== void 0) return overlayLookup(impl, key);
	const value = impl.base.get(key);
	return value === void 0 && !impl.base.has(key) ? notFound : value;
};
const overlayLookup = (self, key) => {
	for (let overlay = self.overlay; overlay; overlay = overlay.parent) if (overlay.key === key) return overlay.value;
	const value = self.base.get(key);
	if (value === void 0 && !self.base.has(key)) return notFound;
	if (++self.baseHits >= self.base.size && self.baseHits >= FlattenAfterBaseHits) {
		self.base = self.mapUnsafe;
		self.overlay = void 0;
		self.depth = 0;
	}
	return value;
};
const makeUnsafe$2 = (mapUnsafe, options) => {
	const maxDepth = options?.maxDepth;
	return makeFlat(void 0, mapUnsafe, Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8);
};
const Proto$5 = {
	get mapUnsafe() {
		return this.base;
	},
	...PipeInspectableProto,
	[TypeId$14]: { _Services: identity },
	toJSON() {
		return {
			_id: "Context",
			services: Array.from(this.mapUnsafe, ([key, value]) => ({
				key,
				value
			}))
		};
	},
	[symbol](that) {
		if (!isContext(that)) return false;
		const self = this.mapUnsafe;
		const other = that.mapUnsafe;
		if (self.size !== other.size) return false;
		for (const [key, value] of self) if (!other.has(key) || !equals$1(value, other.get(key))) return false;
		return true;
	},
	[symbol$1]() {
		return number$1(this.mapUnsafe.size);
	}
};
const OverlayProto = /*#__PURE__*/ Object.create(Proto$5, { mapUnsafe: {
	get() {
		return flatten(this);
	},
	enumerable: true,
	configurable: true
} });
const hasSameCache = (self, that) => self.cacheRoot === that.cacheRoot;
const isContext = (u) => hasProperty$1(u, TypeId$14);
const isReference = (u) => !!u[ReferenceTypeId];
const empty$1 = () => emptyContext;
const emptyContext = /*#__PURE__*/ makeUnsafe$2(/*#__PURE__*/ new Map());
const make$9 = (key, service) => makeUnsafe$2((/* @__PURE__ */ new Map()).set(key.key, service));
const add = /*#__PURE__*/ dual(3, (self, key, service) => addUnsafe(self, key.key, service));
const addUnsafe = (self, key, service) => {
	const impl = self;
	const cacheRoot = fiberCachedKeys.has(key) ? void 0 : impl.cacheRoot;
	const overlay = replaceOverlay(impl.overlay, key, service);
	if (overlay !== void 0) return makeOverlay(cacheRoot, impl.base, overlay, impl.depth, impl.maxDepth);
	if (impl.depth >= impl.maxDepth) {
		const map = copyMap(impl);
		map.set(key, service);
		return makeFlat(cacheRoot, map, impl.maxDepth);
	}
	return makeOverlay(cacheRoot, impl.base, {
		key,
		value: service,
		parent: impl.overlay
	}, impl.depth + 1, impl.maxDepth);
};
const getOrUndefinedUnsafe = (self, key) => {
	const value = lookup(self, key);
	return value === notFound ? void 0 : value;
};
const getUnsafe = /*#__PURE__*/ dual(2, (self, service) => {
	const value = lookup(self, service.key);
	if (value === notFound) {
		if (isReference(service)) return getDefaultValue(service);
		throw serviceNotFoundError(service);
	}
	return value;
});
const get = getUnsafe;
const defaultValueCacheKey = "~effect/Context/defaultValue";
const getDefaultValue = (ref) => {
	if (defaultValueCacheKey in ref) return ref[defaultValueCacheKey];
	return ref[defaultValueCacheKey] = ref.defaultValue();
};
const getReferenceUnsafe = (self, ref) => {
	const value = lookup(self, ref.key);
	return value === notFound ? getDefaultValue(ref) : value;
};
const ServiceNotFoundErrorTypeId = "~effect/Context/ServiceNotFoundError";
const serviceNotFoundError = (service) => {
	const error = Object.assign(/* @__PURE__ */ new Error(`Service not found${service.key ? `: ${service.key}` : ""}`), { key: service.key });
	Object.defineProperty(error, ServiceNotFoundErrorTypeId, { value: ServiceNotFoundErrorTypeId });
	if (error.stack) {
		const lines = error.stack.split("\n");
		lines.splice(1, 3);
		error.stack = lines.join("\n");
	}
	return error;
};
const Reference = Service;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/array.js
const isArrayNonEmpty$1 = (self) => self.length > 0;
globalThis.Array.isArray;
const isArrayNonEmpty = isArrayNonEmpty$1;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Duration.js
const TypeId$13 = "~effect/Duration";
const bigint0$2 = /*#__PURE__*/ BigInt(0);
const bigint1$1 = /*#__PURE__*/ BigInt(1);
const bigint2 = /*#__PURE__*/ BigInt(2);
const bigint10$1 = /*#__PURE__*/ BigInt(10);
const bigint1e3 = /*#__PURE__*/ BigInt(1e3);
const bigint1e6 = /*#__PURE__*/ BigInt(1e6);
const bigint1e9 = /*#__PURE__*/ BigInt(1e9);
const bigintNanosPerMinute = /*#__PURE__*/ BigInt(6e10);
const bigintNanosPerHour = /*#__PURE__*/ BigInt(36e11);
const bigintNanosPerDay = /*#__PURE__*/ BigInt(864e11);
const bigintNanosPerWeek = /*#__PURE__*/ BigInt(6048e11);
const roundTiesAwayFromZero = (input) => BigInt(Math.sign(input) * Math.round(Math.abs(input)));
const roundMillisToNanos = (millis) => Number.isInteger(millis) ? BigInt(millis) * bigint1e6 : roundTiesAwayFromZero(millis * 1e6);
const fromNanosNumber = (nanos) => make$8(Number.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
const nanosToUnit = (nanos, divisor) => {
	const value = Number(nanos);
	if (Number.isFinite(value)) return value / divisor;
	const scale = BigInt(divisor);
	return Number(nanos / scale) + Number(nanos % scale) / divisor;
};
const parseNanos = (input, scale) => {
	const decimalIndex = input.indexOf(".");
	if (decimalIndex === -1) return BigInt(input) * scale;
	const isNegative = input[0] === "-";
	const fractional = input.slice(decimalIndex + 1);
	const fractionalScale = bigint10$1 ** BigInt(fractional.length);
	const scaled = (BigInt(input.slice(isNegative ? 1 : 0, decimalIndex)) * fractionalScale + BigInt(fractional)) * scale;
	return divideTiesAwayFromZero(isNegative ? -scaled : scaled, fractionalScale);
};
const divideTiesAwayFromZero = (numerator, denominator) => {
	const absolute = numerator < bigint0$2 ? -numerator : numerator;
	const rounded = absolute / denominator + (absolute % denominator * bigint2 >= denominator ? bigint1$1 : bigint0$2);
	return numerator < bigint0$2 ? -rounded : rounded;
};
const fromMillisString = (input, scale) => {
	const millis = Number(input) * scale;
	if (!Number.isFinite(millis)) return make$8(millis);
	const nanos = parseNanos(input, BigInt(scale) * bigint1e6);
	return make$8(Number.isInteger(millis) && BigInt(millis) * bigint1e6 === nanos ? millis : nanos);
};
const DURATION_REGEXP = /^(-?\d+(?:\.\d+)?)\s+(nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?)$/;
const fromInputUnsafe = (input) => {
	switch (typeof input) {
		case "number": return millis(input);
		case "bigint": return nanos(input);
		case "string": {
			if (input === "Infinity") return infinity;
			if (input === "-Infinity") return negativeInfinity;
			const match = DURATION_REGEXP.exec(input);
			if (!match) break;
			const [_, valueStr, unit] = match;
			if (unit === "nano" || unit === "nanos") return nanos(parseNanos(valueStr, bigint1$1));
			if (unit === "micro" || unit === "micros") return nanos(parseNanos(valueStr, bigint1e3));
			switch (unit) {
				case "milli":
				case "millis": return fromMillisString(valueStr, 1);
				case "second":
				case "seconds": return fromMillisString(valueStr, 1e3);
				case "minute":
				case "minutes": return fromMillisString(valueStr, 6e4);
				case "hour":
				case "hours": return fromMillisString(valueStr, 36e5);
				case "day":
				case "days": return fromMillisString(valueStr, 864e5);
				case "week":
				case "weeks": return fromMillisString(valueStr, 6048e5);
			}
			break;
		}
		case "object": {
			if (input === null) break;
			if (TypeId$13 in input) return input;
			if (Array.isArray(input)) {
				if (input.length !== 2 || !input.every(isNumber)) return invalid$1(input);
				if (Number.isNaN(input[0]) || Number.isNaN(input[1])) return zero$1;
				if (input[0] === -1e400 || input[1] === -1e400) return negativeInfinity;
				if (input[0] === 1e400 || input[1] === 1e400) return infinity;
				const nanos = input[0] * 1e9 + input[1];
				return Number.isFinite(nanos) && Number.isInteger(input[0]) && Number.isInteger(input[1]) ? make$8(BigInt(input[0]) * bigint1e9 + BigInt(input[1])) : fromNanosNumber(nanos);
			}
			const obj = input;
			let millis = 0;
			if (obj.weeks) millis += obj.weeks * 6048e5;
			if (obj.days) millis += obj.days * 864e5;
			if (obj.hours) millis += obj.hours * 36e5;
			if (obj.minutes) millis += obj.minutes * 6e4;
			if (obj.seconds) millis += obj.seconds * 1e3;
			if (obj.milliseconds) millis += obj.milliseconds;
			if (!obj.microseconds && !obj.nanoseconds) {
				if (!Number.isFinite(millis)) return make$8(millis);
				const exact = sumObjectNanos(obj);
				return exact === void 0 || BigInt(millis) * bigint1e6 === exact ? make$8(millis) : make$8(exact);
			}
			const nanos = millis * 1e6 + (obj.microseconds ?? 0) * 1e3 + (obj.nanoseconds ?? 0);
			const exact = Number.isFinite(nanos) ? sumObjectNanos(obj) : void 0;
			return exact === void 0 ? fromNanosNumber(nanos) : make$8(exact);
		}
	}
	return invalid$1(input);
};
const isIntegerOrUnset = (n) => !n || Number.isInteger(n);
const sumObjectNanos = (obj) => {
	if (!isIntegerOrUnset(obj.weeks) || !isIntegerOrUnset(obj.days) || !isIntegerOrUnset(obj.hours) || !isIntegerOrUnset(obj.minutes) || !isIntegerOrUnset(obj.seconds) || !isIntegerOrUnset(obj.milliseconds) || !isIntegerOrUnset(obj.microseconds) || !isIntegerOrUnset(obj.nanoseconds)) return void 0;
	let nanos = bigint0$2;
	if (obj.weeks) nanos += BigInt(obj.weeks) * bigintNanosPerWeek;
	if (obj.days) nanos += BigInt(obj.days) * bigintNanosPerDay;
	if (obj.hours) nanos += BigInt(obj.hours) * bigintNanosPerHour;
	if (obj.minutes) nanos += BigInt(obj.minutes) * bigintNanosPerMinute;
	if (obj.seconds) nanos += BigInt(obj.seconds) * bigint1e9;
	if (obj.milliseconds) nanos += BigInt(obj.milliseconds) * bigint1e6;
	if (obj.microseconds) nanos += BigInt(obj.microseconds) * bigint1e3;
	if (obj.nanoseconds) nanos += BigInt(obj.nanoseconds);
	return nanos;
};
const invalid$1 = (input) => {
	throw new Error(`Invalid Input: ${input}`);
};
const zeroDurationValue = {
	_tag: "Millis",
	millis: 0
};
const infinityDurationValue = { _tag: "Infinity" };
const negativeInfinityDurationValue = { _tag: "NegativeInfinity" };
const DurationProto = {
	[TypeId$13]: TypeId$13,
	[symbol$1]() {
		switch (this.value._tag) {
			case "Millis": return hash(roundMillisToNanos(this.value.millis));
			case "Nanos": return hash(this.value.nanos);
			default: return structure(this.value);
		}
	},
	[symbol](that) {
		return isDuration(that) && equals(this, that);
	},
	toString() {
		switch (this.value._tag) {
			case "Infinity": return "Infinity";
			case "NegativeInfinity": return "-Infinity";
			case "Nanos": return `${this.value.nanos} nanos`;
			case "Millis": return `${this.value.millis} millis`;
		}
	},
	toJSON() {
		switch (this.value._tag) {
			case "Millis": return {
				_id: "Duration",
				_tag: "Millis",
				millis: this.value.millis
			};
			case "Nanos": return {
				_id: "Duration",
				_tag: "Nanos",
				nanos: String(this.value.nanos)
			};
			case "Infinity": return {
				_id: "Duration",
				_tag: "Infinity"
			};
			case "NegativeInfinity": return {
				_id: "Duration",
				_tag: "NegativeInfinity"
			};
		}
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
const make$8 = (input) => {
	const duration = Object.create(DurationProto);
	if (typeof input === "number") {
		if (isNaN(input) || input === 0 || Object.is(input, -0)) duration.value = zeroDurationValue;
		else if (!Number.isFinite(input)) duration.value = input > 0 ? infinityDurationValue : negativeInfinityDurationValue;
		else if (!Number.isInteger(input)) duration.value = {
			_tag: "Nanos",
			nanos: roundMillisToNanos(input)
		};
		else duration.value = {
			_tag: "Millis",
			millis: input
		};
	} else if (input === bigint0$2) duration.value = zeroDurationValue;
	else duration.value = {
		_tag: "Nanos",
		nanos: input
	};
	return duration;
};
const isDuration = (u) => hasProperty(u, TypeId$13);
const zero$1 = /*#__PURE__*/ make$8(0);
const infinity = /*#__PURE__*/ make$8(1e400);
const negativeInfinity = /*#__PURE__*/ make$8(-1e400);
const nanos = (nanos) => make$8(nanos);
const millis = (millis) => make$8(millis);
const toMillis = (self) => match(fromInputUnsafe(self), {
	onMillis: identity,
	onNanos: (nanos) => nanosToUnit(nanos, 1e6),
	onInfinity: () => 1e400,
	onNegativeInfinity: () => -1e400
});
const toNanosUnsafe = (input) => {
	const self = fromInputUnsafe(input);
	switch (self.value._tag) {
		case "Infinity":
		case "NegativeInfinity": throw new Error("Cannot convert infinite duration to nanos");
		case "Nanos": return self.value.nanos;
		case "Millis": return roundMillisToNanos(self.value.millis);
	}
};
const match = /*#__PURE__*/ dual(2, (self, options) => {
	switch (self.value._tag) {
		case "Millis": return options.onMillis(self.value.millis);
		case "Nanos": return options.onNanos(self.value.nanos);
		case "Infinity": return options.onInfinity();
		case "NegativeInfinity": return (options.onNegativeInfinity ?? options.onInfinity)();
	}
});
const matchPair = /*#__PURE__*/ dual(3, (self, that, options) => {
	if (self.value._tag === "Infinity" || self.value._tag === "NegativeInfinity" || that.value._tag === "Infinity" || that.value._tag === "NegativeInfinity") return options.onInfinity(self, that);
	if (self.value._tag === "Millis") return that.value._tag === "Millis" ? options.onMillis(self.value.millis, that.value.millis) : options.onNanos(toNanosUnsafe(self), that.value.nanos);
	else return options.onNanos(self.value.nanos, toNanosUnsafe(that));
});
const Equivalence$3 = (self, that) => matchPair(self, that, {
	onMillis: (self, that) => self === that,
	onNanos: (self, that) => self === that,
	onInfinity: (self, that) => self.value._tag === that.value._tag
});
const equals = /*#__PURE__*/ dual(2, (self, that) => Equivalence$3(self, that));
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Scheduler.js
let defaultScheduler;
const getDefaultScheduler = () => defaultScheduler ??= new MixedScheduler();
const setMicrotask = (f) => {
	let cancelled = false;
	Promise.resolve().then(() => {
		if (!cancelled) f();
	});
	return () => {
		cancelled = true;
	};
};
const postTask = (scheduler, f) => {
	let cancelled = false;
	scheduler.postTask(() => {
		if (cancelled) return;
		try {
			f();
		} catch (error) {
			setTimeout(() => {
				throw error;
			}, 0);
		}
	});
	return () => {
		cancelled = true;
	};
};
let channel;
const makeChannel = () => {
	const tasks = [];
	const { port1, port2 } = new MessageChannel();
	port1.onmessage = () => tasks.shift()();
	return { postTask(task) {
		port2.postMessage(0);
		tasks.push(task);
	} };
};
const setTimer = typeof globalThis.setImmediate === "function" ? (f) => {
	const timer = globalThis.setImmediate(f);
	return () => globalThis.clearImmediate(timer);
} : (f) => {
	const scheduler = globalThis.scheduler;
	if (typeof scheduler?.postTask === "function") return postTask(scheduler, f);
	if ("onmessage" in globalThis && typeof MessageChannel === "function") return postTask(channel ??= makeChannel(), f);
	const timer = setTimeout(f, 0);
	return () => clearTimeout(timer);
};
const setImmediate = (f) => {
	try {
		return setTimer(f);
	} catch {
		return setMicrotask(f);
	}
};
var MixedScheduler = class {
	executionMode;
	setImmediate;
	constructor(executionMode = "async", setImmediateFn) {
		this.executionMode = executionMode;
		this.setImmediate = setImmediateFn ?? (executionMode === "sync" ? setMicrotask : setImmediate);
	}
	shouldYield(fiber) {
		return fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield;
	}
	makeDispatcher() {
		return new MixedSchedulerDispatcher(this.setImmediate);
	}
};
var MixedSchedulerDispatcher = class {
	buckets = [];
	running = void 0;
	setImmediate;
	constructor(setImmediateFn) {
		this.setImmediate = setImmediateFn;
	}
	scheduleTask(task, priority) {
		const buckets = this.buckets;
		let index = 0;
		while (index < buckets.length && buckets[index][0] < priority) index++;
		if (index === buckets.length) buckets.push([priority, [task]]);
		else if (buckets[index][0] === priority) buckets[index][1].push(task);
		else buckets.splice(index, 0, [priority, [task]]);
		this.running ??= this.setImmediate(this.afterScheduled);
	}
	afterScheduled = () => {
		this.running = void 0;
		this.runTasks();
	};
	runTasks() {
		const buckets = this.buckets;
		this.buckets = [];
		for (let i = 0; i < buckets.length; i++) {
			const toRun = buckets[i][1];
			for (let j = 0; j < toRun.length; j++) toRun[j]();
		}
	}
	flush() {
		while (this.buckets.length > 0) {
			this.running?.();
			this.running = void 0;
			this.runTasks();
		}
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Data.js
const Class$1 = class extends Class$2 {
	constructor(props) {
		super();
		if (props) assignProperties(this, props);
	}
};
const random = (length) => {
	switch (length) {
		case 16: return random16();
		case 32: return random32();
		default: {
			let result = "";
			for (let i = length >>> 3; i > 0; i--) result += random8();
			return result;
		}
	}
};
const hexCharCodes = /*#__PURE__*/ Uint8Array.from("0123456789abcdef", (c) => c.charCodeAt(0));
const randomWord = () => Math.random() * 4294967296 >>> 0;
const random8 = () => {
	const a = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15]);
};
const random16 = () => {
	const a = randomWord();
	const b = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15], hexCharCodes[b >>> 28], hexCharCodes[b >>> 24 & 15], hexCharCodes[b >>> 20 & 15], hexCharCodes[b >>> 16 & 15], hexCharCodes[b >>> 12 & 15], hexCharCodes[b >>> 8 & 15], hexCharCodes[b >>> 4 & 15], hexCharCodes[b & 15]);
};
const random32 = () => {
	const a = randomWord();
	const b = randomWord();
	const c = randomWord();
	const d = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15], hexCharCodes[b >>> 28], hexCharCodes[b >>> 24 & 15], hexCharCodes[b >>> 20 & 15], hexCharCodes[b >>> 16 & 15], hexCharCodes[b >>> 12 & 15], hexCharCodes[b >>> 8 & 15], hexCharCodes[b >>> 4 & 15], hexCharCodes[b & 15], hexCharCodes[c >>> 28], hexCharCodes[c >>> 24 & 15], hexCharCodes[c >>> 20 & 15], hexCharCodes[c >>> 16 & 15], hexCharCodes[c >>> 12 & 15], hexCharCodes[c >>> 8 & 15], hexCharCodes[c >>> 4 & 15], hexCharCodes[c & 15], hexCharCodes[d >>> 28], hexCharCodes[d >>> 24 & 15], hexCharCodes[d >>> 20 & 15], hexCharCodes[d >>> 16 & 15], hexCharCodes[d >>> 12 & 15], hexCharCodes[d >>> 8 & 15], hexCharCodes[d >>> 4 & 15], hexCharCodes[d & 15]);
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Tracer.js
const ParentSpanKey = "effect/Tracer/ParentSpan";
var ParentSpan = class extends (/*#__PURE__*/ Service()(ParentSpanKey)) {};
const make$7 = (options) => options;
const DisablePropagation = /*#__PURE__*/ Reference("effect/Tracer/DisablePropagation", { defaultValue: constFalse });
const CurrentTraceLevel = /*#__PURE__*/ Reference("effect/Tracer/CurrentTraceLevel", { defaultValue: () => "Info" });
const MinimumTraceLevel = /*#__PURE__*/ Reference("effect/Tracer/MinimumTraceLevel", { defaultValue: () => "All" });
const nativeTracer = /*#__PURE__*/ make$7({ span: (options) => new NativeSpan(options) });
var NativeSpan = class {
	_tag = "Span";
	sampled;
	name;
	parent;
	annotations;
	links;
	startTime;
	kind;
	status;
	_traceId = void 0;
	_spanId = void 0;
	_attributes = void 0;
	_events = void 0;
	constructor(options) {
		this.name = options.name;
		this.parent = options.parent;
		this.annotations = options.annotations;
		this.links = options.links;
		this.startTime = options.startTime;
		this.kind = options.kind;
		this.sampled = options.sampled;
		this.status = {
			_tag: "Started",
			startTime: options.startTime
		};
	}
	get traceId() {
		return this._traceId ??= getOrUndefined(this.parent)?.traceId ?? random(32);
	}
	get spanId() {
		return this._spanId ??= random(16);
	}
	get attributes() {
		return this._attributes ??= /* @__PURE__ */ new Map();
	}
	get events() {
		return this._events ??= [];
	}
	end(endTime, exit) {
		if (this.status._tag === "Ended") return;
		this.status = {
			_tag: "Ended",
			endTime,
			exit,
			startTime: this.status.startTime
		};
	}
	attribute(key, value) {
		if (this.status._tag === "Ended") return;
		this.attributes.set(key, value);
	}
	event(name, startTime, attributes) {
		if (this.status._tag === "Ended") return;
		this.events.push([
			name,
			startTime,
			attributes ?? {}
		]);
	}
	addLinks(links) {
		if (this.status._tag === "Ended") return;
		this.links.push(...links);
	}
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/references.js
const CurrentStackFrame = /*#__PURE__*/ Reference(CurrentStackFrameKey, { defaultValue: constUndefined });
const TracerTimingEnabled = /*#__PURE__*/ Reference("effect/References/TracerTimingEnabled", { defaultValue: constTrue });
const TracerSpanAnnotations = /*#__PURE__*/ Reference("effect/References/TracerSpanAnnotations", { defaultValue: () => ({}) });
const TracerSpanLinks = /*#__PURE__*/ Reference("effect/References/TracerSpanLinks", { defaultValue: () => [] });
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/tracer.js
const errorHeader = /^Error(?:: )?(?:\r?\n|$)/;
const stackLine = (stack, line) => {
	return stack.split(/\r?\n/, line + 1)[errorHeader.test(stack) ? line : line - 1];
};
const makeStackCleaner = (line) => (stack) => {
	let cache;
	return () => {
		if (cache !== void 0) return cache;
		const trace = stack();
		if (!trace) return void 0;
		cache = stackLine(trace, line)?.trim();
		return cache;
	};
};
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/effect.js
var Interrupt = class extends ReasonBase {
	constructor(fiberId, annotations = constEmptyAnnotations) {
		super("Interrupt", annotations, "Interrupted");
		this.fiberId = fiberId;
	}
	toString() {
		return `Interrupt(${this.fiberId})`;
	}
	toJSON() {
		return {
			_tag: "Interrupt",
			fiberId: this.fiberId
		};
	}
	[symbol](that) {
		return isInterruptReason(that) && this.fiberId === that.fiberId && this.annotations === that.annotations;
	}
	[symbol$1]() {
		return string$1(`${this._tag}:${this.fiberId}`);
	}
};
const causeInterrupt = (fiberId) => new CauseImpl([new Interrupt(fiberId)]);
const hasFails = (self) => self.reasons.some(isFailReason$1);
const hasDies = (self) => self.reasons.some(isDieReason);
const causeElectDefects = (self) => hasDies(self) && hasFails(self) ? causeFromReasons(self.reasons.map((reason) => reason._tag === "Fail" && !isDone(reason.error) ? new Die(reason.error, reason.annotations) : reason)) : self;
const hasInterrupts = (self) => self.reasons.some(isInterruptReason);
const causeMap = /*#__PURE__*/ dual(2, (self, f) => {
	let hasFail = false;
	const failures = self.reasons.map((failure) => {
		if (isFailReason$1(failure)) {
			hasFail = true;
			return new Fail(f(failure.error), failure.annotations);
		}
		return failure;
	});
	return hasFail ? causeFromReasons(failures) : self;
});
const FiberTypeId = "~effect/Fiber";
const fiberVariance = {
	_A: identity,
	_E: identity
};
let nextFiberId = 0;
const AsyncResource = /*#__PURE__*/ (() => {
	try {
		return globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncResource;
	} catch {
		return;
	}
})();
const captureAsyncContext = () => AsyncResource === void 0 ? void 0 : new AsyncResource("effect/Fiber");
const getCurrentFiber = () => globalThis[currentFiberTypeId];
var FiberImpl = class {
	toString() {
		return `Fiber(${this.id})`;
	}
	constructor(context, interruptible = true, parent) {
		this.setContext(context);
		this.id = ++nextFiberId;
		this.currentOpCount = 0;
		this.interruptible = interruptible;
		this._stack = [];
		this._observers = void 0;
		this._exit = void 0;
		this._children = void 0;
		this._interruptedCause = void 0;
		this._yielded = void 0;
		this._autoYielded = false;
		this._running = false;
		this._deferredInterrupt = false;
		this._parent = void 0;
		this._asyncContext = void 0;
		this.cache.runtimeMetrics?.recordFiberStart(this.context);
		this.supervisor = this.cache.supervisor;
		this.supervisor?.onStart(this, parent);
	}
	get [FiberTypeId]() {
		return fiberVariance;
	}
	[symbol](that) {
		return this === that;
	}
	[symbol$1]() {
		return number$1(this.id);
	}
	get currentDispatcher() {
		return this._dispatcher ??= this.cache.scheduler.makeDispatcher();
	}
	getRef(ref) {
		return getReferenceUnsafe(this.context, ref);
	}
	addObserver(cb) {
		if (this._exit) {
			cb(this._exit);
			return constVoid;
		}
		(this._observers ??= []).push(cb);
		return () => this.removeObserver(cb);
	}
	removeObserver(cb) {
		if (this._exit || this._observers === void 0) return;
		const index = this._observers.indexOf(cb);
		if (index >= 0) this._observers.splice(index, 1);
	}
	interruptUnsafe(fiberId, annotations) {
		if (this._exit) return;
		let cause = causeInterrupt(fiberId);
		if (this.cache.stackFrame) cause = causeAnnotateMap(cause, /* @__PURE__ */ new Map([[StackTraceKey, this.cache.stackFrame]]));
		if (annotations) cause = causeAnnotateMap(cause, annotations.mapUnsafe);
		this._interruptedCause = this._interruptedCause ? causeAddInterrupts(this._interruptedCause, cause) : cause;
		if (this.interruptible) {
			if (this._running) this._deferredInterrupt = true;
			else this.evaluate(failCause$1(this._interruptedCause));
		}
	}
	pollUnsafe() {
		return this._exit;
	}
	evaluate(effect) {
		if (this._exit) return;
		else if (this._asyncContext !== void 0) {
			const asyncContext = this._asyncContext;
			this._asyncContext = void 0;
			let entered = false;
			try {
				return asyncContext.runInAsyncScope(() => {
					entered = true;
					return this.evaluate(effect);
				});
			} catch (error) {
				if (entered) throw error;
			} finally {
				asyncContext.emitDestroy();
			}
			return this.evaluate(effect);
		} else if (this._yielded !== void 0) {
			const yielded = this._yielded;
			this._yielded = void 0;
			yielded();
		}
		const exit = this.runLoop(effect);
		if (exit === Yield) {
			this._asyncContext = captureAsyncContext();
			return;
		}
		const interruptChildren = fiberMiddleware.interruptChildren && fiberMiddleware.interruptChildren(this, exit);
		if (interruptChildren !== void 0) {
			this.interruptible = false;
			return this.evaluate(interruptChildren);
		}
		this._exit = exit;
		this.cache.runtimeMetrics?.recordFiberEnd(this.context, exit);
		if (this._parent) {
			this._parent._children?.delete(this);
			this._parent = void 0;
		}
		this.supervisor?.onEnd(this, exit);
		if (this._observers !== void 0) {
			const observers = this._observers;
			this._observers = void 0;
			for (let i = 0; i < observers.length; i++) observers[i](exit);
		}
		this._children = void 0;
		this.context = empty$1();
		const cache = this.cache;
		if (cache.span !== void 0 || cache.stackFrame !== void 0) this.cache = {
			...cache,
			span: void 0,
			stackFrame: void 0
		};
	}
	runLoop(effect) {
		const prevFiber = globalThis[currentFiberTypeId];
		globalThis[currentFiberTypeId] = this;
		const prevRunning = this._running;
		this._running = true;
		let yielding = false;
		let resuming = this._autoYielded;
		this._autoYielded = false;
		let current = effect;
		this.currentOpCount = resuming ? 1 : 0;
		try {
			while (true) try {
				if (this._deferredInterrupt) {
					this._deferredInterrupt = false;
					current = failCause$1(this._interruptedCause);
				}
				this.currentOpCount++;
				const cache = this.cache;
				if (!resuming && !yielding && !cache.preventYield && cache.scheduler.shouldYield(this)) {
					yielding = true;
					current = this.yieldNow(current, 0, true);
				} else {
					resuming = false;
					current = cache.tracerContext ? cache.tracerContext(current, this) : current[evaluate](this);
				}
				if (current === Yield) {
					const yielded = this._yielded;
					if ("~effect/Exit" in yielded) {
						this._deferredInterrupt = false;
						this._yielded = void 0;
						return yielded;
					} else if (this._deferredInterrupt) {
						this._yielded = void 0;
						yielded();
						continue;
					}
					return Yield;
				}
			} catch (error) {
				if (!hasProperty$1(current, "~effect/Effect/evaluate")) {
					this._stack.length = 0;
					return exitDie(`Fiber.runLoop: Not a valid effect: ${String(current)}`);
				}
				current = exitDie(error);
			}
		} finally {
			this._running = prevRunning;
			globalThis[currentFiberTypeId] = prevFiber;
		}
	}
	getCont(symbol) {
		if (this._deferredInterrupt) {
			this._deferredInterrupt = false;
			return deferredInterruptCont;
		}
		while (true) {
			const op = this._stack.pop();
			if (!op) return void 0;
			const all = op[contAll];
			if (all !== void 0) {
				const cont = all.call(op, this);
				if (cont) {
					cont[symbol] = cont;
					return cont;
				}
			}
			if (op[symbol]) return op;
		}
	}
	succeedWith(value) {
		if ((++this.currentOpCount & maxInlineSteps - 1) === 0) return exitSucceed(value);
		const cont = this.getCont(contA);
		return cont ? cont[contA](value, this) : this.yieldWith(exitSucceed(value));
	}
	yieldWith(value) {
		this._yielded = value;
		return Yield;
	}
	yieldNow(effect, priority = 0, automatic = false, dispatcher = this.currentDispatcher) {
		let resumed = false;
		dispatcher.scheduleTask(() => {
			if (resumed) return;
			this._autoYielded = automatic;
			this.evaluate(effect);
		}, priority);
		return this.yieldWith(() => {
			resumed = true;
		});
	}
	children() {
		return this._children ??= /* @__PURE__ */ new Set();
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	setContext(context, knownCache) {
		const previous = this.context;
		this.context = context;
		if (previous !== void 0 && hasSameCache(previous, context)) return;
		const root = context.cacheRoot;
		const cache = root._fiberCache ??= knownCache ?? deriveFiberContextCache(previous, context) ?? makeFiberContextCache(context);
		if (this.cache?.scheduler !== cache.scheduler) this._dispatcher = void 0;
		this.cache = cache;
	}
	get currentSpanLocal() {
		const span = this.cache.span;
		return span?._tag === "Span" ? span : void 0;
	}
};
const deriveFiberContextCache = (previous, context) => {
	const overlay = context.overlay;
	const cache = previous?.cacheRoot._fiberCache;
	if (cache === void 0 || overlay === void 0 || overlay.parent !== previous.overlay || context.base !== previous.base) return;
	if (overlay.key === "effect/Tracer/ParentSpan") return {
		...cache,
		span: overlay.value
	};
	if (overlay.key === "effect/References/CurrentStackFrame") return {
		...cache,
		stackFrame: overlay.value
	};
};
const makeFiberContextCache = (context) => {
	const get = (key) => getOrUndefinedUnsafe(context, key);
	const currentTracer = get(TracerKey);
	return {
		scheduler: get("effect/Scheduler") ?? getDefaultScheduler(),
		tracer: currentTracer,
		tracerContext: currentTracer?.["context"],
		tracerEnabled: get("effect/References/TracerEnabled") ?? true,
		span: get(ParentSpanKey$1),
		logLevel: get("effect/References/CurrentLogLevel") ?? "Info",
		minimumLogLevel: get("effect/References/MinimumLogLevel") ?? "Info",
		stackFrame: get(CurrentStackFrameKey),
		runtimeMetrics: get(FiberRuntimeMetricsKey),
		supervisor: get(SupervisorKey),
		maxOpsBeforeYield: get("effect/Scheduler/MaxOpsBeforeYield") ?? 2048,
		preventYield: get("effect/Scheduler/PreventSchedulerYield") ?? false
	};
};
const deferredInterruptCont = {
	[contA](_value, fiber) {
		return failCause$1(fiber._interruptedCause);
	},
	[contE](_cause, fiber) {
		return failCause$1(fiber._interruptedCause);
	}
};
const maxInlineSteps = 32;
const fiberMiddleware = { interruptChildren: void 0 };
const fiberStackAnnotations = (fiber) => {
	if (!fiber.cache.stackFrame) return void 0;
	const annotations = /* @__PURE__ */ new Map();
	annotations.set(InterruptorStackTrace.key, fiber.cache.stackFrame);
	return makeUnsafe$2(annotations);
};
const succeed$3 = exitSucceed;
const failCause$1 = exitFailCause;
const fail$3 = exitFail;
const sync$1 = /*#__PURE__*/ makePrimitive({
	op: "Sync",
	[evaluate](fiber) {
		const value = (0, this[args])();
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
	}
});
const suspend$1 = /*#__PURE__*/ makePrimitive({
	op: "Suspend",
	[evaluate](_fiber) {
		return (0, this[args])();
	}
});
const yieldNow = /*#__PURE__*/ (/* @__PURE__ */ makePrimitive({
	op: "Yield",
	[evaluate](fiber) {
		return fiber.yieldNow(exitVoid, this["~effect/Effect/args"] ?? 0);
	}
}))(0);
const succeedNone$1 = /*#__PURE__*/ succeed$3(/*#__PURE__*/ none$1());
const die$2 = (defect) => exitDie(defect);
const void_$1 = /*#__PURE__*/ succeed$3(void 0);
const callbackOptions = /*#__PURE__*/ function() {
	const Proto = /*#__PURE__*/ makePrimitiveProto({
		op: "Async",
		[evaluate](fiber) {
			let resumed = false;
			let yielded = false;
			const controller = this.withSignal ? new AbortController() : void 0;
			const onCancel = this.register.call(fiber.cache.scheduler, (effect) => {
				if (resumed) return;
				resumed = true;
				if (yielded) fiber.evaluate(effect);
				else yielded = effect;
			}, controller?.signal);
			if (yielded !== false) return yielded;
			yielded = true;
			fiber.supervisor?.onBlock(fiber, this.blockedOn);
			fiber.yieldWith(() => {
				resumed = true;
				fiber.supervisor?.onUnblock(fiber);
			});
			const cancel = controller === void 0 ? onCancel : suspend$1(() => {
				controller.abort();
				return onCancel ?? exitVoid;
			});
			if (cancel !== void 0) fiber._stack.push(asyncFinalizer(cancel));
			return Yield;
		}
	});
	const AsyncImpl = function(register, withSignal, blockedOn) {
		this.register = register;
		this.withSignal = withSignal;
		this.blockedOn = blockedOn;
	};
	AsyncImpl.prototype = Proto;
	return function(register, withSignal, blockedOn) {
		return new AsyncImpl(register, withSignal, blockedOn);
	};
}();
const asyncFinalizer = /*#__PURE__*/ makePrimitive({
	op: "AsyncFinalizer",
	[contAll](fiber) {
		if (fiber.interruptible) {
			fiber.interruptible = false;
			fiber._stack.push(setInterruptibleTrue);
		}
	},
	[contE](cause, _fiber) {
		return hasInterrupts(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$1(cause)) : failCause$1(cause);
	}
});
const callback = (register, options) => callbackOptions(register, register.length >= 2, options?.blockedOn);
const callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
const never$1 = /*#__PURE__*/ (() => {
	const self = /*#__PURE__*/ callback(constVoid);
	self.blockedOn = self;
	return self;
})();
const fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
const defineFunctionLength = (length, fn) => Object.defineProperty(fn, "length", {
	value: length,
	configurable: true
});
const fnStackCleaner = /*#__PURE__*/ makeStackCleaner(2);
const fn$1 = function() {
	const nameFirst = typeof arguments[0] === "string";
	const curried = nameFirst || arguments.length === 1 && typeof arguments[0] === "object";
	const name = nameFirst ? arguments[0] : "Effect.fn";
	const options = nameFirst ? arguments[1] : curried ? arguments[0] : void 0;
	const prevLimit = getStackTraceLimit();
	let defError;
	if (prevLimit !== 0) {
		setStackTraceLimit(2);
		try {
			defError = new globalThis.Error();
		} finally {
			setStackTraceLimit(prevLimit);
		}
	}
	if (curried) return (body, ...pipeables) => makeFn(name, body, defError, pipeables, nameFirst, options);
	return makeFn(name, arguments[0], defError, Array.prototype.slice.call(arguments, 1), nameFirst, options);
};
const makeFn = (name, bodyOrOptions, defError, pipeables, addSpan, options) => {
	const body = fnBody(bodyOrOptions, pipeables);
	const definitionName = `${name} (definition)`;
	const definitionStack = defError ? fnStackCleaner(() => defError.stack) : constUndefined;
	const definitionFrame = (prev) => ({
		name: definitionName,
		stack: definitionStack,
		parent: prev
	});
	const makeCallFrame = (callError) => (prev) => ({
		name,
		stack: callError ? fnStackCleaner(() => callError.stack) : constUndefined,
		parent: definitionFrame(prev)
	});
	const captureCallSite = options?.captureStackTrace !== false;
	return defineFunctionLength(body.length, function(...args) {
		let result = suspend$1(() => {
			const iter = body.apply(this, args);
			return isEffect(iter) ? iter : fromIteratorUnsafe(iter);
		});
		for (let i = 0; i < pipeables.length; i++) result = pipeables[i](result, ...args);
		if (!isEffect(result)) return result;
		let frame = definitionFrame;
		if (captureCallSite) {
			const prevLimit = getStackTraceLimit();
			let callError;
			if (prevLimit !== 0) {
				setStackTraceLimit(2);
				try {
					callError = new globalThis.Error();
				} finally {
					setStackTraceLimit(prevLimit);
				}
			}
			frame = makeCallFrame(callError);
		}
		return addSpan ? withSpanAndFrame(result, name, options, frame) : updateService(result, CurrentStackFrame, frame);
	});
};
const fromIteratorUnsafe = /*#__PURE__*/ function() {
	const Proto = /*#__PURE__*/ makePrimitiveProto({
		op: "Iterator",
		[contA](value, fiber) {
			const iter = this.iterator;
			while (true) {
				const state = iter.next(value);
				if (state.done) return fiber.succeedWith(state.value);
				if (!effectIsExit(state.value)) {
					fiber._stack.push(this);
					return state.value;
				} else if (state.value._tag === "Failure") return state.value;
				value = state.value.value;
			}
		},
		[evaluate](fiber) {
			return this[contA](this.initial, fiber);
		}
	});
	const IteratorImpl = function(iterator, initial) {
		this.iterator = iterator;
		this.initial = initial;
	};
	IteratorImpl.prototype = Proto;
	return function(iterator, initial) {
		return new IteratorImpl(iterator, initial);
	};
}();
const evaluateCont = function(fiber) {
	fiber._stack.push(this);
	return this[args];
};
const OnSuccessProto = /*#__PURE__*/ makePrimitiveProto({
	op: "OnSuccess",
	[evaluate]: evaluateCont
});
const ContImpl = function(self, cont, payload) {
	this[args] = self;
	this[contA] = cont;
	this.payload = payload;
};
ContImpl.prototype = OnSuccessProto;
const returnPayload = function() {
	return this.payload;
};
const continuationMarksStack = /*#__PURE__*/ (() => {
	const limit = /*#__PURE__*/ getStackTraceLimit();
	if (limit === 0) return false;
	const probe = { [contA]() {
		return (/* @__PURE__ */ new Error()).stack;
	} };
	setStackTraceLimit(1);
	try {
		return probe[contA]()?.includes(contA) === true;
	} finally {
		setStackTraceLimit(limit);
	}
})();
const mapCont = { [contA](value, fiber) {
	const f = this.payload;
	return fiber.succeedWith(continuationMarksStack ? f(value) : internalCall(() => f(value)));
} }[contA];
const andThenCont = function(value) {
	return (0, this.payload)(value);
};
const flatMap$1 = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, andThenCont, f));
const effectIsExit = (effect) => effect[ExitTypeId] !== void 0;
const flatMapEager$1 = /*#__PURE__*/ dual(2, (self, f) => {
	if (effectIsExit(self)) return self._tag === "Success" ? f(self.value) : self;
	return flatMap$1(self, f);
});
const map$1 = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, mapCont, f));
const mapEager$1 = /*#__PURE__*/ dual(2, (self, f) => effectIsExit(self) ? exitMap(self, f) : map$1(self, f));
const mapBothEager$1 = /*#__PURE__*/ dual(2, (self, options) => effectIsExit(self) ? exitMapBoth(self, options) : mapBoth(self, options));
const exitIsSuccess = (self) => self._tag === "Success";
const exitVoid = /*#__PURE__*/ exitSucceed(void 0);
const exitMap = /*#__PURE__*/ dual(2, (self, f) => self._tag === "Success" ? exitSucceed(f(self.value)) : self);
const exitMapBoth = /*#__PURE__*/ dual(2, (self, options) => {
	if (self._tag === "Success") return exitSucceed(options.onSuccess(self.value));
	return exitFailCause(causeMap(self.cause, options.onFailure));
});
const updateContext$1 = /*#__PURE__*/ dual(2, (self, f) => withFiber((fiber) => {
	const prevContext = fiber.context;
	const nextContext = f(prevContext);
	if (prevContext === nextContext) return self;
	fiber.setContext(nextContext);
	onExitUnsafe(fiber, () => {
		fiber.setContext(prevContext);
	});
	return self;
}));
const updateService = /*#__PURE__*/ dual(3, (self, service, f) => updateContext$1(self, (s) => {
	const prev = getUnsafe(s, service);
	const next = f(prev);
	if (prev === next) return s;
	return add(s, service, next);
}));
const catchCause$1 = /*#__PURE__*/ dual(2, (self, f) => new OnFailureImpl(self, f));
const OnFailureProto = /*#__PURE__*/ makePrimitiveProto({
	op: "OnFailure",
	[evaluate]: evaluateCont,
	[contE]: andThenCont
});
const OnFailureImpl = function(self, f) {
	this[args] = self;
	this.payload = f;
};
OnFailureImpl.prototype = OnFailureProto;
const mapError$1 = /*#__PURE__*/ dual(2, (self, f) => new OnFailureImpl(self, (cause) => failCause$1(causeMap(cause, f))));
const mapBoth = /*#__PURE__*/ dual(2, (self, options) => matchCauseEffect(self, {
	onFailure: (cause) => failCause$1(causeMap(cause, options.onFailure)),
	onSuccess: (a) => sync$1(() => options.onSuccess(a))
}));
const matchCauseEffect = /*#__PURE__*/ dual(2, (self, options) => new OnSuccessAndFailureImpl(self, options.onSuccess, options.onFailure));
const OnSuccessAndFailureProto = /*#__PURE__*/ makePrimitiveProto({
	op: "OnSuccessAndFailure",
	[evaluate]: evaluateCont,
	[contA]: andThenCont,
	[contE](cause) {
		return (0, this.onFailure)(cause);
	}
});
const OnSuccessAndFailureImpl = function(self, onSuccess, onFailure) {
	this[args] = self;
	this.payload = onSuccess;
	this.onFailure = onFailure;
};
OnSuccessAndFailureImpl.prototype = OnSuccessAndFailureProto;
({ [contA](value, fiber) {
	const handlers = this.payload;
	return fiber.succeedWith(continuationMarksStack ? handlers.onSuccess(value) : internalCall(() => handlers.onSuccess(value)));
} })[contA];
const exit$1 = (self) => effectIsExit(self) ? exitSucceed(self) : exitPrimitive(self);
const exitPrimitive = /*#__PURE__*/ makePrimitive({
	op: "Exit",
	[evaluate](fiber) {
		fiber._stack.push(this);
		return this[args];
	},
	[contA](value, fiber, exit) {
		return fiber.succeedWith(exit ?? exitSucceed(value));
	},
	[contE](cause, fiber, exit) {
		return fiber.succeedWith(exit ?? exitFailCause(cause));
	}
});
const combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : new OnFailureImpl(finalizer, (cause) => failCause$1(causeElectDefects(causeCombine(exit_.cause, cause))));
const OnExitImpl = /*#__PURE__*/ function() {
	const Proto = /*#__PURE__*/ makePrimitiveProto({
		op: "OnExit",
		[evaluate](fiber) {
			fiber._stack.push(this);
			return this.effect;
		},
		[contAll](fiber) {
			if (fiber.interruptible && this.interruptible !== true) {
				fiber._stack.push(setInterruptibleTrue);
				fiber.interruptible = false;
			}
		},
		[contA](value, _, exit) {
			exit ??= exitSucceed(value);
			let eff;
			try {
				eff = this.onExit(exit);
			} catch (defect) {
				eff = exitDie(defect);
			}
			return eff ? new ContImpl(eff, returnPayload, exit) : exit;
		},
		[contE](cause, _, exit) {
			exit ??= exitFailCause(cause);
			let eff;
			try {
				eff = this.onExit(exit);
			} catch (defect) {
				eff = exitDie(defect);
			}
			return eff ? new ContImpl(combineFinalizerCause(exit, eff), returnPayload, exit) : exit;
		}
	});
	const OnExitImpl = function(effect, onExit, interruptible) {
		this.effect = effect;
		this.onExit = onExit;
		this.interruptible = interruptible;
	};
	OnExitImpl.prototype = Proto;
	return OnExitImpl;
}();
const onExitUnsafe = (fiber, f) => {
	fiber._stack.push(new OnExitImpl(void 0, f, void 0));
};
const setInterruptibleTrue = /*#__PURE__*/ (/* @__PURE__ */ makePrimitive({
	op: "SetInterruptible",
	[contAll](fiber) {
		fiber.interruptible = this[args];
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$1(fiber._interruptedCause);
	}
}))(true);
Array.prototype[Symbol.iterator];
const resolveConcurrency = (concurrency) => concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency ?? 1);
const iterateEager = () => (options) => {
	const onItem = options.onItem;
	const step = options.step;
	const resumeSequential = (state, items, index, end, effect) => flatMap$1(exit$1(effect), (itemExit) => step(state, items[index], itemExit, index) ?? runSequential(state, items, index + 1, end) ?? void_$1);
	const runSequential = (state, items, index = 0, end = items.length) => {
		for (; index < end; index++) {
			const item = items[index];
			const effect = onItem(state, item, index);
			if (!effectIsExit(effect)) return resumeSequential(state, items, index, end, effect);
			const terminal = step(state, item, effect, index);
			if (terminal) return terminal._tag === "Failure" ? terminal : void 0;
		}
	};
	return runSequential;
};
const iterateConcurrentImpl = (options) => {
	const onItem = options.onItem;
	const step = options.step;
	const runConcurrent = (state, items, index, end, concurrency, first) => {
		const fibers = /* @__PURE__ */ new Set();
		return callbackNoSignal((resume) => {
			const parent = getCurrentFiber();
			let effect = first;
			let terminal;
			let pumping = false;
			let interrupting = false;
			const failCause = (cause) => {
				terminal = exitFailCause(terminal?._tag === "Failure" ? causeElectDefects(causeCombine(terminal.cause, cause)) : cause);
			};
			const record = (item, exit, i) => {
				try {
					if (!terminal) terminal = step(state, item, exit, i) ?? void 0;
					else if (exit._tag === "Failure") {
						const reasons = exit.cause.reasons.filter((reason) => reason._tag !== "Interrupt");
						if (reasons.length > 0) failCause(causeFromReasons(reasons));
					}
				} catch (error) {
					failCause(causeDie(error));
				}
			};
			const pump = () => {
				if (pumping) return;
				pumping = true;
				try {
					while (index < end && fibers.size < concurrency) {
						if (terminal) break;
						const i = index++;
						const item = items[i];
						const eff = effect ?? onItem(state, item, i);
						effect = void 0;
						if (effectIsExit(eff)) {
							record(item, eff, i);
							continue;
						}
						if (terminal) break;
						const fiber = forkUnsafe(parent, eff, true, true, "inherit");
						if (fiber._exit) {
							record(item, fiber._exit, i);
							continue;
						}
						fibers.add(fiber);
						fiber.addObserver((exit) => {
							fibers.delete(fiber);
							record(item, exit, i);
							pump();
						});
					}
				} catch (error) {
					failCause(causeDie(error));
				}
				pumping = false;
				if (fibers.size === 0) resume(terminal ?? exitVoid);
				else if (terminal && !interrupting) {
					interrupting = true;
					const annotations = fiberStackAnnotations(parent);
					fibers.forEach((fiber) => fiber.interruptUnsafe(parent.id, annotations));
				}
			};
			pump();
			return callbackNoSignal((onInterrupted) => {
				terminal ??= exitVoid;
				resume = onInterrupted;
				pump();
			}, fibers);
		}, fibers);
	};
	return (state, items, opts) => {
		const end = opts.end ?? items.length;
		for (let index = 0; index < end; index++) {
			const item = items[index];
			const effect = onItem(state, item, index);
			if (!effectIsExit(effect)) return runConcurrent(state, items, index, end, opts.concurrency || 1, effect);
			const terminal = step(state, item, effect, index);
			if (terminal) return terminal._tag === "Failure" ? terminal : void 0;
		}
	};
};
const iterateConcurrent = () => (options) => iterateConcurrentImpl(options);
const forkUnsafe = (parent, effect, immediate = false, daemon = false, uninterruptible = false) => {
	const parentRuntime = parent;
	const interruptible = uninterruptible === "inherit" ? parentRuntime.interruptible : !uninterruptible;
	const child = new FiberImpl(parentRuntime.context, interruptible, parentRuntime);
	if (!daemon) {
		parentRuntime.children().add(child);
		child._parent = parentRuntime;
	}
	if (immediate) child.evaluate(effect);
	else {
		child._asyncContext = captureAsyncContext();
		child.yieldNow(effect, 0, false, parentRuntime.currentDispatcher);
	}
	return child;
};
const runFiber = (context, effect, options) => {
	const fiber = new FiberImpl(context, options?.uninterruptible !== true);
	fiber.evaluate(effect);
	if (!fiber._exit) {
		const signal = options?.signal;
		if (signal) {
			if (signal.aborted) fiber.interruptUnsafe();
			else {
				const abort = () => fiber.interruptUnsafe();
				signal.addEventListener("abort", abort, { once: true });
				fiber.addObserver(() => signal.removeEventListener("abort", abort));
			}
		}
		options?.onFiberStart?.(fiber);
	}
	return fiber;
};
const runForkWith = (context) => (effect, options) => runFiber(options?.scheduler ? addUnsafe(context, SchedulerKey, options.scheduler) : context, effect, options);
const runSyncExitWith = (context) => {
	const runFork = runForkWith(context);
	return (effect) => {
		if (effectIsExit(effect)) return effect;
		const scheduler = new MixedScheduler("sync");
		const fiber = runFork(effect, { scheduler });
		fiber._dispatcher?.flush();
		return fiber._exit ?? exitDie(new AsyncFiberError(fiber));
	};
};
const runSyncExit$1 = /*#__PURE__*/ runSyncExitWith(/*#__PURE__*/ empty$1());
const bigint0$1 = /*#__PURE__*/ BigInt(0);
const NoopSpanProto = {
	_tag: "Span",
	spanId: "noop",
	traceId: "noop",
	sampled: false,
	status: {
		_tag: "Ended",
		startTime: bigint0$1,
		endTime: bigint0$1,
		exit: exitVoid
	},
	attributes: /*#__PURE__*/ new Map(),
	links: [],
	kind: "internal",
	attribute() {},
	event() {},
	end() {},
	addLinks() {}
};
const noopSpan = (options) => Object.assign(Object.create(NoopSpanProto), options);
const filterDisablePropagation = (span) => {
	if (!span) return none$1();
	return get(span.annotations, DisablePropagation) ? span._tag === "Span" ? filterDisablePropagation(getOrUndefined(span.parent)) : none$1() : some(span);
};
const makeSpanUnsafe = (fiber, name, options) => {
	const disablePropagation = !fiber.cache.tracerEnabled || options?.annotations && get(options.annotations, DisablePropagation);
	const parent = filterDisablePropagation(options?.parent ?? (options?.root ? void 0 : fiber.cache.span));
	let span;
	if (disablePropagation) span = noopSpan({
		name,
		parent,
		annotations: add(options?.annotations ?? empty$1(), DisablePropagation, true)
	});
	else {
		const tracer = fiber.cache.tracer ?? nativeTracer;
		const clock = fiber.getRef(ClockRef);
		const timingEnabled = fiber.getRef(TracerTimingEnabled);
		const annotationsFromEnv = fiber.getRef(TracerSpanAnnotations);
		const linksFromEnv = fiber.getRef(TracerSpanLinks);
		const level = options?.level ?? fiber.getRef(CurrentTraceLevel);
		const links = options?.links !== void 0 ? [...linksFromEnv, ...options.links] : linksFromEnv.length === 0 ? [] : linksFromEnv.slice();
		span = tracer.span({
			name,
			parent,
			annotations: options?.annotations ?? empty$1(),
			links,
			startTime: timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$1,
			kind: options?.kind ?? "internal",
			root: options?.root ?? false,
			sampled: options?.sampled ?? (isSome(parent) && parent.value.sampled === false ? false : !isLogLevelGreaterThan(fiber.getRef(MinimumTraceLevel), level))
		});
		for (const key in annotationsFromEnv) span.attribute(key, annotationsFromEnv[key]);
		if (options?.attributes !== void 0) for (const key in options.attributes) span.attribute(key, options.attributes[key]);
	}
	return span;
};
const endSpanUnsafe = (span, exit, clock, timingEnabled) => {
	if (span.status._tag === "Ended") return;
	span.end(timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$1, exit);
};
const endSpan = (span, exit, clock, timingEnabled) => sync$1(() => endSpanUnsafe(span, exit, clock, timingEnabled));
const withSpanAndFrame = (self, name, options, frame) => withFiber((fiber) => {
	const span = makeSpanUnsafe(fiber, name, options);
	const clock = fiber.getRef(ClockRef);
	const timingEnabled = fiber.getRef(TracerTimingEnabled);
	const context = fiber.context;
	onExitUnsafe(fiber, (exit) => {
		fiber.setContext(context);
		if (fiber.cache.tracerContext) return endSpan(span, exit, clock, timingEnabled);
		endSpanUnsafe(span, exit, clock, timingEnabled);
	});
	const cache = fiber.cache;
	const stackFrame = frame(cache.stackFrame, span);
	fiber.setContext(add(add(context, ParentSpan, span), CurrentStackFrame, stackFrame), {
		...cache,
		span,
		stackFrame
	});
	return self;
});
const ClockRef = /*#__PURE__*/ Reference("effect/Clock", { defaultValue: () => new ClockImpl() });
const MAX_TIMER_MILLIS = 2 ** 31 - 1;
var ClockImpl = class {
	currentTimeMillisUnsafe() {
		return Date.now();
	}
	currentTimeMillis = /*#__PURE__*/ sync$1(() => this.currentTimeMillisUnsafe());
	currentTimeNanosUnsafe() {
		return wallTimeNanos();
	}
	currentTimeNanos = /*#__PURE__*/ sync$1(() => this.currentTimeNanosUnsafe());
	monotonicTimeNanosUnsafe() {
		return monotonicNowNanos();
	}
	monotonicTimeNanos = /*#__PURE__*/ sync$1(() => this.monotonicTimeNanosUnsafe());
	sleep(duration) {
		return this.sleepMillis(toMillis(duration));
	}
	sleepMillis(millis) {
		if (millis <= 0) return yieldNow;
		else if (!Number.isFinite(millis)) return never$1;
		return callbackNoSignal((resume) => {
			const continuation = millis > MAX_TIMER_MILLIS ? this.sleepMillis(millis - MAX_TIMER_MILLIS) : void_$1;
			const handle = setTimeout(() => resume(continuation), Math.min(millis, MAX_TIMER_MILLIS));
			return sync$1(() => clearTimeout(handle));
		});
	}
};
const nanosPerMilli = /*#__PURE__*/ BigInt(1e6);
const monotonicNowNanos = /*#__PURE__*/ function() {
	const processHrtime = globalThis.process?.hrtime;
	if (typeof processHrtime?.bigint === "function") return () => processHrtime.bigint();
	if (typeof performance !== "undefined" && typeof performance.now === "function") return () => BigInt(Math.round(performance.now() * 1e6));
	let previous = /*#__PURE__*/ BigInt(0);
	return () => {
		const current = BigInt(Date.now()) * nanosPerMilli;
		if (current > previous) previous = current;
		return previous;
	};
}();
const wallTimeNanos = /*#__PURE__*/ function() {
	const reanchorThresholdNanos = /*#__PURE__*/ BigInt(1e9);
	let origin;
	return () => {
		const monotonic = monotonicNowNanos();
		const wall = BigInt(Date.now()) * nanosPerMilli;
		if (origin === void 0) origin = wall - monotonic;
		else {
			const projected = origin + monotonic;
			if ((wall > projected ? wall - projected : projected - wall) > reanchorThresholdNanos) origin = wall - monotonic;
		}
		return origin + monotonic;
	};
}();
const AsyncFiberErrorTypeId = "~effect/Cause/AsyncFiberError";
var AsyncFiberError = class extends (/*#__PURE__*/ TaggedError$1("AsyncFiberError")) {
	[AsyncFiberErrorTypeId] = AsyncFiberErrorTypeId;
	constructor(fiber) {
		super({
			message: "An asynchronous Effect was executed with Effect.runSync",
			fiber
		});
	}
};
const logLevelToOrder = (level) => {
	switch (level) {
		case "All": return Number.MIN_SAFE_INTEGER;
		case "Fatal": return 5e4;
		case "Error": return 4e4;
		case "Warn": return 3e4;
		case "Info": return 2e4;
		case "Debug": return 1e4;
		case "Trace": return 0;
		case "None": return Number.MAX_SAFE_INTEGER;
	}
};
const isLogLevelGreaterThan = /*#__PURE__*/ isGreaterThan(/* @__PURE__ */ mapInput(Number$4, logLevelToOrder));
const colors = {
	bold: "1",
	red: "31",
	green: "32",
	yellow: "33",
	blue: "34",
	cyan: "36",
	white: "37",
	gray: "90",
	black: "30",
	bgBrightRed: "101"
};
colors.gray, colors.blue, colors.green, colors.yellow, colors.red, colors.bgBrightRed, colors.black;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Cause.js
const isFailReason = isFailReason$1;
const die$1 = causeDie;
const map = causeMap;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Exit.js
const succeed$2 = exitSucceed;
const failCause = exitFailCause;
const fail$2 = exitFail;
const void_ = exitVoid;
const isSuccess = exitIsSuccess;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/dateTime.js
const TypeId$12 = "~effect/DateTime";
const TimeZoneTypeId = "~effect/DateTime/TimeZone";
const Proto$4 = {
	[TypeId$12]: TypeId$12,
	pipe() {
		return pipeArguments(this, arguments);
	},
	[NodeInspectSymbol]() {
		return this.toString();
	},
	toJSON() {
		return toDateUtc$1(this).toJSON();
	}
};
const ProtoUtc = {
	...Proto$4,
	_tag: "Utc",
	[symbol$1]() {
		return number$1(this.epochMilliseconds);
	},
	[symbol](that) {
		return isDateTime$1(that) && that._tag === "Utc" && this.epochMilliseconds === that.epochMilliseconds;
	},
	toString() {
		return `DateTime.Utc(${toDateUtc$1(this).toJSON()})`;
	}
};
const ProtoZoned = {
	...Proto$4,
	_tag: "Zoned",
	[symbol$1]() {
		return combine(number$1(this.epochMilliseconds))(hash(this.zone));
	},
	[symbol](that) {
		return isDateTime$1(that) && that._tag === "Zoned" && this.epochMilliseconds === that.epochMilliseconds && equals$1(this.zone, that.zone);
	},
	toString() {
		return `DateTime.Zoned(${formatIsoZoned(this)})`;
	}
};
const ProtoTimeZone = {
	[TimeZoneTypeId]: TimeZoneTypeId,
	[NodeInspectSymbol]() {
		return this.toString();
	}
};
({ ...ProtoTimeZone });
({ ...ProtoTimeZone });
const cacheSlot = {
	value: void 0,
	enumerable: false,
	writable: true
};
const sealedCaches = /*#__PURE__*/ new WeakMap();
const cacheAccessor = (key, slots) => ({
	get() {
		return Object.isExtensible(this) ? void 0 : sealedCaches.get(this)?.[key];
	},
	set(value) {
		if (Object.isExtensible(this)) {
			for (const slot of slots) Object.defineProperty(this, slot, cacheSlot);
			this[key] = value;
		} else {
			let caches = sealedCaches.get(this);
			if (caches === void 0) {
				caches = {};
				sealedCaches.set(this, caches);
			}
			caches[key] = value;
		}
	}
});
const zonedSlots = [
	"partsUtc",
	"adjustedEpochMilliseconds",
	"partsAdjusted"
];
Object.defineProperty(ProtoUtc, "partsUtc", cacheAccessor("partsUtc", ["partsUtc"]));
Object.defineProperties(ProtoZoned, {
	partsUtc: cacheAccessor("partsUtc", zonedSlots),
	adjustedEpochMilliseconds: cacheAccessor("adjustedEpochMilliseconds", zonedSlots),
	partsAdjusted: cacheAccessor("partsAdjusted", zonedSlots)
});
const isDateTime$1 = (u) => hasProperty(u, TypeId$12);
const toDateUtc$1 = (self) => new Date(self.epochMilliseconds);
const toDate = (self) => {
	if (self._tag === "Utc") return new Date(self.epochMilliseconds);
	else if (self.zone._tag === "Offset") return new Date(self.epochMilliseconds + self.zone.offset);
	else if (self.adjustedEpochMilliseconds !== void 0) return new Date(self.adjustedEpochMilliseconds);
	let bc = false;
	const parts = self.zone.format.formatToParts(self.epochMilliseconds).filter((_) => {
		if (_.type === "era") {
			bc = _.value === "BC";
			return false;
		}
		return _.type !== "literal";
	});
	const year = Number(parts[2].value);
	const date = /* @__PURE__ */ new Date(0);
	date.setUTCFullYear(bc ? 1 - year : year, Number(parts[0].value) - 1, Number(parts[1].value));
	date.setUTCHours(Number(parts[3].value), Number(parts[4].value), Number(parts[5].value), parts[6]?.type === "fractionalSecond" ? Number(parts[6].value) : (self.epochMilliseconds % 1e3 + 1e3) % 1e3);
	self.adjustedEpochMilliseconds = date.getTime();
	return date;
};
const zonedOffset = (self) => {
	return toDate(self).getTime() - toEpochMillis$1(self);
};
const offsetToString = (offset) => {
	const abs = Math.abs(offset);
	let hours = Math.floor(abs / 36e5);
	let minutes = Math.round(abs % 36e5 / 6e4);
	if (minutes === 60) {
		hours += 1;
		minutes = 0;
	}
	return `${offset < 0 ? "-" : "+"}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};
const zonedOffsetIso = (self) => offsetToString(zonedOffset(self));
const toEpochMillis$1 = (self) => self.epochMilliseconds;
const formatIsoOffset = (self) => {
	const date = toDate(self);
	return self._tag === "Utc" ? date.toISOString() : `${date.toISOString().slice(0, -1)}${zonedOffsetIso(self)}`;
};
const formatIsoZoned = (self) => self.zone._tag === "Offset" ? formatIsoOffset(self) : `${formatIsoOffset(self)}[${self.zone.id}]`;
globalThis.String;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Effect.js
const succeed$1 = succeed$3;
const succeedNone = succeedNone$1;
const suspend = suspend$1;
const sync = sync$1;
const fail$1 = fail$3;
const die = die$2;
const flatMap = flatMap$1;
const exit = exit$1;
const catchCause = catchCause$1;
const mapError = mapError$1;
const runSyncExit = runSyncExit$1;
const fn = fn$1;
const mapEager = mapEager$1;
const mapBothEager = mapBothEager$1;
const flatMapEager = flatMapEager$1;
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/BigDecimal.js
const TypeId$11 = "~effect/BigDecimal";
const BigDecimalProto = {
	[TypeId$11]: TypeId$11,
	[symbol$1]() {
		const normalized = normalize(this);
		return combine(string$1(String(normalized.value)), number$1(normalized.scale));
	},
	[symbol](that) {
		return isBigDecimal(that) && compare(this, that) === 0;
	},
	toString() {
		return `BigDecimal(${format(this)})`;
	},
	toJSON() {
		return {
			_id: "BigDecimal",
			value: String(this.value),
			scale: this.scale
		};
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
const isBigDecimal = (u) => hasProperty(u, TypeId$11);
const make$5 = (value, scale) => {
	if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`);
	const o = Object.create(BigDecimalProto);
	o.value = value;
	o.scale = scale;
	return o;
};
const setNormalized = (self, normalized) => Object.defineProperty(self, "normalized", {
	value: normalized,
	writable: true,
	configurable: true
}).normalized;
const makeNormalized = (value, scale) => {
	const o = make$5(value, scale);
	return setNormalized(o, o);
};
const bigint0 = /*#__PURE__*/ BigInt(0);
const bigint1 = /*#__PURE__*/ BigInt(1);
const bigint10 = /*#__PURE__*/ BigInt(10);
const zero = /*#__PURE__*/ makeNormalized(bigint0, 0);
const normalize = (self) => {
	if (self.normalized !== void 0) return self.normalized;
	if (self.value === bigint0) return setNormalized(self, zero);
	const digits = `${self.value}`;
	const zeros = trailingZeros(digits);
	return setNormalized(self, makeNormalized(BigInt(digits.slice(0, digits.length - zeros)), self.scale - zeros));
};
const trailingZeros = (digits) => {
	let end = digits.length;
	while (digits[end - 1] === "0") end--;
	return digits.length - end;
};
const MAX_COMPARISON_SCALE_ALIGNMENT = 100;
const comparisonPowersOfTen = [bigint1];
const compareBigInt = (self, that) => self === that ? 0 : self < that ? -1 : 1;
const compareMagnitude = (self, that) => {
	const selfDigits = `${self.value < bigint0 ? -self.value : self.value}`;
	const thatDigits = `${that.value < bigint0 ? -that.value : that.value}`;
	const exponentDifference = BigInt(selfDigits.length - thatDigits.length) - BigInt(self.scale) + BigInt(that.scale);
	if (exponentDifference !== bigint0) return exponentDifference < bigint0 ? -1 : 1;
	const length = Math.max(selfDigits.length, thatDigits.length);
	return String$5(selfDigits.padEnd(length, "0"), thatDigits.padEnd(length, "0"));
};
const compare = (self, that) => {
	if (self.scale === that.scale) return compareBigInt(self.value, that.value);
	const selfSign = sign(self);
	const thatSign = sign(that);
	if (selfSign !== thatSign) return selfSign < thatSign ? -1 : 1;
	if (selfSign === 0) return 0;
	const scaleDifference = self.scale - that.scale;
	const absoluteScaleDifference = Math.abs(scaleDifference);
	if (absoluteScaleDifference > MAX_COMPARISON_SCALE_ALIGNMENT) return selfSign === -1 ? compareMagnitude(that, self) : compareMagnitude(self, that);
	const powerOfTen = comparisonPowersOfTen[absoluteScaleDifference] ??= bigint10 ** BigInt(absoluteScaleDifference);
	return scaleDifference > 0 ? compareBigInt(self.value, that.value * powerOfTen) : compareBigInt(self.value * powerOfTen, that.value);
};
const sign = (n) => n.value === bigint0 ? 0 : n.value < bigint0 ? -1 : 1;
const format = (n) => {
	const normalized = normalize(n);
	if (Math.abs(normalized.scale) >= 16) return toExponential(normalized);
	const negative = normalized.value < bigint0;
	const absolute = `${negative ? -normalized.value : normalized.value}`;
	const digits = normalized.scale > 0 ? absolute.padStart(normalized.scale + 1, "0") : absolute.padEnd(absolute.length - normalized.scale, "0");
	const point = digits.length - normalized.scale;
	const complete = normalized.scale > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : digits;
	return negative ? `-${complete}` : complete;
};
const toExponential = (n) => {
	if (isZero(n)) return "0e+0";
	const normalized = normalize(n);
	const digits = `${normalized.value}`;
	const point = normalized.value < bigint0 ? 2 : 1;
	const head = digits.slice(0, point);
	const tail = digits.slice(point);
	const exp = tail.length - normalized.scale;
	return `${head}${tail === "" ? "" : `.${tail}`}e${exp >= 0 ? "+" : ""}${exp}`;
};
const isZero = (n) => n.value === bigint0;
({ ...BaseProto });
({ ...BaseProto });
({ ...PipeInspectableProto });
BaseProto.toString, BaseProto[NodeInspectSymbol];
({ ...PipeInspectableProto });
const SENTINELS_ANNOTATION_KEY = "~sentinels";
const CONSTRUCTOR_ANNOTATION_KEY = "~constructor";
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/schema/parser.js
const missing = /*#__PURE__*/ Symbol.for("effect/schema/parser/missing");
const succeed = succeed$2;
const missingExit = /*#__PURE__*/ succeed(missing);
const sameExit = /*#__PURE__*/ Object.assign(/*#__PURE__*/ succeed(missing), { [missing]: true });
const isSameExit = (result) => result[missing] === true;
const toOption = (value) => value === missing ? none$1() : some(value);
const fromOptionExit = (option) => option._tag === "None" ? missingExit : succeed(option.value);
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/SchemaIssue.js
const TypeId$6 = "~effect/SchemaIssue/Issue";
function isIssue(u) {
	return hasProperty(u, TypeId$6) && u[TypeId$6] === TypeId$6;
}
var IssueNodeImpl = class {
	[TypeId$6] = TypeId$6;
	constructor(input, options) {
		if (options?.reportInput === true && input !== missing) this.input = input;
	}
};
const Filter$1 = class extends IssueNodeImpl {
	_tag = "Filter";
	filter;
	issue;
	constructor(filter, issue, input, options) {
		super(input, options);
		this.filter = filter;
		this.issue = issue;
	}
};
const Encoding = class extends IssueNodeImpl {
	_tag = "Encoding";
	ast;
	issue;
	constructor(ast, issue, input, options) {
		super(input, options);
		this.ast = ast;
		this.issue = issue;
	}
};
const Pointer = class extends IssueNodeImpl {
	_tag = "Pointer";
	path;
	issue;
	constructor(path, issue) {
		super();
		this.path = path;
		this.issue = issue;
	}
};
const MissingKey = class extends IssueNodeImpl {
	_tag = "MissingKey";
	annotations;
	constructor(annotations) {
		super();
		this.annotations = annotations;
	}
};
const UnexpectedKey = class extends IssueNodeImpl {
	_tag = "UnexpectedKey";
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
const Composite = class extends IssueNodeImpl {
	_tag = "Composite";
	ast;
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
const InvalidType = class extends IssueNodeImpl {
	_tag = "InvalidType";
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
const InvalidValue = class extends IssueNodeImpl {
	_tag = "InvalidValue";
	annotations;
	constructor(annotations, input, options) {
		super(input, options);
		this.annotations = annotations;
	}
};
function makeCompositeAtKey(compositeAst, pointerKey, pointerIssue, compositeInput, parseOptions) {
	return new Composite(compositeAst, [new Pointer([pointerKey], pointerIssue)], compositeInput, parseOptions);
}
const AnyOf = class extends IssueNodeImpl {
	_tag = "AnyOf";
	ast;
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
const OneOf = class extends IssueNodeImpl {
	_tag = "OneOf";
	ast;
	successes;
	constructor(ast, successes, input, options) {
		super(input, options);
		this.ast = ast;
		this.successes = successes;
	}
};
function fromBoolean(out, input, options) {
	return out ? void 0 : new InvalidValue(void 0, input, options);
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/schema/cause.js
function getSchemaIssue(cause) {
	let issue;
	for (const reason of cause.reasons) {
		if (!isFailReason(reason) || !isIssue(reason.error)) return;
		issue ??= reason.error;
	}
	return issue;
}
function getSchemaIssueOrThrow(cause, message) {
	const issue = getSchemaIssue(cause);
	if (issue === void 0) throw new Error(message, { cause });
	return issue;
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/SchemaGetter.js
const makeGetter = (fields) => Object.assign(Object.create(Prototype$1), fields);
const passthrough_$1 = /*#__PURE__*/ makeGetter({ _tag: "Passthrough" });
function passthrough$2() {
	return passthrough_$1;
}
function transform$1(f) {
	return makeGetter({
		_tag: "Transform",
		transform: f
	});
}
function Number$3() {
	return transform$1(globalThis.Number);
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/SchemaTransformation.js
const Middleware = class extends Class$2 {
	_tag = "Middleware";
	decode;
	encode;
	constructor(decode, encode) {
		super();
		this.decode = decode;
		this.encode = encode;
	}
	flip() {
		return new Middleware(this.encode, this.decode);
	}
};
const TypeId$5 = "~effect/SchemaTransformation/Transformation";
const Transformation = class extends Class$2 {
	[TypeId$5] = TypeId$5;
	_tag = "Transformation";
	decode;
	encode;
	constructor(decode, encode) {
		super();
		this.decode = decode;
		this.encode = encode;
	}
	flip() {
		return new Transformation(this.encode, this.decode);
	}
};
function isTransformation(u) {
	return hasProperty(u, TypeId$5) && u[TypeId$5] === TypeId$5;
}
const makeTransformation = (options) => {
	if (isTransformation(options)) return options;
	return new Transformation(options.decode, options.encode);
};
function transform(options) {
	return new Transformation(transform$1(options.decode), transform$1(options.encode));
}
const passthrough_ = /*#__PURE__*/ new Transformation(/*#__PURE__*/ passthrough$2(), /*#__PURE__*/ passthrough$2());
function passthrough$1() {
	return passthrough_;
}
const numberFromString = /*#__PURE__*/ new Transformation(/*#__PURE__*/ Number$3(), /*#__PURE__*/ transform$1((n) => Object.is(n, -0) ? "-0" : globalThis.String(n)));
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/SchemaAST.js
function makeGuard(tag) {
	return (ast) => ast._tag === tag;
}
const isDeclaration = /*#__PURE__*/ makeGuard("Declaration");
const isNever = /*#__PURE__*/ makeGuard("Never");
const isLiteral = /*#__PURE__*/ makeGuard("Literal");
const isUniqueSymbol = /*#__PURE__*/ makeGuard("UniqueSymbol");
const isArrays = /*#__PURE__*/ makeGuard("Arrays");
const isObjects = /*#__PURE__*/ makeGuard("Objects");
const isSuspend = /*#__PURE__*/ makeGuard("Suspend");
const Link = class {
	to;
	transformation;
	constructor(to, transformation) {
		this.to = to;
		this.transformation = transformation;
	}
};
const defaultParseOptions = {};
const Context = class {
	isOptional;
	isMutable;
	constructorDefault;
	annotations;
	constructor(isOptional, isMutable, constructorDefault = void 0, annotations = void 0) {
		this.isOptional = isOptional;
		this.isMutable = isMutable;
		this.constructorDefault = constructorDefault;
		this.annotations = annotations;
	}
};
const TypeId$4 = "~effect/Schema";
var BaseNode = class {
	toString() {
		return `<${this._tag}>`;
	}
};
var ASTNodeImpl = class extends BaseNode {
	[TypeId$4] = TypeId$4;
	annotations;
	checks;
	encoding;
	context;
	constructor(annotations, checks, encoding, context) {
		super();
		this.annotations = annotations;
		this.checks = checks;
		this.encoding = encoding;
		this.context = context;
	}
};
function flipChecks(ast) {
	return ast.checks === ast.encodingChecks ? ast : copy(ast, {
		checks: ast.encodingChecks,
		encodingChecks: ast.checks,
		encoding: void 0
	});
}
const Declaration = class extends ASTNodeImpl {
	_tag = "Declaration";
	typeParameters;
	run;
	encodingChecks;
	encodingRun;
	constructor(typeParameters, run, annotations, checks, encoding, context, encodingChecks, encodingRun) {
		super(annotations, checks, encoding, context);
		this.typeParameters = typeParameters;
		this.run = run;
		this.encodingChecks = encodingChecks;
		this.encodingRun = encodingRun;
	}
	getParser() {
		let run;
		return (input, options) => {
			if (input === missing) return missingExit;
			run ??= this.run(this.typeParameters);
			try {
				return run(input, this, options);
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur) {
		const typeParameters = mapOrSame(this.typeParameters, recur);
		return typeParameters === this.typeParameters ? this : copy(this, {
			typeParameters,
			encoding: void 0
		});
	}
	flip(recur) {
		const out = flipChecks(this.recur(recur));
		return this.run === this.encodingRun ? out : copy(out, {
			run: this.encodingRun ?? this.run,
			encodingRun: this.run,
			encoding: void 0
		});
	}
	getExpected() {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		return "<Declaration>";
	}
};
const Unknown = class extends ASTNodeImpl {
	_tag = "Unknown";
	getParser() {
		return fromRefinement(this, isUnknown);
	}
	getExpected() {
		return "unknown";
	}
};
const unknown = /*#__PURE__*/ new Unknown();
const Literal$1 = class extends BaseNode {
	[TypeId$4] = TypeId$4;
	annotations;
	checks;
	encoding;
	context;
	_tag = "Literal";
	constructor(literal, annotations, checks, encoding, context) {
		super();
		this.annotations = annotations;
		this.checks = checks;
		this.encoding = encoding;
		this.context = context;
		if (typeof literal === "number" && !globalThis.Number.isFinite(literal)) throw new Error(`A numeric literal must be finite, got ${format$1(literal)}`);
		this.literal = literal;
	}
	getParser() {
		const literal = this.literal;
		return fromRefinement(this, (input) => input === literal);
	}
	matchPart(s, _options) {
		return s === globalThis.String(this.literal) ? this.literal : void 0;
	}
	toCodecJson() {
		return typeof this.literal === "bigint" ? literalToString(this) : this;
	}
	toCodecStringTree() {
		return typeof this.literal === "string" ? this : literalToString(this);
	}
	getExpected() {
		return typeof this.literal === "string" ? JSON.stringify(this.literal) : globalThis.String(this.literal);
	}
};
function literalToString(ast) {
	const literalAsString = globalThis.String(ast.literal);
	return replaceEncoding(ast, [new Link(new Literal$1(literalAsString), new Transformation(transform$1(() => ast.literal), transform$1(() => literalAsString)))]);
}
const String$2 = class extends ASTNodeImpl {
	_tag = "String";
	getParser() {
		return fromRefinement(this, isString$1);
	}
	matchPart(s, options) {
		const checks = this.checks;
		return checks && !options.disableChecks && collectIssues(checks, s, void 0, this, options) ? void 0 : s;
	}
	getExpected() {
		return "string";
	}
};
const string = /*#__PURE__*/ new String$2();
const Number$2 = class extends ASTNodeImpl {
	_tag = "Number";
	getParser() {
		return fromRefinement(this, isNumber);
	}
	matchKey(s, options) {
		return this._match(isStringNumberRegExp, s, options);
	}
	matchPart(s, options) {
		return this._match(isStringFiniteRegExp, s, options);
	}
	getPrefixEnd(input, pos) {
		templateNumberPrefix.lastIndex = pos;
		return templateNumberPrefix.test(input) ? templateNumberPrefix.lastIndex : pos - 1;
	}
	_match(regexp, s, options) {
		if (!regexp.test(s)) return void 0;
		const value = globalThis.Number(s);
		if (options.disableChecks || !this.checks) return value;
		return collectIssues(this.checks, value, void 0, this, options) ? void 0 : value;
	}
	toCodecJson() {
		if (this.checks && (hasCheck(this.checks, "effect/schema/isFinite") || hasCheck(this.checks, "effect/schema/isInt"))) return this;
		return replaceEncoding(this, [numberToJson]);
	}
	toCodecStringTree() {
		if (this.toCodecJson() === this) return replaceEncoding(this, [finiteToString]);
		return replaceEncoding(this, [numberToString]);
	}
	getExpected() {
		return "number";
	}
};
function hasCheck(checks, id) {
	return checks.some((check) => check.annotations?.representation?.id === id || check._tag === "FilterGroup" && hasCheck(check.checks, id));
}
const number = /*#__PURE__*/ new Number$2();
const Boolean$2 = class extends ASTNodeImpl {
	_tag = "Boolean";
	getParser() {
		return fromRefinement(this, isBoolean);
	}
	getExpected() {
		return "boolean";
	}
};
const boolean = /*#__PURE__*/ new Boolean$2();
const Arrays = class extends ASTNodeImpl {
	_tag = "Arrays";
	isMutable;
	elements;
	rest;
	encodingChecks;
	constructor(isMutable, elements, rest, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.isMutable = isMutable;
		this.elements = elements;
		this.rest = rest;
		this.encodingChecks = encodingChecks;
		let hasOptional = false;
		for (let i = 0; i < elements.length; i++) if (isOptional(elements[i])) hasOptional = true;
		else if (hasOptional) throw new Error("A required element cannot follow an optional element. ts(1257)");
		if (hasOptional && rest.length > 1) throw new Error("A required element cannot follow an optional element. ts(1257)");
		for (let i = 1; i < rest.length; i++) if (isOptional(rest[i])) throw new Error("An optional element cannot follow a rest element. ts(1266)");
	}
	getParser(compile, compileField = compile) {
		const ast = this;
		let elements;
		let rest;
		let itemRefinement;
		const elementLen = ast.elements.length;
		const tailLen = Math.max(0, ast.rest.length - 1);
		function getParser(tailThreshold, index) {
			if (index < elementLen) return elements[index];
			else if (index >= tailThreshold) return rest[index - tailThreshold + 1];
			return rest[0];
		}
		const finish = (state) => {
			const { input, len, options } = state;
			if (ast.rest.length === 0 && len > elementLen) for (let i = elementLen; i < len; i++) {
				const unexpected = new UnexpectedKey(ast, input[i], options);
				const failure = addIssue(state, i, unexpected);
				if (failure) return failure;
			}
			if (state.issues) return fail$1(new Composite(ast, state.issues, input, options));
			return state.mode === false ? void_ : succeed(state.output);
		};
		const parse = (input, options, mode) => {
			const len = input.length;
			const concurrency = options.concurrency === void 0 ? 1 : resolveConcurrency(options.concurrency);
			const output = [];
			const refinement = concurrency === 1 ? itemRefinement : void 0;
			let start = 0;
			let item;
			if (refinement !== void 0) {
				while (start < len && refinement(item = input[start])) {
					if (mode !== false) output[start] = item;
					start++;
				}
				if (start === len) return mode === false ? void_ : succeed(output);
			}
			const state = {
				ast,
				getParser,
				input,
				len,
				tailThreshold: Math.max(elementLen, len - tailLen),
				output,
				mode,
				issues: void 0,
				options
			};
			if (refinement !== void 0) {
				const exit = rest[0].parser(item, options);
				const terminal = stepArray(state, item, exit, start++);
				if (terminal) return terminal;
			}
			const end = ast.rest.length === 0 ? elementLen : Math.max(len, elementLen + tailLen);
			const eff = concurrency === 1 ? parseArray(state, input, start, end) : parseArrayConcurrent(state, input, {
				concurrency,
				end
			});
			if (!eff || effectIsExit(eff)) return eff?._tag === "Failure" ? eff : finish(state);
			return resumeTraversal(state, eff, finish, parse);
		};
		return (input, options, mode) => {
			if (input === missing) return missingExit;
			try {
				if (!Array.isArray(input)) return fail$1(new InvalidType(ast, input, options));
				if (!elements) {
					elements = ast.elements.map((ast) => ({
						ast,
						parser: compileField(ast)
					}));
					rest = ast.rest.map((ast) => ({
						ast,
						parser: compileField(ast)
					}));
					if (elementLen === 0 && rest.length === 1) itemRefinement = refinements.get(rest[0].parser);
				}
				return parse(input, options, mode);
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur) {
		const elements = mapOrSame(this.elements, recur);
		const rest = mapOrSame(this.rest, recur);
		return elements === this.elements && rest === this.rest ? this : new Arrays(this.isMutable, elements, rest, this.annotations, this.checks, void 0, this.context, this.encodingChecks);
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	getExpected() {
		return "array";
	}
};
function stepArray(s, item, exit, i) {
	if (exit._tag === "Failure") return wrapPropertyKeyIssue(s, i, exit);
	const value = isSameExit(exit) ? item : exit[args];
	if (value !== missing) {
		if (s.mode !== false) s.output[i] = value;
	} else {
		const p = s.getParser(s.tailThreshold, i);
		if (isOptional(p.ast)) return;
		return addIssue(s, i, new MissingKey(p.ast.context?.annotations));
	}
}
const parseArrayOptions = {
	onItem(s, item, i) {
		const value = i < s.len ? item : missing;
		return s.getParser(s.tailThreshold, i).parser(value, s.options, s.mode);
	},
	step: stepArray
};
const parseArray = /*#__PURE__*/ iterateEager()(parseArrayOptions);
const parseArrayConcurrent = /*#__PURE__*/ iterateConcurrent()(parseArrayOptions);
function completeTraversal(state, pending, finish, restart) {
	if (!pending) return finish(state);
	if (effectIsExit(pending)) return pending._tag === "Failure" ? pending : finish(state);
	return resumeTraversal(state, pending, finish, restart);
}
function resumeTraversal(state, pending, finish, restart) {
	let first = true;
	return suspend(() => {
		if (!first) return restart(state.input, state.options);
		first = false;
		return flatMap(pending, () => finish(state));
	});
}
const wrapPropertyKeyIssue = (s, key, exit) => {
	if (exit.cause.reasons.length === 0) return exit;
	const issue = getSchemaIssue(exit.cause);
	if (issue === void 0) return failCause(map(exit.cause, (issue) => new Composite(s.ast, [new Pointer([key], issue)], s.input, s.options)));
	return s.mode === false ? exit : addIssue(s, key, issue);
};
const addIssue = (s, key, cause) => {
	if (s.mode === false) return fail$2(cause);
	const issue = new Pointer([key], cause);
	if (s.options.errors !== "all") return fail$2(new Composite(s.ast, [issue], s.input, s.options));
	if (s.issues) s.issues.push(issue);
	else s.issues = [issue];
};
const FINITE_PATTERN = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[Ee][+-]?\\d+)?";
function getIndexSignatureKeys(input, parameter, options = defaultParseOptions) {
	if (parameter === string) return Object.keys(input);
	let stringKeys;
	let symbolKeys;
	function go(parameter) {
		switch (parameter._tag) {
			case "String":
			case "TemplateLiteral": return (stringKeys ??= Object.keys(input)).filter((k) => parameter.matchPart(k, options) !== void 0);
			case "Number": return (stringKeys ??= Object.keys(input)).filter((k) => parameter.matchKey(k, options) !== void 0);
			case "Symbol": return (symbolKeys ??= Object.getOwnPropertySymbols(input)).filter((k) => Object.prototype.propertyIsEnumerable.call(input, k) && parameter.matchKey(k, options) !== void 0);
			case "Union": return [...new Set(parameter.types.flatMap(go))];
			default: return [];
		}
	}
	return go(parameterFromPropertyKey(toEncoded(parameter)));
}
const PropertySignature = class {
	name;
	type;
	constructor(name, type) {
		this.name = name;
		this.type = type;
	}
};
function isIndexSignatureParameterSide(ast, encoded) {
	const side = encoded ? getLastEncoding(ast) : ast;
	switch (side._tag) {
		case "String":
		case "Number":
		case "Symbol":
		case "TemplateLiteral": return true;
		case "Union": return side.types.every((member) => isIndexSignatureParameterSide(member, encoded));
		default: return false;
	}
}
function isIndexSignatureParameter(ast) {
	return isIndexSignatureParameterSide(ast, false) && isIndexSignatureParameterSide(ast, true);
}
const IndexSignature = class {
	parameter;
	type;
	constructor(parameter, type) {
		if (!isIndexSignatureParameter(parameter)) throw new Error(`Invalid index signature parameter ${parameter._tag}`);
		this.parameter = parameter;
		this.type = type;
		if (isOptional(type) || type.encoding !== void 0 && isOptional(toEncoded(type))) throw new Error("Cannot use `Schema.optionalKey` or `Schema.optional` with index signatures. Index signatures already allow keys to be absent; use `Schema.UndefinedOr` to allow `undefined` values.");
	}
};
const Objects = class extends BaseNode {
	[TypeId$4] = TypeId$4;
	annotations;
	checks;
	encoding;
	context;
	_tag = "Objects";
	propertySignatures;
	indexSignatures;
	encodingChecks;
	constructor(propertySignatures, indexSignatures, annotations, checks, encoding, context, encodingChecks) {
		super();
		this.annotations = annotations;
		this.checks = checks;
		this.encoding = encoding;
		this.context = context;
		this.propertySignatures = propertySignatures;
		this.indexSignatures = indexSignatures;
		this.encodingChecks = encodingChecks;
	}
	getParser(compile, compileField = compile) {
		const ast = this;
		const hasProperties = ast.propertySignatures.length;
		const indexCount = ast.indexSignatures.length;
		if (!hasProperties && !indexCount) return fromRefinement(ast, isNotNullish);
		const stringRecord = !hasProperties && indexCount === 1 && ast.indexSignatures[0].parameter === string;
		let recordRefinement;
		let properties;
		let indexes;
		const compileMembers = () => {
			if (!properties) {
				const props = ast.propertySignatures.map((ps) => {
					const parser = compileField(ps.type);
					return {
						parser,
						refinement: refinements.get(parser),
						name: ps.name,
						type: ps.type,
						ownOnly: requiresOwnProperty(ps.name)
					};
				});
				indexes = indexCount ? ast.indexSignatures.map((is) => ({
					is,
					parserKey: compile(parameterFromPropertyKey(is.parameter)),
					parserValue: compileField(is.type)
				})) : void 0;
				if (stringRecord) recordRefinement = refinements.get(indexes[0].parserValue);
				properties = props;
			}
			return properties;
		};
		const makeState = (input, options, mode, out = {}) => ({
			ast,
			input,
			out,
			mode,
			issues: void 0,
			options,
			value: void 0
		});
		const makeObjectParser = () => {
			const expectedKeys = new Set(ast.propertySignatures.map((ps) => normalizeKey(ps.name)));
			const finishIndex = (s, key, outputKey, inputValue, exitValue) => {
				if (exitValue._tag === "Failure") return wrapPropertyKeyIssue(s, key, exitValue);
				const value = isSameExit(exitValue) ? inputValue : exitValue[args];
				if (s.mode !== false && outputKey !== missing && value !== missing) {
					if (hasProperties && (expectedKeys.has(key) || expectedKeys.has(normalizeKey(outputKey)))) return;
					assignProperty(s.out, outputKey, value);
				}
			};
			const resumeValue = (s, key, outputKey, inputValue, result) => flatMap(exit(result), (exit) => finishIndex(s, key, outputKey, inputValue, exit) ?? void_);
			const parseIndex = (s, key, index, parsedKey) => {
				let outputKey = key;
				if (index.is.parameter !== string) {
					parsedKey ??= index.parserKey(key, s.options);
					if (!effectIsExit(parsedKey)) return flatMap(exit(parsedKey), parseIndex.bind(null, s, key, index));
					if (parsedKey._tag === "Failure") return wrapPropertyKeyIssue(s, key, parsedKey) ?? void_;
					if (!isSameExit(parsedKey)) outputKey = parsedKey[args];
				}
				const inputValue = s.input[key];
				const result = index.parserValue(inputValue, s.options, s.mode);
				return effectIsExit(result) ? finishIndex(s, key, outputKey, inputValue, result) ?? void_ : resumeValue(s, key, outputKey, inputValue, result);
			};
			const parseValues = iterateEager()({
				onItem(s, key) {
					s.value = s.input[key];
					return indexes[0].parserValue(s.value, s.options, s.mode);
				},
				step: (s, key, exit) => finishIndex(s, key, key, s.value, exit)
			});
			const keysFor = (s, index, i) => s.indexKeys?.[i] ?? getIndexSignatureKeys(s.input, index.is.parameter, s.options);
			const concurrent = iterateConcurrent()({
				onItem: (s, [key, index]) => parseIndex(s, key, index),
				step: (_s, _item, exit) => exit._tag === "Failure" ? exit : void 0
			});
			const parseIndexes = (s, concurrency, i = 0, keys, j = 0) => {
				if (!indexes) return;
				if (concurrency === 1) {
					if (stringRecord) return parseValues(s, keysFor(s, indexes[0], 0));
					for (; i < indexCount; i++) {
						const index = indexes[i];
						keys ??= keysFor(s, index, i);
						for (; j < keys.length; j++) {
							const result = parseIndex(s, keys[j], index);
							if (result !== void_) return flatMapEager(result, () => parseIndexes(s, 1, i, keys, j + 1) ?? void_);
						}
						keys = void 0;
						j = 0;
					}
					return;
				}
				const pairs = [];
				for (let i = 0; i < indexCount; i++) {
					const index = indexes[i];
					for (const key of keysFor(s, index, i)) pairs.push([key, index]);
				}
				return concurrent(s, pairs, { concurrency });
			};
			const finish = (s) => s.issues ? fail$1(new Composite(ast, s.issues, s.input, s.options)) : s.mode === false ? void_ : succeed(s.out);
			const parse = (input, options, mode) => {
				if (input === missing) return missingExit;
				try {
					if (!isObject(input)) return fail$1(new InvalidType(ast, input, options));
					const props = compileMembers();
					const state = makeState(input, options, mode);
					if (options.onExcessProperty === "error") {
						const coveredKeys = indexCount ? new Set(expectedKeys) : expectedKeys;
						if (indexCount) state.indexKeys = ast.indexSignatures.map((index) => {
							const keys = getIndexSignatureKeys(input, index.parameter, options);
							for (const key of keys) coveredKeys.add(key);
							return keys;
						});
						for (const key of ownEnumerableKeys(input)) if (!coveredKeys.has(key)) {
							const unexpected = new UnexpectedKey(ast, input[key], options);
							const failure = addIssue(state, key, unexpected);
							if (failure) return failure;
						}
					} else if (recordRefinement) {
						const keys = Object.keys(input);
						for (let i = 0; i < keys.length; i++) {
							const key = keys[i];
							const value = input[key];
							if (value === missing) continue;
							if (recordRefinement(value)) {
								if (mode !== false) assignProperty(state.out, key, value);
							} else {
								const failure = invalidProperty(state, key, value, indexes[0].is.type);
								if (failure) return failure;
							}
						}
						return finish(state);
					}
					const concurrency = resolveConcurrency(options.concurrency);
					const fields = hasProperties ? concurrency === 1 ? parseProperties(state, props) : parsePropertiesConcurrent(state, props, { concurrency }) : void 0;
					return completeTraversal(state, fields && indexCount ? flatMapEager(fields, () => parseIndexes(state, concurrency) ?? void_) : fields ?? parseIndexes(state, concurrency), finish, parse);
				} catch (error) {
					return die(error);
				}
			};
			return parse;
		};
		if (indexCount) return makeObjectParser();
		let fallback;
		const resume = (snapshot, index, pending) => {
			const property = properties[index];
			return flatMap(exit(pending), (exit) => {
				const state = {
					...snapshot,
					out: { ...snapshot.out }
				};
				const terminal = stepProperty(state, property, exit);
				if (terminal) return terminal;
				const done = () => succeed(state.out);
				const eff = parseProperties(state, properties, index + 1);
				return eff ? flatMapEager(eff, done) : done();
			});
		};
		return (input, options, mode) => {
			if (input === missing) return missingExit;
			if (options.errors === "all" || options.onExcessProperty !== void 0 || isConcurrent(options)) return (fallback ??= makeObjectParser())(input, options);
			if (!isObject(input)) return fail$1(new InvalidType(ast, input, options));
			const props = compileMembers();
			const record = input;
			const out = mode === false ? void 0 : {};
			try {
				for (let index = 0; index < props.length; index++) {
					const property = props[index];
					const name = property.name;
					const hasKey = property.ownOnly ? Object.hasOwn(record, name) : name in record;
					if (!hasKey && mode !== void 0 && isOptional(property.type) && !property.type.encoding && !isSuspend(property.type) && (!out || !(name in out))) continue;
					let value = hasKey ? record[name] : missing;
					if (property.refinement && value !== missing) {
						if (!property.refinement(value)) return invalidProperty(makeState(record, options, mode, out), name, value, property.type);
					} else {
						const exit = property.parser(value, options, mode);
						if (!effectIsExit(exit)) return resume(makeState(record, options, mode, out), index, exit);
						if (!isSameExit(exit)) {
							if (exit._tag === "Success") value = exit[args];
							if (exit._tag === "Failure" || value === missing) {
								const terminal = stepProperty(makeState(record, options, mode, out), property, exit);
								if (terminal) return terminal;
								continue;
							}
						} else if (!hasKey) continue;
					}
					if (out) assignProperty(out, name, value);
				}
				return out ? succeed(out) : void_;
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur, recurParameter = recur) {
		const props = mapOrSame(this.propertySignatures, (ps) => {
			const t = recur(ps.type);
			return t === ps.type ? ps : new PropertySignature(ps.name, t);
		});
		const indexes = mapOrSame(this.indexSignatures, (is) => {
			const p = recurParameter(is.parameter);
			const t = recur(is.type);
			return p === is.parameter && t === is.type ? is : new IndexSignature(p, t);
		});
		return props === this.propertySignatures && indexes === this.indexSignatures ? this : copy(this, {
			propertySignatures: props,
			indexSignatures: indexes,
			encoding: void 0
		});
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	getExpected() {
		if (this.propertySignatures.length === 0 && this.indexSignatures.length === 0) return "object | array";
		return "object";
	}
};
function normalizeKey(key) {
	return typeof key === "number" ? globalThis.String(key) : key;
}
function isConcurrent(options) {
	return options.concurrency !== void 0 && resolveConcurrency(options.concurrency) !== 1;
}
function invalidProperty(s, key, value, type) {
	return addIssue(s, key, new InvalidType(type, value, s.options));
}
function stepProperty(s, p, exit) {
	if (exit._tag === "Failure") return wrapPropertyKeyIssue(s, p.name, exit);
	if (isSameExit(exit)) return;
	const value = exit[args];
	if (value !== missing) {
		assignProperty(s.out, p.name, value);
		return;
	}
	delete s.out[p.name];
	if (!isOptional(p.type)) return addIssue(s, p.name, new MissingKey(p.type.context?.annotations));
}
const parsePropertiesOptions = {
	onItem(s, p) {
		if (!(p.ownOnly ? Object.hasOwn(s.input, p.name) : p.name in s.input)) return p.parser(missing, s.options);
		const value = s.input[p.name];
		assignProperty(s.out, p.name, value);
		return p.parser(value, s.options);
	},
	step: stepProperty
};
const parseProperties = /*#__PURE__*/ iterateEager()(parsePropertiesOptions);
const parsePropertiesConcurrent = /*#__PURE__*/ iterateConcurrent()(parsePropertiesOptions);
function combineChecks(a, b) {
	if (!a) return b;
	if (!b) return a;
	return [...a, ...b];
}
const emptyChildren = [];
function struct(fields, checks, annotations) {
	return new Objects(ownEnumerableKeys(fields).map((key) => {
		return new PropertySignature(key, fields[key].ast);
	}), emptyChildren, annotations, checks);
}
function getAST(self) {
	return self.ast;
}
function tuple(elements, checks) {
	return new Arrays(false, elements.map(getAST), emptyChildren, void 0, checks);
}
function union(members, options, checks) {
	return new Union$1(members.map(getAST), options, void 0, checks);
}
const toCandidate = /*#__PURE__*/ memoizeIdempotent((ast) => {
	while (true) {
		if (isSuspend(ast)) return unknown;
		const encoding = ast.encoding;
		if (!encoding) return ast.recur?.(toCandidate, identity) ?? ast;
		if (encoding.some((link) => link.transformation._tag === "Middleware" && link.transformation.decode !== identity)) return unknown;
		ast = encoding[encoding.length - 1].to;
	}
});
function getCandidateTypes(ast) {
	switch (ast._tag) {
		case "Null": return ["null"];
		case "Undefined": return ["undefined"];
		case "String":
		case "TemplateLiteral": return ["string"];
		case "Number": return ["number"];
		case "Boolean": return ["boolean"];
		case "Symbol":
		case "UniqueSymbol": return ["symbol"];
		case "BigInt": return ["bigint"];
		case "Arrays": return ["array"];
		case "ObjectKeyword": return [
			"object",
			"array",
			"function"
		];
		case "Objects": return ast.propertySignatures.length || ast.indexSignatures.length ? ["object"] : [
			"string",
			"number",
			"boolean",
			"symbol",
			"bigint",
			"object",
			"array",
			"function"
		];
		case "Enum": return Array.from(new Set(ast.enums.map(([, v]) => typeof v)));
		case "Literal": return [typeof ast.literal];
		case "Union": return Array.from(new Set(ast.types.flatMap(getCandidateTypes)));
		default: return [
			"null",
			"undefined",
			"string",
			"number",
			"boolean",
			"symbol",
			"bigint",
			"object",
			"array",
			"function"
		];
	}
}
function appendSentinel(out, key, type) {
	if (isOptional(type)) return;
	if (isLiteral(type)) out.push({
		key,
		literal: type.literal
	});
	else if (isUniqueSymbol(type)) out.push({
		key,
		literal: type.symbol
	});
}
function collectSentinels(ast) {
	switch (ast._tag) {
		default: return [];
		case "Declaration": {
			const s = ast.annotations?.[SENTINELS_ANNOTATION_KEY];
			return Array.isArray(s) ? s : [];
		}
		case "Objects": {
			const out = [];
			ast.propertySignatures.forEach((ps) => appendSentinel(out, ps.name, ps.type));
			return out;
		}
		case "Arrays": {
			const out = [];
			ast.elements.forEach((element, i) => appendSentinel(out, i, element));
			return out;
		}
		case "Union": {
			if (ast.types.length === 0) return [];
			const members = ast.types.map((type) => collectSentinels(toCandidate(type)));
			return members[0].filter((s) => members.every((sentinels) => sentinels.some((o) => o.key === s.key && o.literal === s.literal)));
		}
		case "Suspend": return collectSentinels(ast.thunk());
	}
}
const candidateIndexCache = /*#__PURE__*/ new WeakMap();
const emptyCandidates = /*#__PURE__*/ Object.freeze([]);
function mergeCandidates(matches, fallback) {
	const out = [];
	let j = 0;
	for (const i of matches) {
		while (j < fallback.length && fallback[j] < i) out.push(fallback[j++]);
		out.push(i);
	}
	while (j < fallback.length) out.push(fallback[j++]);
	return out;
}
const getRuntimeType = (input) => input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
const objectPrototypeKeys = /*#__PURE__*/ new Set(Reflect.ownKeys(Object.prototype)).add("__proto__");
const requiresOwnProperty = (key) => objectPrototypeKeys.has(normalizeKey(key));
const hasPropertySignature = (input, key) => Object.hasOwn(input, key) || key in input && !requiresOwnProperty(key);
function matchSentinel(input, key, byValue, isConstructor) {
	if (!hasPropertySignature(input, key)) return;
	const value = input[key];
	if (!isConstructor || value !== void 0) return byValue.get(value) ?? null;
}
function getCandidateIndex(types) {
	let index = candidateIndexCache.get(types);
	if (index) return index;
	let bySentinel;
	let sentinelCandidateCount = 0;
	let otherwise;
	let literalCandidates;
	let onlyLiterals = true;
	const literalOf = [];
	for (let i = 0; i < types.length; i++) {
		const a = types[i];
		const encoded = toCandidate(a);
		if (isNever(encoded)) continue;
		if (isLiteral(encoded) || isUniqueSymbol(encoded)) {
			literalCandidates ??= /* @__PURE__ */ new Map();
			const literal = isLiteral(encoded) ? encoded.literal : encoded.symbol;
			literalOf[i] = literal;
			let arr = literalCandidates.get(literal);
			if (!arr) literalCandidates.set(literal, arr = []);
			arr.push(i);
		} else onlyLiterals = false;
		const sentinels = collectSentinels(encoded);
		if (sentinels.length) {
			bySentinel ??= /* @__PURE__ */ new Map();
			sentinelCandidateCount++;
			for (const { key, literal } of sentinels) {
				let entry = bySentinel.get(key);
				if (!entry) bySentinel.set(key, entry = [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Set()]);
				entry[1].add(i);
				let indexes = entry[0].get(literal);
				if (!indexes) entry[0].set(literal, indexes = /* @__PURE__ */ new Set());
				indexes.add(i);
			}
		} else {
			otherwise ??= {};
			const candidateTypes = getCandidateTypes(encoded);
			for (const t of candidateTypes) (otherwise[t] ??= []).push(i);
		}
	}
	const fallbacks = {};
	const getFallback = (type) => fallbacks[type] ??= Object.freeze(otherwise?.[type] ?? emptyCandidates);
	if (onlyLiterals && literalCandidates) {
		literalCandidates.forEach(Object.freeze);
		index = (input) => literalCandidates.get(input) ?? emptyCandidates;
	} else if (bySentinel?.size === 1 && !otherwise) {
		const [key, [byValue]] = bySentinel.entries().next().value;
		const candidates = /* @__PURE__ */ new Map();
		for (const [literal, indexes] of byValue) candidates.set(literal, Object.freeze(Array.from(indexes)));
		const all = Object.freeze(types.map((_, i) => i));
		index = (input, isConstructor) => {
			if (!isObjectKeyword(input)) return emptyCandidates;
			const match = matchSentinel(input, key, candidates, isConstructor);
			return match === void 0 && isConstructor ? all : match ?? emptyCandidates;
		};
	} else if (bySentinel) {
		let commonSentinel;
		for (const entry of bySentinel) if ((!commonSentinel || entry[1][0].size > commonSentinel[1][0].size) && entry[1][1].size === sentinelCandidateCount) commonSentinel = entry;
		index = (input, isConstructor) => {
			const runtimeType = getRuntimeType(input);
			if (!isObjectKeyword(input)) return getFallback(runtimeType);
			let direct;
			let directKey;
			if (commonSentinel) {
				const [key, [byValue]] = commonSentinel;
				const match = matchSentinel(input, key, byValue, isConstructor);
				if (match === null) return getFallback(runtimeType);
				if (match) {
					if (bySentinel.size === 1) return mergeCandidates(match, otherwise?.[runtimeType] ?? emptyCandidates);
					direct = match;
					directKey = key;
				}
			}
			const selected = new Set(direct ?? otherwise?.[runtimeType]);
			if (!direct) for (const [key, [byValue, all]] of bySentinel) {
				const match = matchSentinel(input, key, byValue, isConstructor);
				if (match) for (const i of match) selected.add(i);
				else if (match === void 0 && isConstructor) for (const i of all) selected.add(i);
			}
			for (const [key, [byValue, all]] of bySentinel) {
				if (key === directKey) continue;
				const match = matchSentinel(input, key, byValue, isConstructor);
				if (match !== void 0) {
					for (const i of selected) if (all.has(i) && !match?.has(i)) selected.delete(i);
				}
			}
			if (direct) return mergeCandidates(selected, otherwise?.[runtimeType] ?? emptyCandidates);
			return Array.from(selected).sort((a, b) => a - b);
		};
	} else {
		if (literalCandidates && otherwise) for (const type of Object.keys(otherwise)) otherwise[type] = otherwise[type].filter((i) => literalOf[i] === void 0);
		index = (input) => {
			const fallback = getFallback(getRuntimeType(input));
			const matches = literalCandidates?.get(input);
			return matches ? mergeCandidates(matches, fallback) : fallback;
		};
	}
	candidateIndexCache.set(types, index);
	return index;
}
const Union$1 = class extends BaseNode {
	[TypeId$4] = TypeId$4;
	annotations;
	checks;
	encoding;
	context;
	_tag = "Union";
	types;
	options;
	encodingChecks;
	constructor(types, options, annotations, checks, encoding, context, encodingChecks) {
		super();
		this.annotations = annotations;
		this.checks = checks;
		this.encoding = encoding;
		this.context = context;
		this.types = types;
		this.options = options;
		this.encodingChecks = encodingChecks;
	}
	getParser(compile, compileField) {
		const ast = this;
		const isConstructor = compileField !== void 0;
		const parsers = [];
		const parser = (i) => parsers[i] ??= compile(ast.types[i]);
		let index;
		return (input, options) => {
			if (input === missing) return missingExit;
			const candidates = (index ??= getCandidateIndex(ast.types))(input, isConstructor);
			if (candidates.length === 0) return fail$1(new AnyOf(ast, [], input, options));
			if (candidates.length === 1) {
				const result = parser(candidates[0])(input, options);
				if (result._tag === "Success") return result;
				return effectIsExit(result) ? failSingleUnionCandidate(ast, result.cause, input, options) : catchSingleUnionCandidate(ast, result, input, options);
			}
			return parseUnionCandidates(ast, parser, candidates, input, options);
		};
	}
	recur(recur) {
		const types = mapOrSame(this.types, recur);
		return types === this.types ? this : copy(this, {
			types,
			encoding: void 0
		});
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	matchPart(s, options) {
		for (const type of this.types) {
			const out = type.matchPart(s, options);
			if (out !== void 0) return out;
		}
	}
	getExpected(getExpected) {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		if (this.types.length === 0) return "never";
		const types = this.types.map((type) => {
			const encoded = toEncoded(type);
			switch (encoded._tag) {
				case "Arrays": {
					const literals = encoded.elements.filter(isLiteral);
					if (literals.length > 0) return `${formatIsMutable(encoded.isMutable)}[ ${literals.map((e) => getExpected(e) + formatIsOptional(e.context?.isOptional)).join(", ")}, ... ]`;
					break;
				}
				case "Objects": {
					const literals = encoded.propertySignatures.filter((ps) => isLiteral(ps.type));
					if (literals.length > 0) return `{ ${literals.map((ps) => `${formatIsMutable(ps.type.context?.isMutable)}${formatPropertyKey(ps.name)}${formatIsOptional(ps.type.context?.isOptional)}: ${getExpected(ps.type)}`).join(", ")}, ... }`;
					break;
				}
			}
			return getExpected(encoded);
		});
		return Array.from(new Set(types)).join(" | ");
	}
};
function failSingleUnionCandidate(ast, cause, input, options) {
	const issue = getSchemaIssue(cause);
	if (!issue) return failCause(cause);
	return fail$2(new AnyOf(ast, [issue], input, options));
}
function catchSingleUnionCandidate(ast, result, input, options) {
	return catchCause(result, (cause) => failSingleUnionCandidate(ast, cause, input, options));
}
function parseUnionCandidates(ast, parser, candidates, input, options) {
	const state = {
		ast,
		parser,
		input,
		out: void 0,
		successes: ast.options?.mode === "oneOf" ? [] : void 0,
		issues: void 0,
		options
	};
	const eff = parseUnion(state, candidates);
	if (!eff) return state.out ?? finishUnion(state);
	return completeTraversal(state, eff, finishUnion, parseUnionCandidates.bind(null, ast, parser, candidates));
}
function finishUnion(state) {
	if (state.out) return isSameExit(state.out) ? succeed$1(state.input) : state.out;
	return fail$1(new AnyOf(state.ast, state.issues ?? [], state.input, state.options));
}
const parseUnion = /*#__PURE__*/ iterateEager()({
	onItem(s, i) {
		return s.parser(i)(s.input, s.options);
	},
	step(s, i, exit) {
		if (exit._tag === "Failure") {
			const issue = getSchemaIssue(exit.cause);
			if (issue === void 0) return exit;
			if (s.issues) s.issues.push(issue);
			else s.issues = [issue];
		} else {
			if (s.out && s.successes) {
				s.successes.push(s.ast.types[i]);
				return fail$2(new OneOf(s.ast, s.successes, s.input, s.options));
			}
			s.out = exit;
			if (s.successes) s.successes.push(s.ast.types[i]);
			else return void_;
		}
	}
});
const nonFiniteLiterals = /*#__PURE__*/ new Union$1([
	/*#__PURE__*/ new Literal$1("Infinity"),
	/*#__PURE__*/ new Literal$1("-Infinity"),
	/*#__PURE__*/ new Literal$1("NaN")
]);
function formatIsMutable(isMutable) {
	return isMutable ? "" : "readonly ";
}
function formatIsOptional(isOptional) {
	return isOptional ? "?" : "";
}
function memoizeThunk(thunk) {
	let ast;
	return () => ast ??= thunk();
}
const Filter = class extends Class$2 {
	_tag = "Filter";
	run;
	annotations;
	aborted;
	constructor(run, annotations = void 0, aborted = false) {
		super();
		this.run = run;
		this.annotations = annotations;
		this.aborted = aborted;
	}
	annotate(annotations) {
		return new Filter(this.run, {
			...this.annotations,
			...annotations
		}, this.aborted);
	}
	abort() {
		return new Filter(this.run, this.annotations, true);
	}
	and(other, annotations) {
		return new FilterGroup([this, other], annotations);
	}
};
const FilterGroup = class extends Class$2 {
	_tag = "FilterGroup";
	checks;
	annotations;
	constructor(checks, annotations = void 0) {
		super();
		this.checks = checks;
		this.annotations = annotations;
	}
	annotate(annotations) {
		return new FilterGroup(this.checks, {
			...this.annotations,
			...annotations
		});
	}
	and(other, annotations) {
		return new FilterGroup([this, other], annotations);
	}
};
function isFinite(annotations) {
	return new Filter((n, _, options) => fromBoolean(globalThis.Number.isFinite(n), n, options), {
		expected: "a finite number",
		representation: {
			id: "effect/schema/isFinite",
			payload: null
		},
		toJsonSchema: () => ({ type: "number" }),
		arbitraryConstraint: { number: "finite" },
		...annotations
	});
}
const numberToJson = /*#__PURE__*/ new Link(/*#__PURE__*/ new Union$1([/* @__PURE__ */ appendChecks(number, [/*#__PURE__*/ isFinite()]), nonFiniteLiterals]), /*#__PURE__*/ new Transformation(/*#__PURE__*/ Number$3(), /*#__PURE__*/ transform$1((n) => globalThis.Number.isFinite(n) ? n : globalThis.String(n))));
function isPattern(regExp, annotations) {
	const copy = new globalThis.RegExp(regExp);
	const payload = {
		source: copy.source,
		flags: copy.flags
	};
	return new Filter((s, _, options) => {
		copy.lastIndex = 0;
		return fromBoolean(copy.test(s), s, options);
	}, {
		expected: `a string matching the RegExp ${payload.source}`,
		representation: {
			id: "effect/schema/isPattern",
			payload
		},
		toJsonSchema: () => [{}, true],
		arbitraryConstraint: { patterns: [payload] },
		...annotations
	});
}
const bodyOwners = /*#__PURE__*/ new WeakMap();
function copy(ast, changes) {
	return Object.assign(Object.create(Object.getPrototypeOf(ast)), ast, changes);
}
function copyBody(ast, changes) {
	const out = copy(ast, changes);
	bodyOwners.set(out, getContextOwner(ast));
	return out;
}
function getContextOwner(ast) {
	const existing = bodyOwners.get(ast);
	if (existing !== void 0) return existing;
	if (ast.encoding === void 0) return ast;
	const owner = copy(ast, { encoding: void 0 });
	bodyOwners.set(ast, owner);
	return owner;
}
function replaceEncoding(ast, encoding) {
	return ast.encoding === encoding ? ast : copyBody(ast, { encoding });
}
function replaceContext(ast, context) {
	if (ast.context === context) return ast;
	const owner = getContextOwner(ast);
	if (owner.context === context && owner.encoding === ast.encoding) return owner;
	return copyBody(ast, { context });
}
function getLastEncoding(ast) {
	return ast.encoding ? getLastEncoding(ast.encoding[ast.encoding.length - 1].to) : ast;
}
function annotate(ast, annotations) {
	if (ast.checks) return replaceChecks(ast, mapLast(ast.checks, (check) => check.annotate(annotations)));
	return copy(ast, { annotations: {
		...ast.annotations,
		...annotations
	} });
}
function replaceChecks(ast, checks) {
	if (ast._tag === "Suspend" && checks) throw new Error("Cannot add checks to Suspend");
	if (ast.checks === checks) return ast;
	return copy(ast, { checks });
}
function appendChecks(ast, checks) {
	return replaceChecks(ast, combineChecks(ast.checks, checks));
}
function mapLink(link, f) {
	const to = f(link.to);
	return to === link.to ? link : new Link(to, link.transformation);
}
function mapLast(items, f) {
	const last = items[items.length - 1];
	const out = f(last);
	if (last === out) return items;
	const copy = [...items];
	copy[copy.length - 1] = out;
	return copy;
}
function updateLastLink(encoding, f) {
	return mapLast(encoding, (link) => mapLink(link, f));
}
function applyToSelfOrLastLinkEncodingIdempotent(f, options) {
	function out(ast) {
		if (ast.encoding) {
			const last = ast.encoding[ast.encoding.length - 1];
			return options?.stopAt?.(last) ? ast : replaceEncoding(ast, updateLastLink(ast.encoding, out));
		}
		return f(ast);
	}
	return memoizeIdempotent(out);
}
function appendTransformation(from, transformation, to) {
	const link = new Link(from, transformation);
	return replaceEncoding(to, to.encoding ? [...to.encoding, link] : [link]);
}
function mapOrSame(as, f) {
	let out;
	for (let i = 0; i < as.length; i++) {
		const a = as[i];
		const fa = f(a);
		if (out) out[i] = fa;
		else if (fa !== a) {
			out = new Array(as.length);
			for (let j = 0; j < i; j++) out[j] = as[j];
			out[i] = fa;
		}
	}
	return out ?? as;
}
function updateContext(ast, flag, encoding = ast.encoding, constructorDefault = ast.context?.constructorDefault, annotations = ast.context?.annotations) {
	const previous = ast.context;
	return copyBody(ast, {
		context: new Context(flag === "isOptional" || !!previous?.isOptional, flag === "isMutable" || !!previous?.isMutable, constructorDefault, annotations),
		encoding
	});
}
function annotateKey(ast, annotations) {
	return updateContext(ast, void 0, void 0, void 0, ast.context ? {
		...ast.context.annotations,
		...annotations
	} : annotations);
}
function tag$1(inner) {
	const context = new Context(false, false, succeed$1(inner.literal));
	const out = new Literal$1(inner.literal, void 0, void 0, void 0, context);
	bodyOwners.set(out, inner);
	return out;
}
function decodeTo$1(from, to, transformation) {
	return appendTransformation(from, transformation, to);
}
function isOptional(ast) {
	return ast.context?.isOptional ?? false;
}
function isStructuralCheck(check) {
	return check.annotations?.["~structural"] === true || check._tag === "FilterGroup" && check.checks.every(isStructuralCheck);
}
function extractStructuralChecks(checks) {
	function extract(check) {
		if (isStructuralCheck(check)) return [check];
		return check._tag === "FilterGroup" ? check.checks.flatMap(extract) : [];
	}
	const out = checks.flatMap(extract);
	return isArrayNonEmpty(out) ? out : void 0;
}
function everyNode(root, predicate, proven) {
	const nodes = /* @__PURE__ */ new Set([root]);
	for (const ast of nodes) {
		if (proven?.has(ast)) continue;
		if (!predicate(ast)) return false;
		if (!isSuspend(ast) && "recur" in ast) ast.recur(visit);
	}
	if (proven) for (const ast of nodes) proven.add(ast);
	return true;
	function visit(child) {
		nodes.add(child);
		return child;
	}
}
const preservesShape = /*#__PURE__*/ new WeakSet();
function projectChecks(ast, checks) {
	const structural = isArrays(ast) || isObjects(ast) || isDeclaration(ast) && ast.typeParameters.length > 0;
	if (structural && checks.every(isStructuralCheck) || everyNode(ast, (node) => !node.encoding && !isSuspend(node), preservesShape)) return checks;
	if (structural) return extractStructuralChecks(checks);
}
function hasDirectionalParser(ast) {
	return isDeclaration(ast) && ast.encodingRun !== void 0 && ast.encodingRun !== ast.run;
}
function canReuse(root, edge) {
	function same(ast) {
		if (isSuspend(ast)) return ast.thunk === edge;
		return !hasDirectionalParser(ast) && !("encodingChecks" in ast && ast.checks && projectChecks(ast, ast.checks) !== ast.checks);
	}
	return everyNode(root, same);
}
const types = /*#__PURE__*/ new WeakMap();
const reversed = /*#__PURE__*/ new WeakMap();
const encoded = /*#__PURE__*/ new WeakSet();
const reprojected = /*#__PURE__*/ new WeakSet();
const flippedFrom = /*#__PURE__*/ new WeakMap();
const flippedThunks = /*#__PURE__*/ new WeakMap();
const toType = (ast) => flippedFrom.has(ast) ? toFlippedType(ast) : stripEncoding(ast);
const toFlippedType = /*#__PURE__*/ memoize((ast) => {
	const source = flippedFrom.get(ast);
	if (source && encoded.has(source)) return source;
	const out = stripEncoding(ast);
	if (source) encoded.add(out);
	return out;
});
function stripEncoding(ast) {
	const cached = types.get(ast);
	if (cached) return cached;
	const source = flippedFrom.get(ast);
	const wasProjected = source && types.get(source) === source;
	const out = source && reversed.get(source) || projectType(ast);
	if (wasProjected) reversed.set(source, out);
	types.set(ast, out);
	if (out !== ast) types.set(out, out);
	return out;
}
function projectOwner(ast, project) {
	const owner = getContextOwner(ast);
	if (owner !== ast) {
		const out = project(owner);
		return out === owner && !ast.encoding ? ast : replaceContext(out, ast.context);
	}
}
function projectType(ast) {
	const owned = projectOwner(ast, stripEncoding);
	if (owned) return owned;
	if (isSuspend(ast)) return flippedThunks.get(ast.thunk)?.project(ast) ?? ast.recur(stripEncoding);
	const type = "recur" in ast ? ast.recur(stripEncoding) : ast;
	if ("encodingChecks" in type && type.encodingChecks) return copy(type, {
		encodingChecks: void 0,
		checks: combineChecks(projectChecks(ast, type.encodingChecks), type.checks)
	});
	return type === ast && hasDirectionalParser(type) && flippedFrom.has(ast) ? copy(type, {}) : type;
}
const toEncoded = (ast) => toType(flip(ast));
function flipEncoding(ast, encoding) {
	let from = replaceEncoding(ast, void 0);
	const reversed = encoding.map((link) => {
		const out = new Link(flip(from), link.transformation.flip());
		from = link.to;
		return out;
	}).reverse();
	const to = flip(from);
	return replaceEncoding(to, to.encoding ? [...to.encoding, ...reversed] : reversed);
}
const flip = /*#__PURE__*/ memoize((ast) => {
	const out = flipAST(ast);
	if (out !== ast) flippedFrom.set(out, ast);
	return out;
});
function flipAST(ast) {
	if (ast.encoding) return flipEncoding(ast, ast.encoding);
	const owned = projectOwner(ast, flip);
	if (owned) return owned;
	if (isSuspend(ast)) {
		const previous = flippedThunks.get(ast.thunk);
		if (previous) return copy(ast, { thunk: previous.source.thunk });
		const flipped = ast.recur(flip);
		flippedThunks.set(flipped.thunk, {
			source: ast,
			project(node) {
				const thunk = memoizeThunk(() => reverseBody(ast.thunk(), thunk));
				return copy(node, { thunk });
			}
		});
		return flipped;
	}
	return "flip" in ast ? ast.flip(flip) : ast;
}
function reverseBody(body, edge) {
	if (types.get(body) !== body) return stripEncoding(flip(body));
	const existing = reversed.get(body);
	if (existing) return existing;
	if (canReuse(body, edge)) {
		reversed.set(body, body);
		return body;
	}
	const out = stripEncoding(flip(body));
	if (reprojected.has(body) && !reversed.has(out)) reversed.set(out, body);
	reprojected.add(out);
	return out;
}
const refinements = /*#__PURE__*/ new WeakMap();
function fromRefinement(ast, refinement) {
	const parser = (input, options) => {
		if (input === missing) return missingExit;
		if (refinement(input)) return sameExit;
		return fail$1(new InvalidType(ast, input, options));
	};
	refinements.set(parser, refinement);
	return parser;
}
const templateNumberPrefix = /*#__PURE__*/ new globalThis.RegExp(FINITE_PATTERN, "y");
const parameterFromPropertyKey = /*#__PURE__*/ applyToSelfOrLastLinkEncodingIdempotent((ast) => {
	switch (ast._tag) {
		default: return ast;
		case "Number": return ast.toCodecStringTree();
		case "Union": return ast.recur(parameterFromPropertyKey);
	}
});
const isStringFiniteRegExp = /*#__PURE__*/ new globalThis.RegExp(`^${FINITE_PATTERN}$`);
const isStringNumberRegExp = /*#__PURE__*/ new globalThis.RegExp(`^(?:${FINITE_PATTERN}|Infinity|-Infinity|NaN)$`);
function isStringFinite(annotations) {
	return isPattern(isStringFiniteRegExp, {
		expected: "a string representing a finite number",
		representation: {
			id: "effect/schema/isStringFinite",
			payload: null
		},
		toJsonSchema: () => ({ pattern: isStringFiniteRegExp.source }),
		...annotations
	});
}
const finiteString = /*#__PURE__*/ appendChecks(string, [/*#__PURE__*/ isStringFinite()]);
const finiteToString = /*#__PURE__*/ new Link(finiteString, numberFromString);
const numberToString = /*#__PURE__*/ new Link(/*#__PURE__*/ new Union$1([finiteString, nonFiniteLiterals]), numberFromString);
function collectIssues(checks, value, issues, ast, options) {
	for (let i = 0; i < checks.length; i++) {
		const check = checks[i];
		if (check._tag === "FilterGroup") {
			issues = collectIssues(check.checks, value, issues, ast, options);
			if (issues && (options.errors !== "all" || issues[issues.length - 1].filter.aborted)) return issues;
		} else {
			const issue = check.run(value, ast, options);
			if (issue) {
				const filter = new Filter$1(check, issue, value, options);
				if (issues) issues.push(filter);
				else issues = [filter];
				if (options.errors !== "all" || check.aborted) return issues;
			}
		}
	}
	return issues;
}
function getConstructorDescriptor(ast) {
	if (!isDeclaration(ast)) return void 0;
	const getDescriptor = ast.annotations?.[CONSTRUCTOR_ANNOTATION_KEY];
	return isFunction(getDescriptor) ? getDescriptor(ast.typeParameters) : void 0;
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/schema/interpreter.js
const passthrough = (result, current) => isSameExit(result) ? succeed(current) : result;
function fromGetter(apply) {
	return (result, current, options) => {
		try {
			if (isSameExit(result)) return apply(current, options);
			if (effectIsExit(result)) return result._tag === "Failure" ? result : apply(result.value, options);
			return flatMap(result, (value) => apply(value, options));
		} catch (error) {
			return die(error);
		}
	};
}
function compileTransformation({ transformation }) {
	if (transformation._tag === "Middleware") return (result, current, options) => {
		try {
			const wrapped = isSameExit(result) ? succeed(toOption(current)) : mapEager(result, toOption);
			return fromOptionalEffect(transformation.decode(wrapped, options));
		} catch (error) {
			return die(error);
		}
	};
	const getter = transformation.decode;
	switch (getter._tag) {
		case "Passthrough": return passthrough;
		case "Transform": return fromGetter((value) => value === missing ? missingExit : succeed(getter.transform(value)));
		case "TransformOptional": return fromGetter((value) => fromOptionExit(getter.transform(toOption(value))));
		case "TransformEffect": return fromGetter((value, options) => value === missing ? missingExit : getter.transform(value, options));
		case "TransformOptionalEffect": return fromGetter((value, options) => fromOptionalEffect(getter.transform(toOption(value), options)));
	}
}
const fromOptionalEffect = (effect) => flatMapEager(effect, fromOptionExit);
const wrapEncoding = (ast, input, options, effect, mode) => (mode || mapError)(effect, (issue) => new Encoding(ast, issue, input, options));
function makeConstructorParser(descriptor, compile) {
	const transform = compileTransformation(descriptor.link);
	let sourceParser;
	return (input, options) => {
		if (input === missing) return missingExit;
		if (descriptor.isConstructed(input)) return sameExit;
		const result = (sourceParser ??= compile(descriptor.link.to))(input, options);
		return transform(result, input, options);
	};
}
function parsePending(result, parser, options) {
	return flatMapEager(result, (value) => passthrough(parser(value, options), value, options));
}
function parseTransformed(ast, input, options, result, parser, mode) {
	if (effectIsExit(result) && result._tag === "Success") {
		const local = parser(result[args], options);
		return isSameExit(local) ? result : local;
	}
	return parsePending(wrapEncoding(ast, input, options, result, mode), parser, options);
}
function compileField(ast, compile) {
	const parser = compile(ast);
	const defaultValue = ast.context?.constructorDefault;
	if (defaultValue === void 0) return parser;
	return (input, options) => input === missing || input === void 0 ? parseTransformed(ast, input, options, defaultValue, parser) : parser(input, options);
}
function compile(ast, compile, compileField, base, specialize) {
	if (ast._tag === "Declaration") for (const parameter of ast.typeParameters) compile(parameter);
	const descriptor = compileField ? getConstructorDescriptor(ast) : void 0;
	const parser = descriptor ? makeConstructorParser(descriptor, compile) : base ?? ast.getParser(compile, compileField);
	const checks = ast.checks;
	const links = ast.encoding;
	const encodingChecks = ast.encodingChecks;
	if (!links && !checks && !encodingChecks) return parser;
	let encodingParsers;
	const singleCheck = !encodingChecks && checks?.length === 1 && checks[0]._tag === "Filter" ? checks[0] : void 0;
	const validate = singleCheck ? (_, value, options) => {
		if (value === missing) return;
		const issue = singleCheck.run(value, ast, options);
		if (!issue) return;
		const filter = new Filter$1(singleCheck, issue, value, options);
		return fail$1(new Composite(ast, [filter], value, options));
	} : (input, value, options) => {
		if (value === missing) return;
		if (encodingChecks && input !== missing) {
			const issues = collectIssues(encodingChecks, input, void 0, ast, options);
			if (issues) return fail$1(new Composite(ast, issues, input, options));
		}
		if (checks) {
			const issues = collectIssues(checks, value, void 0, ast, options);
			if (issues) return fail$1(new Composite(ast, issues, value, options));
		}
	};
	const parseChecks = checks || encodingChecks ? (input, options) => {
		const result = parser(input, options);
		try {
			if (options.disableChecks) return result;
			if (result === sameExit) return validate(input, input, options) ?? result;
			if (!effectIsExit(result)) return flatMap(result, (value) => validate(input, value, options) ?? succeed$1(value));
			return result._tag === "Failure" ? result : validate(input, isSameExit(result) ? input : result.value, options) ?? result;
		} catch (error) {
			return die(error);
		}
	} : parser;
	const parseLocal = specialize === void 0 ? parseChecks : specialize(parseChecks);
	if (!links) return parseLocal;
	const transformations = links.map(compileTransformation);
	return (input, options, mode) => {
		const parsers = encodingParsers ??= links.map((link) => compile(link.to));
		let current = input;
		let result = parsers[parsers.length - 1](input, options);
		for (let i = links.length - 1; i > 0; i--) {
			const next = parsers[i - 1];
			const transformation = transformations[i];
			if (result === sameExit && transformation === passthrough) {
				result = next(current, options);
				continue;
			}
			result = transformation(result, current, options);
			if (result._tag === "Success") {
				current = result[args];
				result = next(current, options);
			} else result = parsePending(result, next, options);
		}
		return parseTransformed(ast, input, options, transformations[0](result, current, options), parseLocal, mode);
	};
}
const cache = /*#__PURE__*/ new WeakMap();
const decodeChild = (ast) => resolve$1(ast).parser;
const makeChild = (ast) => resolve$1(ast).makeEffect;
const makeField = (ast) => compileField(ast, makeChild);
var InterpretedEntry = class {
	ast;
	constructor(ast) {
		this.ast = ast;
	}
	get decodeEffect() {
		return this.cachedDecodeEffect ??= compile(this.ast, decodeChild);
	}
	get parser() {
		return this.decodeEffect;
	}
	get makeEffect() {
		return this.cachedMakeEffect ??= compile(this.ast, makeChild, makeField);
	}
};
function resolve$1(ast) {
	const cached = cache.get(ast);
	if (cached !== void 0) return cached;
	const entry = new InterpretedEntry(ast);
	cache.set(ast, entry);
	return entry;
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/SchemaParser.js
function makeEffect(schema) {
	const ast = schema.ast;
	let entry;
	return (input, options) => constructEffect(entry ??= resolve$1(toType(ast)), input, constructorParseOptions(options));
}
function makeOption(schema) {
	const parser = makeEffect(schema);
	return (input, options) => exitToOption(runSyncExit(parser(input, options)));
}
function make(schema) {
	return makeConstructorSync(toType(schema.ast));
}
function decodeUnknownEffect(schema, options) {
	return withParseOptions(run$1(schema.ast), options);
}
function withParseOptions(parse, options) {
	return options === void 0 ? parse : (input, overrides) => parse(input, overrides ? {
		...options,
		...overrides
	} : options);
}
const getValue = (value) => {
	if (value === missing) return fail$1(new InvalidValue());
	return succeed$1(value);
};
function run$1(ast, mode, parser) {
	return (input, options) => {
		parser ??= resolve$1(ast).parser;
		return parserResult(mode !== void 0 && options === void 0 && true ? parser(input, defaultParseOptions, mode) : parser(input, options ?? defaultParseOptions), input);
	};
}
function parserResult(result, input) {
	if (isSameExit(result)) return succeed$1(input);
	if (!effectIsExit(result)) return flatMapEager(result, getValue);
	return result["~effect/Effect/args"] === missing ? getValue(missing) : result;
}
function exitToOption(exit) {
	if (isSuccess(exit)) return some(exit.value);
	getSchemaIssueOrThrow(exit.cause, "Option adapter can only return none for schema issues");
	return none$1();
}
function runSync(effect, message) {
	const exit = runSyncExit(effect);
	if (isSuccess(exit)) return exit.value;
	const issue = getSchemaIssueOrThrow(exit.cause, message);
	throw new Error("Schema validation failed", { cause: issue });
}
const constructorDefectMessage = "Constructor adapter can only throw schema issues";
function throwConstructorDefect(error) {
	throw new Error(constructorDefectMessage, { cause: die$1(error) });
}
function makeConstructorSync(ast) {
	let entry;
	return (input, options) => constructSync(entry ??= resolve$1(ast), input, options);
}
function constructorParseOptions(options) {
	return options?.disableChecks ? {
		...options.parseOptions,
		disableChecks: true
	} : options?.parseOptions ?? defaultParseOptions;
}
function constructEffect(entry, input, options) {
	return parserResult(entry.makeEffect(input, options), input);
}
function constructSync(entry, input, options) {
	return runSync(constructEffect(entry, input, constructorParseOptions(options)), constructorDefectMessage);
}
function makeClassSync(ast, input, options, construct) {
	const entry = resolve$1(ast);
	const descriptor = getConstructorDescriptor(ast);
	if (descriptor === void 0 || entry.make !== void 0 || entry.compiledMakeEffect !== void 0) return constructSync(entry, input, options);
	if (descriptor.isConstructed(input)) return input;
	const fields = constructSync((entry.resolve ?? resolve$1)(descriptor.link.to), input, options);
	try {
		return construct(fields);
	} catch (error) {
		throwConstructorDefect(error);
	}
}
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/internal/schema/make.js
const TypeId$3 = "~effect/Schema/Schema";
const RebuildInput = /*#__PURE__*/ Symbol();
const SchemaProto = {
	[TypeId$3]: TypeId$3,
	get make() {
		const value = make(this);
		Object.defineProperty(this, "make", {
			value,
			enumerable: true
		});
		return value;
	},
	get makeEffect() {
		const value = makeEffect(this);
		Object.defineProperty(this, "makeEffect", {
			value,
			enumerable: true
		});
		return value;
	},
	get makeOption() {
		const value = makeOption(this);
		Object.defineProperty(this, "makeOption", {
			value,
			enumerable: true
		});
		return value;
	},
	pipe() {
		return pipeArguments(this, arguments);
	},
	annotate(annotations) {
		return this.rebuild(annotate(this.ast, annotations));
	},
	annotateKey(annotations) {
		return this.rebuild(annotateKey(this.ast, annotations));
	},
	check(...checks) {
		return this.rebuild(appendChecks(this.ast, checks));
	}
};
function makeBuilder(initialize) {
	const proto = {
		__proto__: SchemaProto,
		rebuild(ast) {
			return make(ast, this[RebuildInput]);
		}
	};
	function make(ast, input) {
		function Schema() {}
		const self = Object.setPrototypeOf(Schema, proto);
		if (input != null) self[RebuildInput] = initialize(self, input);
		self.ast = ast;
		return self;
	}
	return make;
}
const makeLiteral$1 = /*#__PURE__*/ makeBuilder((self, options) => {
	self.literal = options.literal;
	self.transform = options.transform;
	return self;
});
function mapFields(f, options) {
	const fields = f(this.fields);
	return makeStruct(struct(fields, options?.unsafePreserveChecks ? this.ast.checks : void 0), fields);
}
const makeStruct = /*#__PURE__*/ makeBuilder((self, fields) => {
	self.fields = fields;
	self.mapFields = mapFields;
	return fields;
});
const schemaDescriptor = {
	configurable: true,
	enumerable: true,
	get() {
		const state = this[RebuildInput];
		return state.value ??= state.make(state.ast, state.input);
	}
};
const makeLazyWrapper = /*#__PURE__*/ makeBuilder((self, state) => {
	Object.defineProperty(self, "schema", schemaDescriptor);
	return state;
});
const makeArray = /*#__PURE__*/ makeBuilder((self, value) => {
	self.value = value;
	return value;
});
function mapElements(f, options) {
	const elements = f(this.elements);
	return makeTuple(tuple(elements, options?.unsafePreserveChecks ? this.ast.checks : void 0), elements);
}
const makeTuple = /*#__PURE__*/ makeBuilder((self, elements) => {
	self.elements = elements;
	self.mapElements = mapElements;
	return elements;
});
function mapMembers(f, options) {
	const members = f(this.members);
	return makeUnion(union(members, this.ast.options, options?.unsafePreserveChecks ? this.ast.checks : void 0), members);
}
const makeUnion = /*#__PURE__*/ makeBuilder((self, members) => {
	self.members = members;
	self.mapMembers = mapMembers;
	return members;
});
const makeDecodeTo = /*#__PURE__*/ makeBuilder((self, options) => {
	self.from = options.from;
	self.to = options.to;
	return self;
});
const makeSchema = /*#__PURE__*/ makeBuilder((self, fields) => {
	Object.assign(self, fields);
	return fields;
});
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Struct.js
const lambda = (f) => f;
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
// ../node_modules/.pnpm/effect@4.2.2/node_modules/effect/dist/Schema.js
const TypeId = TypeId$3;
function isSchema(u) {
	return hasProperty(u, TypeId) && u[TypeId] === TypeId;
}
function Literal(literal) {
	return makeLiteral(new Literal$1(literal), literal);
}
function makeLiteral(ast, literal) {
	const out = makeLiteral$1(ast, {
		literal,
		transform(to) {
			return out.pipe(decodeTo(Literal(to), {
				decode: transform$1(() => to),
				encode: transform$1(() => literal)
			}));
		}
	});
	return out;
}
const String$1 = /*#__PURE__*/ makeSchema(string);
const Number$1 = /*#__PURE__*/ makeSchema(number);
const Boolean$1 = /*#__PURE__*/ makeSchema(boolean);
function Struct(fields) {
	return makeStruct(struct(fields), fields);
}
const noElements = [];
const ArraySchema = /*#__PURE__*/ lambda((schema) => makeArray(new Arrays(false, noElements, [schema.ast]), schema));
function Union(members, options) {
	return makeUnion(union(members, options), members);
}
function Literals(literals) {
	const members = literals.map(Literal);
	return makeSchema(union(members), {
		literals,
		members,
		mapMembers: mapLiterals,
		pick: Literals,
		transform(to) {
			return Union(members.map((member, index) => member.transform(to[index])));
		}
	});
}
function mapLiterals(f) {
	return Union(f(this.members));
}
function decodeTo(to, transformation) {
	return (from) => {
		return makeDecodeTo(decodeTo$1(from.ast, to.ast, transformation ? makeTransformation(transformation) : passthrough$1()), {
			from,
			to
		});
	};
}
function tag(literal) {
	const inner = new Literal$1(literal);
	return makeLazyWrapper(tag$1(inner), {
		ast: inner,
		input: literal,
		make: makeLiteral,
		value: void 0
	});
}
function link() {
	return (encodeTo, transformation) => {
		return new Link(encodeTo.ast, makeTransformation(transformation));
	};
}
globalThis.String;
function Option(value) {
	return makeSchema(makeOptionAST(value.ast), { value });
}
function makeOptionAST(child, encoding) {
	return new Declaration([child], ([field]) => {
		const value = makeSchema(field);
		return (input, ast, options) => {
			if (isOption(input)) {
				if (isNone(input)) return succeedNone;
				return mapBothEager(decodeUnknownEffect(value)(input.value, options), {
					onSuccess: some,
					onFailure: (issue) => makeCompositeAtKey(ast, "value", issue, input, options)
				});
			}
			return fail$1(new InvalidType(ast, input, options));
		};
	}, {
		representation: {
			id: "effect/schema/Option",
			payload: null
		},
		expected: "Option",
		toCodec: ([value]) => link()(Union([Struct({
			_tag: Literal("Some"),
			value
		}), Struct({ _tag: Literal("None") })]), transform({
			decode: (e) => e._tag === "None" ? none$1() : some(e.value),
			encode: (o) => isSome(o) ? {
				_tag: "Some",
				value: o.value
			} : { _tag: "None" }
		}))
	}, void 0, encoding);
}
const immerable = /*#__PURE__*/ globalThis.Symbol.for("immer-draftable");
const payloadToken = {};
function makeClass(Inherited, identifier, struct$1, annotations, proto) {
	const ClassTypeId = `~effect/Schema/Class/${identifier}`;
	let node;
	let schema;
	function getClassAST(self) {
		return node ??= makeClassAST(self, struct$1, identifier, ClassTypeId, annotations);
	}
	function getClassSchema(self) {
		const ast = getClassAST(self);
		return schema ??= makeDecodeTo(ast, {
			from: struct$1,
			to: makeSchema(getContextOwner(ast))
		});
	}
	const out = class extends Inherited {
		constructor(...[input, options]) {
			const payload = options?.["~payload"];
			const value = payload?.token === payloadToken ? payload.value : struct$1.make(input ?? {}, options);
			super(value, {
				...options,
				disableChecks: true,
				"~payload": {
					token: payloadToken,
					value
				}
			});
		}
		static [TypeId] = TypeId;
		get [ClassTypeId]() {
			return ClassTypeId;
		}
		static [immerable] = true;
		static identifier = identifier;
		static fields = struct$1.fields;
		static get ast() {
			return getClassAST(this);
		}
		static pipe() {
			return pipeArguments(this, arguments);
		}
		static rebuild(ast) {
			return getClassSchema(this).rebuild(ast);
		}
		static make(input, options) {
			return makeClassSync(toType(getClassAST(this)), input ?? {}, options, (fields) => makeClassTrusted(this, fields));
		}
		static makeOption(input, options) {
			return makeOption(getClassSchema(this))(input ?? {}, options);
		}
		static makeEffect(input, options) {
			return getClassSchema(this).makeEffect(input ?? {}, options);
		}
		static annotate(annotations) {
			return this.rebuild(annotate(this.ast, annotations));
		}
		static annotateKey(annotations) {
			return this.rebuild(annotateKey(this.ast, annotations));
		}
		static check(...checks) {
			return this.rebuild(appendChecks(this.ast, checks));
		}
		static extend(identifier) {
			return (schema, annotations) => {
				const isStructExtension = isStruct(schema);
				const fields = {
					...struct$1.fields,
					...isStructExtension ? schema.fields : schema
				};
				const ast = struct(fields, struct$1.ast.checks, { identifier });
				return makeClass(this, identifier, makeStruct(isStructExtension ? appendChecks(ast, schema.ast.checks) : ast, fields), annotations, proto);
			};
		}
		static mapFields(f, options) {
			return struct$1.mapFields(f, options);
		}
	};
	Object.defineProperties(out.prototype, proto(identifier));
	return out;
}
function makeClassTrusted(self, fields) {
	return new self(fields, { "~payload": {
		token: payloadToken,
		value: fields
	} });
}
function getClassTransformation(self) {
	return new Transformation(transform$1((input) => makeClassTrusted(self, input)), passthrough$2());
}
function makeClassAST(self, from, identifier, ClassTypeId, annotations) {
	const isClassValue = (input) => input instanceof self || hasProperty(input, ClassTypeId);
	const transformation = getClassTransformation(self);
	return new Declaration([from.ast], () => (input, ast, options) => {
		return isClassValue(input) ? succeed$1(input) : fail$1(new InvalidType(ast, input, options));
	}, {
		identifier,
		[CONSTRUCTOR_ANNOTATION_KEY]: ([from]) => ({
			isConstructed: isClassValue,
			link: new Link(from, transformation)
		}),
		toCodec: ([from]) => new Link(from.ast, transformation),
		toEquivalence: ([from]) => from,
		toFormatter: ([from]) => (t) => `${self.identifier}(${from(t)})`,
		[SENTINELS_ANNOTATION_KEY]: collectSentinels(from.ast),
		...annotations
	}, void 0, [new Link(from.ast, transformation)]);
}
function isStruct(schema) {
	return isSchema(schema);
}
const Class = (identifier) => (schema, annotations) => {
	const struct = isStruct(schema) ? schema : Struct(schema);
	return makeClass(Class$1, identifier, struct, annotations, (identifier) => ({ toString: {
		value() {
			return `${identifier}(${format$1({ ...this })})`;
		},
		writable: true,
		configurable: true
	} }));
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/internal/raw.js
const SHELL_OPERATORS = [
	"&&",
	"||",
	";",
	";;",
	";&",
	";;&",
	"|",
	"|&",
	"&",
	"newline"
];
const SHELL_SEGMENT_ROLES = [
	"command",
	"conditional",
	"casePattern"
];
const SHELL_REDIRECTION_MODES = [
	"output",
	"append",
	"input",
	"readWrite",
	"duplicate",
	"heredoc",
	"hereString"
];
const SHELL_REDIRECTION_OPERATORS = [
	">",
	">>",
	">|",
	">&",
	"<",
	"<>",
	"<&",
	"<<",
	"<<-",
	"<<<",
	"&>",
	"&>>"
];
const SHELL_DIAGNOSTIC_CODES = [
	"UnterminatedSingleQuote",
	"UnterminatedDoubleQuote",
	"UnterminatedAnsiCQuote",
	"UnterminatedCommandSubstitution",
	"UnterminatedBacktick",
	"UnterminatedProcessSubstitution",
	"UnterminatedParameterExpansion",
	"UnterminatedArrayAssignment",
	"UnterminatedHeredoc",
	"EmptyParameterExpansion",
	"InvalidAnsiCEscape",
	"UnterminatedArithmetic",
	"UnterminatedSubscript",
	"ExpansionInHeredocDelimiter",
	"QuotedSubstitutionInExpansion",
	"QuotedCloserInExpansion",
	"MissingRedirectionTarget",
	"EmptyCommand",
	"UnreadAlias",
	"DiagnosticLimitReached"
];
const SHELL_RESERVED_WORDS = [
	"!",
	"{",
	"}",
	"if",
	"then",
	"elif",
	"else",
	"fi",
	"do",
	"done",
	"while",
	"until",
	"esac",
	"coproc"
];
const skipContinuations = (source, i, limit = source.length) => {
	let at = i;
	while (at + 1 < limit && source[at] === "\\" && source[at + 1] === "\n") at += 2;
	return at;
};
const removeContinuations = (text) => {
	if (!text.includes("\\\n")) return text;
	let out = "";
	let run = 0;
	let i = 0;
	while (i < text.length) {
		if (text[i] !== "\\") {
			i += 1;
			continue;
		}
		if (text[i + 1] === "\n") {
			out += text.slice(run, i);
			run = i + 2;
		}
		i += 2;
	}
	return out + text.slice(run);
};
const NO_VARS = /* @__PURE__ */ new Map();
const removeDoubleQuoteEscapes = (text) => {
	if (!text.includes("\\")) return text;
	let out = "";
	let run = 0;
	let i = 0;
	while (i < text.length) {
		if (text[i] !== "\\" || i + 1 >= text.length) {
			i += 1;
			continue;
		}
		const next = text[i + 1];
		if (next === "\n") {
			out += text.slice(run, i);
			run = i + 2;
		} else if (next === "$" || next === "`" || next === "\\" || next === "\"") {
			out += text.slice(run, i) + next;
			run = i + 2;
		}
		i += 2;
	}
	return out + text.slice(run);
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellWordPart.js
var ShellBarePart = class extends Class("ShellBarePart")({
	kind: tag("bare"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	value: String$1
}) {};
var ShellSingleQuotedPart = class extends Class("ShellSingleQuotedPart")({
	kind: tag("singleQuoted"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	value: String$1
}) {};
var ShellAnsiCPart = class extends Class("ShellAnsiCPart")({
	kind: tag("ansiC"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	value: String$1
}) {};
var ShellCommandSubstitutionPart = class extends Class("ShellCommandSubstitutionPart")({
	kind: tag("commandSubstitution"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	style: Literals(["dollar", "backtick"]),
	body: String$1,
	bodyStart: Number$1,
	bodyEnd: Number$1
}) {};
var ShellProcessSubstitutionPart = class extends Class("ShellProcessSubstitutionPart")({
	kind: tag("processSubstitution"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	direction: Literals(["<", ">"]),
	body: String$1,
	bodyStart: Number$1,
	bodyEnd: Number$1
}) {};
const ShellSubstitutionPart = Union([ShellCommandSubstitutionPart, ShellProcessSubstitutionPart]);
var ShellVariablePart = class extends Class("ShellVariablePart")({
	kind: tag("variable"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	braced: Boolean$1,
	expression: String$1,
	substitutions: ArraySchema(ShellSubstitutionPart)
}) {};
var ShellArithmeticPart = class extends Class("ShellArithmeticPart")({
	kind: tag("arithmetic"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	command: Boolean$1,
	body: String$1,
	bodyStart: Number$1,
	bodyEnd: Number$1,
	substitutions: ArraySchema(ShellSubstitutionPart)
}) {};
const ShellExpansionPart = Union([
	ShellVariablePart,
	ShellCommandSubstitutionPart,
	ShellArithmeticPart
]);
var ShellDoubleQuotedPart = class extends Class("ShellDoubleQuotedPart")({
	kind: tag("doubleQuoted"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	value: String$1,
	localized: Boolean$1,
	expansions: ArraySchema(ShellExpansionPart)
}) {
	get pieces() {
		const raw = this.raw;
		const pieces = [];
		const text = (from, to) => {
			const run = removeDoubleQuoteEscapes(raw.slice(from, to));
			if (run !== "") pieces.push(run);
		};
		let cursor = raw.indexOf("\"") + 1;
		for (const expansion of this.expansions) {
			text(cursor, expansion.start - this.start);
			pieces.push(expansion);
			cursor = expansion.end - this.start;
		}
		text(cursor, raw.length - 1);
		return pieces;
	}
};
var ShellGlobPart = class extends Class("ShellGlobPart")({
	kind: tag("glob"),
	start: Number$1,
	end: Number$1,
	raw: String$1
}) {};
var ShellBracePart = class extends Class("ShellBracePart")({
	kind: tag("brace"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	substitutions: ArraySchema(ShellSubstitutionPart)
}) {};
var ShellTildePart = class extends Class("ShellTildePart")({
	kind: tag("tilde"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	user: String$1
}) {};
var ShellOpaquePart = class extends Class("ShellOpaquePart")({
	kind: tag("opaque"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	substitutions: ArraySchema(ShellSubstitutionPart)
}) {};
const ShellWordPart = Union([
	ShellBarePart,
	ShellSingleQuotedPart,
	ShellDoubleQuotedPart,
	ShellAnsiCPart,
	ShellVariablePart,
	ShellCommandSubstitutionPart,
	ShellArithmeticPart,
	ShellProcessSubstitutionPart,
	ShellGlobPart,
	ShellBracePart,
	ShellTildePart,
	ShellOpaquePart
]);
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellWord.js
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REWRITTEN_UNQUOTED = /[ \t\n*?[]|[+@!]\(/;
const plainValue = (part, vars) => {
	if (part.kind !== "variable") return void 0;
	const name = removeContinuations(part.expression);
	return NAME.test(name) ? vars.get(name) : void 0;
};
const doubleQuotedWith = (part, vars) => {
	let text = "";
	for (const piece of part.pieces) {
		const value = typeof piece === "string" ? piece : plainValue(piece, vars);
		if (value === void 0) return void 0;
		text += value;
	}
	return text;
};
var ShellWord = class extends Class("ShellWord")({
	kind: tag("word"),
	start: Number$1,
	end: Number$1,
	raw: String$1,
	parts: ArraySchema(ShellWordPart)
}) {
	get joined() {
		let out = "";
		let cursor = 0;
		for (const part of this.parts) {
			if (part.kind !== "singleQuoted" && part.kind !== "ansiC") continue;
			const from = part.start - this.start;
			out += removeContinuations(this.raw.slice(cursor, from)) + this.raw.slice(from, part.end - this.start);
			cursor = part.end - this.start;
		}
		return out + removeContinuations(this.raw.slice(cursor));
	}
	get literal() {
		let value = "";
		for (const part of this.parts) switch (part.kind) {
			case "bare":
			case "singleQuoted":
			case "ansiC":
				value += part.value;
				break;
			case "doubleQuoted":
				if (part.expansions.length > 0) return none$1();
				value += part.value;
				break;
			default: return none$1();
		}
		return some(value);
	}
	static literalWith(word, vars, options) {
		const assignment = options?.context === "assignment";
		let value = "";
		let quoted = false;
		let substituted = false;
		for (const part of word.parts) switch (part.kind) {
			case "bare":
				value += part.value;
				break;
			case "glob":
				if (!assignment) return none$1();
				value += part.raw;
				break;
			case "singleQuoted":
			case "ansiC":
				quoted = true;
				value += part.value;
				break;
			case "doubleQuoted": {
				quoted = true;
				if (part.expansions.length === 0) {
					value += part.value;
					break;
				}
				const text = doubleQuotedWith(part, vars);
				if (text === void 0) return none$1();
				value += text;
				break;
			}
			case "variable": {
				const text = plainValue(part, vars);
				if (text === void 0 || !assignment && REWRITTEN_UNQUOTED.test(text)) return none$1();
				substituted = true;
				value += text;
				break;
			}
			default: return none$1();
		}
		return substituted && !quoted && !assignment && value === "" ? none$1() : some(value);
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellAssignment.js
var ShellAssignment = class extends Class("ShellAssignment")({
	name: String$1,
	append: Boolean$1,
	value: ShellWord,
	subscript: ArraySchema(ShellSubstitutionPart),
	start: Number$1,
	end: Number$1,
	raw: String$1
}) {
	get joined() {
		return removeContinuations(this.raw.slice(0, this.value.start - this.start)) + this.value.joined;
	}
	static valueWith(assignment, vars = NO_VARS) {
		return ShellWord.literalWith(assignment.value, vars, { context: "assignment" });
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellAssignmentBuiltin.js
const BUILTINS$1 = /* @__PURE__ */ new Map([
	["declare", true],
	["typeset", true],
	["local", true],
	["export", false],
	["readonly", false]
]);
var ShellAssignmentBuiltin = class extends Class("ShellAssignmentBuiltin")({
	builtin: Literals([
		"declare",
		"typeset",
		"local",
		"export",
		"readonly"
	]),
	options: ArraySchema(ShellWord),
	operands: ArraySchema(ShellWord),
	resolved: Boolean$1,
	associativeFrom: Option(Number$1)
}) {};
const readAssignmentBuiltin = (name, word, args, wrapped) => {
	const plus = BUILTINS$1.get(name);
	if (plus === void 0) return none$1();
	const options = [];
	let resolved = true;
	let first = 0;
	for (; first < args.length; first += 1) {
		const literal = args[first].literal;
		if (isNone(literal)) {
			resolved = false;
			break;
		}
		const value = literal.value;
		if (value === "--") {
			first += 1;
			break;
		}
		if (value.length < 2 || value[0] !== "-" && (!plus || value[0] !== "+")) break;
		options.push(args[first]);
	}
	let associativeFrom = none$1();
	if (!wrapped && word?.joined === name) {
		const marker = args.findIndex((arg) => {
			const text = arg.joined;
			return text.startsWith("-") && text.includes("A", 1);
		});
		if (marker !== -1) {
			const from = Math.max(marker + 1, first) - first;
			if (from < args.length - first) associativeFrom = some(from);
		}
	}
	return some(ShellAssignmentBuiltin.make({
		builtin: name,
		options,
		operands: args.slice(first),
		resolved,
		associativeFrom
	}));
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/internal/envSplit.js
const BLANKS = /* @__PURE__ */ new Set([
	" ",
	"	",
	"\n",
	"\v",
	"\f",
	"\r"
]);
const ESCAPES = /* @__PURE__ */ new Map([
	["f", "\f"],
	["n", "\n"],
	["r", "\r"],
	["t", "	"],
	["v", "\v"],
	["\"", "\""],
	["#", "#"],
	["$", "$"],
	["'", "'"],
	["\\", "\\"]
]);
const VARIABLE$1 = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/y;
const splitEnvString = (text) => {
	const args = [];
	let quote = "";
	let from = -1;
	let value = "";
	let known = true;
	let unset = false;
	const close = (end) => {
		if (from !== -1) args.push({
			raw: text.slice(from, end),
			value: known ? value : void 0
		});
		from = -1;
		value = "";
		known = true;
		unset = false;
	};
	let i = 0;
	while (i < text.length) {
		const at = i;
		const c = text[i];
		i += 1;
		if (c === "\0") return void 0;
		if (quote === "" && BLANKS.has(c)) {
			close(at);
			continue;
		}
		if (c === "#" && from === -1) return args;
		if (c === "#" && unset) return void 0;
		if (c === "\\" && quote !== "'") {
			const next = text[i];
			i += 1;
			if (next === "_" && quote === "") {
				close(at);
				continue;
			}
			if (next === "c") {
				if (quote !== "") return void 0;
				close(at);
				return args;
			}
			const escaped = next === "_" ? " " : ESCAPES.get(next ?? "");
			if (escaped === void 0) return void 0;
			if (from === -1) from = at;
			unset = false;
			value += escaped;
			continue;
		}
		if (from === -1) {
			from = at;
			unset = c === "$";
		}
		if (c !== "$" || quote !== "") unset = false;
		if (c === quote) quote = "";
		else if (quote === "" && (c === "'" || c === "\"")) quote = c;
		else if (c === "$" && quote !== "'") {
			VARIABLE$1.lastIndex = at;
			const match = VARIABLE$1.exec(text);
			if (match === null) return void 0;
			i = at + match[0].length;
			known = false;
		} else if (c === "\\" && (text[i] === "\\" || text[i] === "'")) {
			value += text[i];
			i += 1;
		} else value += c;
	}
	if (quote !== "") return void 0;
	close(text.length);
	return args;
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellHeredoc.js
const stripLeadingTabs$1 = (text) => text.split("\n").map((line) => line.replace(/^\t+/, "")).join("\n");
var ShellHeredoc = class extends Class("ShellHeredoc")({
	kind: tag("heredoc"),
	delimiter: String$1,
	quoted: Boolean$1,
	stripTabs: Boolean$1,
	body: String$1,
	start: Number$1,
	end: Number$1,
	terminated: Boolean$1,
	expansions: ArraySchema(ShellExpansionPart)
}) {
	get text() {
		return this.stripTabs ? stripLeadingTabs$1(this.body) : this.body;
	}
	get joined() {
		if (this.quoted) return this.text;
		const joined = removeContinuations(this.body);
		return this.stripTabs ? stripLeadingTabs$1(joined) : joined;
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellRedirection.js
const ShellRedirectionOperator = Literals(SHELL_REDIRECTION_OPERATORS);
Literals(SHELL_REDIRECTION_MODES);
const DESCRIPTOR = /^(?:[0-9]+-?|-)$/;
var ShellRedirection = class extends Class("ShellRedirection")({
	fd: Option(Number$1),
	variable: Option(String$1),
	operator: ShellRedirectionOperator,
	target: Union([ShellWord, ShellHeredoc]),
	start: Number$1,
	end: Number$1
}) {
	get mode() {
		switch (this.operator) {
			case ">":
			case ">|":
			case "&>": return "output";
			case ">>":
			case "&>>": return "append";
			case "<": return "input";
			case "<>": return "readWrite";
			case "<<":
			case "<<-": return "heredoc";
			case "<<<": return "hereString";
			case "<&": return "duplicate";
		}
		if (isSome(this.fd) && this.fd.value !== 1) return "duplicate";
		const target = this.target.kind === "word" ? getOrUndefined(this.target.literal) : void 0;
		return target !== void 0 && DESCRIPTOR.test(target) ? "duplicate" : "output";
	}
	get writes() {
		const mode = this.mode;
		return mode === "output" || mode === "append" || mode === "readWrite";
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellSegment.js
const ShellOperator = Literals(SHELL_OPERATORS);
const ShellSegmentRole = Literals(SHELL_SEGMENT_ROLES);
var ShellSegment = class extends Class("ShellSegment")({
	words: ArraySchema(ShellWord),
	assignments: ArraySchema(ShellAssignment),
	redirections: ArraySchema(ShellRedirection),
	operator: Option(ShellOperator),
	groupDepth: Number$1,
	group: Option(Number$1),
	function: Option(Number$1),
	role: ShellSegmentRole,
	inPipeline: Boolean$1,
	background: Boolean$1,
	start: Number$1,
	end: Number$1
}) {
	get heredocs() {
		const heredocs = [];
		for (const redirection of this.redirections) if (redirection.target.kind === "heredoc") heredocs.push(redirection.target);
		return heredocs;
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellCommand.js
const none = /* @__PURE__ */ new Set();
const WRAPPERS = /* @__PURE__ */ new Map([
	["sudo", {
		short: "aCcDghpRrTtUu",
		flags: "ABbEeHiKklNnPSsVv",
		long: /* @__PURE__ */ new Set([
			"auth-type",
			"close-from",
			"login-class",
			"chdir",
			"group",
			"host",
			"prompt",
			"chroot",
			"role",
			"type",
			"command-timeout",
			"other-user",
			"user"
		]),
		longFlags: /* @__PURE__ */ new Set([
			"askpass",
			"background",
			"bell",
			"preserve-env",
			"edit",
			"set-home",
			"help",
			"login",
			"remove-timestamp",
			"reset-timestamp",
			"list",
			"non-interactive",
			"no-update",
			"preserve-groups",
			"stdin",
			"shell",
			"version",
			"validate"
		]),
		splitShort: "",
		splitLong: none,
		keepShort: "",
		assignments: "sudo",
		dashAlone: false
	}],
	["env", {
		short: "aCuPLU",
		flags: "i0v",
		long: /* @__PURE__ */ new Set([
			"argv0",
			"chdir",
			"unset",
			"env0-from"
		]),
		longFlags: /* @__PURE__ */ new Set([
			"ignore-environment",
			"null",
			"block-signal",
			"default-signal",
			"ignore-signal",
			"list-signal-handling",
			"debug",
			"help",
			"version"
		]),
		splitShort: "S",
		splitLong: /* @__PURE__ */ new Set(["split-string"]),
		keepShort: "",
		assignments: "env",
		dashAlone: true
	}],
	["command", {
		short: "",
		flags: "p",
		long: none,
		longFlags: none,
		splitShort: "",
		splitLong: none,
		keepShort: "vV",
		assignments: "none",
		dashAlone: false
	}],
	["exec", {
		short: "a",
		flags: "cl",
		long: none,
		longFlags: none,
		splitShort: "",
		splitLong: none,
		keepShort: "",
		assignments: "none",
		dashAlone: false
	}],
	["nohup", {
		short: "",
		flags: "",
		long: none,
		longFlags: /* @__PURE__ */ new Set(["help", "version"]),
		splitShort: "",
		splitLong: none,
		keepShort: "",
		assignments: "none",
		dashAlone: false
	}],
	["time", {
		short: "fo",
		flags: "ahlpqvV",
		long: /* @__PURE__ */ new Set(["format", "output"]),
		longFlags: /* @__PURE__ */ new Set([
			"append",
			"help",
			"portability",
			"quiet",
			"verbose",
			"version"
		]),
		splitShort: "",
		splitLong: none,
		keepShort: "",
		assignments: "shell",
		dashAlone: false
	}]
]);
const longOption = (spec, name) => {
	const kind = (option) => spec.splitLong.has(option) ? "split" : spec.long.has(option) ? "argument" : "flag";
	if (spec.splitLong.has(name) || spec.long.has(name) || spec.longFlags.has(name)) return kind(name);
	let found;
	for (const set of [
		spec.splitLong,
		spec.long,
		spec.longFlags
	]) for (const option of set) {
		if (!option.startsWith(name)) continue;
		if (found !== void 0) return "unknown";
		found = option;
	}
	return found === void 0 || name === "" ? "unknown" : kind(found);
};
const RESERVED = new Set(SHELL_RESERVED_WORDS);
const COMPOUND_HEADS = /* @__PURE__ */ new Set([
	"{",
	"if",
	"while",
	"until",
	"for",
	"select",
	"case",
	"[["
]);
const keyword = (word) => {
	if (word === void 0) return void 0;
	const [only, ...rest] = word.parts;
	if (only === void 0 || rest.length > 0 || only.kind !== "bare" || removeContinuations(only.raw) !== only.value) return void 0;
	return only.value;
};
const prefixedBetween = (prefixes, from, to) => {
	let low = 0;
	let high = prefixes.length;
	while (low < high) {
		const mid = low + high >>> 1;
		if (prefixes[mid] < from) low = mid + 1;
		else high = mid;
	}
	return low < prefixes.length && prefixes[low] < to;
};
const prefixesOf = (segment) => {
	const starts = [];
	for (const assignment of segment.assignments) starts.push(assignment.start);
	for (const redirection of segment.redirections) starts.push(redirection.start);
	return starts.sort((a, b) => a - b);
};
const isArithmeticCommand = (word) => {
	const [only, ...rest] = word?.parts ?? [];
	return only !== void 0 && rest.length === 0 && only.kind === "arithmetic" && only.command;
};
const conditionalName = (word) => keyword(word) === "[[" ? "[[" : isArithmeticCommand(word) ? "((" : void 0;
const startsCompound = (word) => {
	const value = keyword(word);
	return value !== void 0 && COMPOUND_HEADS.has(value) || isArithmeticCommand(word);
};
const SHELL_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
const isShellAssignment = (word) => word.parts[0]?.kind === "bare" && SHELL_ASSIGNMENT.test(removeContinuations(word.raw));
const literalPrefix = (word) => {
	let prefix = "";
	for (const part of word.parts) if (part.kind === "bare" || part.kind === "singleQuoted" || part.kind === "ansiC") prefix += part.value;
	else if (part.kind === "doubleQuoted" && part.expansions.length === 0) prefix += part.value;
	else break;
	return prefix;
};
const basename = (name) => name.slice(name.lastIndexOf("/") + 1);
const SHELLS$2 = /* @__PURE__ */ new Set([
	"bash",
	"sh",
	"dash",
	"zsh",
	"ksh"
]);
const LONG_OPTIONS_WITH_ARGUMENT = /* @__PURE__ */ new Set([
	"--rcfile",
	"--init-file",
	"--emulate"
]);
const BASH_LONG_OPTIONS = /* @__PURE__ */ new Set([
	"debug",
	"debugger",
	"dump-po-strings",
	"dump-strings",
	"help",
	"init-file",
	"login",
	"noediting",
	"noprofile",
	"norc",
	"posix",
	"pretty-print",
	"protected",
	"rcfile",
	"restricted",
	"verbose",
	"version",
	"wordexp"
]);
const NO_STRING = { kind: "none" };
const UNREAD = { kind: "unread" };
const INPUT_FILES = /* @__PURE__ */ new Set([
	"/dev/stdin",
	"/dev/fd/0",
	"/proc/self/fd/0",
	"/proc/thread-self/fd/0"
]);
const namesDescriptorFile = (path) => {
	if (/(?:^|\/)dev\/(?:stdin$|fd\/)/.test(path)) return true;
	const segments = path.split("/");
	const proc = segments.indexOf("proc");
	return proc !== -1 && segments.lastIndexOf("fd", segments.length - 2) > proc + 1;
};
const normalized = (path) => {
	const segments = [];
	for (const segment of path.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === ".." && segments.length > 0 && segments.at(-1) !== "..") segments.pop();
		else if (segment !== ".." || !path.startsWith("/")) segments.push(segment);
	}
	return `${path.startsWith("/") ? "/" : ""}${segments.join("/")}`;
};
const descriptorFile = (word, name) => {
	if (name === void 0) return word.parts.some((part) => part.kind === "processSubstitution") ? "elsewhere" : void 0;
	const path = normalized(name);
	if (INPUT_FILES.has(path)) return "input";
	return namesDescriptorFile(path) ? "elsewhere" : void 0;
};
const isExpandingName = (text) => /^\{[A-Za-z_]\w*\[/.test(text) && text.endsWith("]}") && /[$`]/.test(text);
const descriptorWords = (segment) => {
	const { redirections, words } = segment;
	if (redirections.length === 0) return /* @__PURE__ */ new Set();
	const starts = new Set(redirections.map(({ start }) => start));
	return new Set(words.filter((word) => starts.has(word.end) && isExpandingName(word.joined)));
};
const namesDescriptor = ({ segment }) => segment.redirections.some(({ variable }) => isSome(variable)) || descriptorWords(segment).size > 0;
const variableWord = ({ start, variable }) => {
	if (isNone(variable)) return [];
	const raw = `{${variable.value}}`;
	const at = {
		start,
		end: start,
		raw
	};
	return [ShellWord.make({
		...at,
		parts: [ShellSingleQuotedPart.make({
			...at,
			value: raw
		})]
	})];
};
const sameWord = (a, b) => a === b || a !== void 0 && b !== void 0 && a.start === b.start && a.end === b.end && a.raw === b.raw;
const PRINTS_ONLY = /* @__PURE__ */ new Set(["--version", "--help"]);
const PLAIN_NAME$1 = /^[\w./+:@%,=~-]+$/;
const shellScript = (shell, args, vars) => {
	const nextWord = shell === "bash" || shell === "dash";
	let command = false;
	let interactive = false;
	let input = false;
	let index = 0;
	while (index < args.length) {
		const value = getOrUndefined(ShellWord.literalWith(args[index], vars));
		if (value === void 0) return UNREAD;
		if (value === "--" || value === "-") {
			index += 1;
			break;
		}
		if (value.startsWith("--")) {
			const takesNext = LONG_OPTIONS_WITH_ARGUMENT.has(value);
			if (takesNext && mayNotBeOneWord(args[index + 1])) return UNREAD;
			index += takesNext ? 2 : 1;
			continue;
		}
		if (value[0] !== "-" && value[0] !== "+") break;
		if (value === "+" || value[0] === "+" && value.includes("c")) return UNREAD;
		if (value[0] === "-" && BASH_LONG_OPTIONS.has(value.slice(1))) return UNREAD;
		let taken = 0;
		for (let k = 1; k < value.length; k += 1) {
			if (value[k] === "-" || value[k] === "b" && shell === "zsh") return UNREAD;
			if (value[k] === "T" && !nextWord) return UNREAD;
			if (value[k] === "c") command = true;
			if (value[k] === "i" && value[0] === "-") interactive = true;
			if (value[k] === "s") input = true;
			if (value[k] !== "o" && value[k] !== "O") continue;
			if (!nextWord && (k < value.length - 1 || value[k] === "O")) return UNREAD;
			taken += 1;
		}
		for (let k = 1; k <= taken; k += 1) {
			const argument = args[index + k];
			const name = argument && getOrUndefined(ShellWord.literalWith(argument, vars));
			if (name === void 0 || !nextWord && /^[-+]/.test(name)) return UNREAD;
		}
		index += 1 + taken;
	}
	const word = args[index];
	if (!command) {
		const first = args[0] && getOrUndefined(ShellWord.literalWith(args[0], vars));
		if (first !== void 0 && PRINTS_ONLY.has(first)) return NO_STRING;
		if (word === void 0 || input) return {
			kind: "input",
			interactive,
			elsewhere: false
		};
		const name = getOrUndefined(ShellWord.literalWith(word, vars));
		const file = descriptorFile(word, name);
		if (file !== void 0) return {
			kind: "input",
			interactive,
			elsewhere: file === "elsewhere"
		};
		if (shell !== "ksh" && shell !== "sh") return NO_STRING;
		return name !== void 0 && PLAIN_NAME$1.test(name) ? NO_STRING : UNREAD;
	}
	const script = word === void 0 ? void 0 : getOrUndefined(ShellWord.literalWith(word, vars));
	return script === void 0 ? UNREAD : {
		kind: "read",
		script,
		sameShell: false,
		interactive
	};
};
const evalScript = (args, vars) => {
	const words = [];
	for (let index = 0; index < args.length; index += 1) {
		const value = getOrUndefined(ShellWord.literalWith(args[index], vars));
		if (value === void 0) return UNREAD;
		if (index === 0 && value === "--") continue;
		if (index === 0 && value.length > 1 && value[0] === "-") return UNREAD;
		words.push(value);
	}
	return {
		kind: "read",
		script: words.join(" "),
		sameShell: true,
		interactive: false
	};
};
const runsString = (base) => base === "eval" || SHELLS$2.has(base);
const startsWithShell = ([word]) => word !== void 0 && exists(word.literal, (name) => runsString(basename(name)));
const readCommandString = (command, vars = NO_VARS) => {
	if (isNone(command.name)) {
		if (!namesDescriptor(command)) return NO_STRING;
		const { words, without, every } = readings(command.segment);
		return [
			words,
			without,
			every
		].some(startsWithShell) ? UNREAD : NO_STRING;
	}
	const base = basename(command.name.value);
	if (!runsString(base)) return NO_STRING;
	if (namesDescriptor(command)) return UNREAD;
	return base === "eval" ? evalScript(command.args, vars) : shellScript(base, command.args, vars);
};
const HEREDOC_ESCAPE = /\\([$`\\])/g;
const readInput = (command) => {
	const last = command.segment.redirections.findLast(({ fd, variable, operator }) => isSome(fd) ? fd.value === 0 : isNone(variable) && operator.startsWith("<"));
	if (last === void 0) return null;
	const { target } = last;
	if (target.kind === "heredoc") {
		if (target.quoted) return target.text;
		return target.expansions.length > 0 ? void 0 : target.joined.replace(HEREDOC_ESCAPE, "$1");
	}
	const value = getOrUndefined(target.literal);
	if (last.operator === "<<<") return value;
	return last.operator === "<" && value === "/dev/null" ? "" : void 0;
};
const skipPrefix = (words, from, evaluated, prefixes) => {
	let index = from;
	while (index < words.length) {
		const word = words[index];
		const after = index === 0 ? -1 : words[index - 1].end;
		if (prefixedBetween(prefixes, after, word.start)) return index;
		const value = keyword(word);
		if (value === "[[") {
			let close = index + 1;
			while (close < words.length && keyword(words[close]) !== "]]") close += 1;
			for (let k = index; k <= close && k < words.length; k += 1) evaluated.push(words[k]);
			if (close === words.length) return index;
			index = close + 1;
			continue;
		}
		if (value === "for" || value === "select") {
			if (isArithmeticCommand(words[index + 1])) {
				evaluated.push(words[index + 1]);
				index += 2;
				continue;
			}
			const after = keyword(words[index + 2]);
			if (words[index + 1] !== void 0 && (after === "do" || after === "{")) {
				index += 2;
				continue;
			}
			return index;
		}
		if (value === "function") {
			index += 2;
			continue;
		}
		if (value === "coproc") {
			index += 1;
			if (!startsCompound(words[index]) && startsCompound(words[index + 1])) index += 1;
			continue;
		}
		if (value !== void 0 && RESERVED.has(value) || isArithmeticCommand(word)) {
			if (isArithmeticCommand(word)) evaluated.push(word);
			index += 1;
			continue;
		}
		if (isShellAssignment(word)) {
			index += 1;
			continue;
		}
		return index;
	}
	return words.length;
};
const mayNotBeOneWord = (word) => word?.parts.some((part) => {
	switch (part.kind) {
		case "bare":
		case "singleQuoted":
		case "ansiC":
		case "tilde": return false;
		case "doubleQuoted": return part.expansions.some((expansion) => expansion.kind === "variable" && expansion.expression.includes("@"));
		default: return true;
	}
}) === true;
const endOfArgs = (word) => {
	if (word === void 0) return "no";
	if (isSome(word.literal)) return word.literal.value === "--" ? "yes" : "no";
	return "--".startsWith(literalPrefix(word)) ? "maybe" : "no";
};
const splitStep = (words, index, attached) => {
	const word = words[attached === void 0 ? index + 1 : index];
	const text = attached ?? (word === void 0 ? void 0 : getOrUndefined(word.literal));
	if (word === void 0 || text === void 0) return {
		kind: "unknown",
		index
	};
	return {
		kind: "split",
		index,
		word,
		text,
		next: index + (attached === void 0 ? 2 : 1)
	};
};
const skipOptions = (words, from, spec) => {
	let index = from;
	let options = true;
	while (index < words.length) {
		const word = words[index];
		if (spec.assignments === "shell" && isShellAssignment(word)) {
			index += 1;
			continue;
		}
		const prefix = literalPrefix(word);
		const option = options && prefix.startsWith("-");
		const assignment = spec.assignments === "env" || spec.assignments === "sudo" && prefix[0] !== "/" && prefix[0] !== "=";
		if (!option && assignment && prefix.includes("=")) {
			if (spec.assignments === "sudo") {
				const end = endOfArgs(words[index - 1]);
				if (end === "maybe") return {
					kind: "unknown",
					index
				};
				if (end === "yes") return {
					kind: "next",
					index
				};
			}
			if (mayNotBeOneWord(word)) return {
				kind: "unknown",
				index
			};
			if (spec.assignments === "env") options = false;
			index += 1;
			continue;
		}
		const literal = word.literal;
		if (isNone(literal)) return {
			kind: "next",
			index
		};
		const value = literal.value;
		if (option) {
			if (value === "--") {
				options = false;
				index += 1;
				continue;
			}
			if (value === "-") {
				if (!spec.dashAlone) return {
					kind: "next",
					index
				};
				index += 1;
				continue;
			}
			if (value.startsWith("--")) {
				const equals = value.indexOf("=");
				const resolved = longOption(spec, equals === -1 ? value.slice(2) : value.slice(2, equals));
				if (resolved === "unknown") return {
					kind: "unknown",
					index
				};
				if (resolved === "split") return splitStep(words, index, equals === -1 ? void 0 : value.slice(equals + 1));
				if (equals === -1 && resolved === "argument") {
					if (mayNotBeOneWord(words[index + 1])) return {
						kind: "unknown",
						index
					};
					index += 2;
				} else index += 1;
				continue;
			}
			let consumed = 1;
			for (let k = 1; k < value.length; k += 1) {
				const short = value[k];
				if (spec.splitShort.includes(short)) return splitStep(words, index, k === value.length - 1 ? void 0 : value.slice(k + 1));
				if (spec.keepShort.includes(short)) return { kind: "keep" };
				if (spec.short.includes(short)) {
					if (k === value.length - 1) consumed = 2;
					break;
				}
				if (!spec.flags.includes(short)) return {
					kind: "unknown",
					index
				};
			}
			if (consumed === 2 && mayNotBeOneWord(words[index + 1])) return {
				kind: "unknown",
				index
			};
			index += consumed;
			continue;
		}
		if (value === "-" && spec.dashAlone) {
			index += 1;
			continue;
		}
		return {
			kind: "next",
			index
		};
	}
	return {
		kind: "next",
		index
	};
};
const MAX_SPLITS = 16;
const splitWords = (step) => {
	const { start, end } = step.word;
	return splitEnvString(step.text)?.map(({ raw, value }) => ShellWord.make({
		start,
		end,
		raw,
		parts: [value === void 0 ? ShellOpaquePart.make({
			start,
			end,
			raw,
			substitutions: []
		}) : ShellSingleQuotedPart.make({
			start,
			end,
			raw,
			value
		})]
	}));
};
var ShellCommand = class ShellCommand extends Class("ShellCommand")({
	segment: ShellSegment,
	name: Option(String$1),
	args: ArraySchema(ShellWord),
	wrappers: ArraySchema(String$1),
	evaluated: ArraySchema(ShellWord)
}) {
	static wrapperNames = [...WRAPPERS.keys()];
	static reservedWords = SHELL_RESERVED_WORDS;
	get assignmentBuiltin() {
		if (isNone(this.name)) return none$1();
		const words = this.segment.words;
		const word = words[words.length - this.args.length - 1];
		return readAssignmentBuiltin(this.name.value, word, this.args, this.wrappers.length > 0);
	}
	static commandString(command, vars = NO_VARS) {
		const string = readCommandString(command, vars);
		return string.kind === "read" ? some(string.script) : none$1();
	}
	static splitString(text) {
		return map$3(fromUndefinedOr(splitEnvString(text)), (words) => words.map(({ raw, value }) => ({
			raw,
			value: fromUndefinedOr(value)
		})));
	}
	static fromSegment(segment) {
		const { command, words } = resolve(segment, segment.words);
		if (!namesDescriptor(command)) return command;
		const { held, named, without, every } = readings(segment);
		const harmless = every[0] !== void 0 && named.includes(every[0]);
		if (sameWord(words[0], without[0]) && (harmless || sameWord(words[0], every[0])) && !words.some((word) => held.has(word))) return command;
		const { evaluated, wrappers } = command;
		const args = [
			words,
			without,
			every
		].find((each) => each.length > 0) ?? [];
		return ShellCommand.make({
			segment,
			name: none$1(),
			args,
			wrappers,
			evaluated
		});
	}
};
const readings = (segment) => {
	const held = descriptorWords(segment);
	const named = segment.redirections.flatMap(variableWord);
	return {
		held,
		named,
		words: resolve(segment, segment.words).words,
		without: resolve(segment, segment.words.filter((each) => !held.has(each))).words,
		every: resolve(segment, [...segment.words, ...named].sort((a, b) => a.start - b.start)).words
	};
};
const resolve = (segment, segmentWords) => {
	let words = segmentWords;
	let splits = 0;
	const wrappers = [];
	const evaluated = [];
	const resolved = (name, args, word) => ({
		command: ShellCommand.make({
			segment,
			name,
			args,
			wrappers,
			evaluated
		}),
		words: word === void 0 ? args : [word, ...args]
	});
	let from = 0;
	if (segment.role === "casePattern") return resolved(none$1(), []);
	if (segment.role === "conditional") {
		let close = 0;
		while (close < words.length && keyword(words[close]) !== "]]") close += 1;
		for (let k = 0; k <= close && k < words.length; k += 1) evaluated.push(words[k]);
		if (close >= words.length - 1) return resolved(none$1(), []);
		from = close + 1;
	}
	const prefixes = prefixesOf(segment);
	let index = skipPrefix(words, from, evaluated, prefixes);
	for (;;) {
		const word = words[index];
		if (word === void 0) {
			for (let k = from; k < words.length; k += 1) {
				const test = conditionalName(words[k]);
				if (test !== void 0) return resolved(some(test), words.slice(k + 1), words[k]);
			}
			return resolved(none$1(), []);
		}
		const literal = word.literal;
		if (isNone(literal)) return resolved(none$1(), words.slice(index));
		const spec = WRAPPERS.get(basename(literal.value));
		if (spec === void 0) return resolved(literal, words.slice(index + 1), word);
		let step = skipOptions(words, index + 1, spec);
		while (step.kind === "split") {
			splits += 1;
			const split = splits > MAX_SPLITS ? void 0 : splitWords(step);
			if (split === void 0) step = {
				kind: "unknown",
				index: step.index
			};
			else {
				words = split.concat(words.slice(step.next));
				step = skipOptions(words, 0, spec);
			}
		}
		if (step.kind === "keep") return resolved(literal, words.slice(index + 1), word);
		wrappers.push(literal.value);
		if (step.kind === "unknown") return resolved(none$1(), words.slice(step.index));
		from = step.index;
		index = basename(literal.value) === "time" ? skipPrefix(words, step.index, evaluated, prefixes) : step.index;
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellComment.js
var ShellComment = class extends Class("ShellComment")({
	text: String$1,
	start: Number$1,
	end: Number$1
}) {};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellDiagnostic.js
const ShellDiagnosticCode = Literals(SHELL_DIAGNOSTIC_CODES);
const MESSAGES = {
	UnterminatedSingleQuote: "single-quoted string is not closed",
	UnterminatedDoubleQuote: "double-quoted string is not closed",
	UnterminatedAnsiCQuote: "ANSI-C quoted string ($'…') is not closed",
	UnterminatedCommandSubstitution: "command substitution ($(…)) is not closed",
	UnterminatedBacktick: "backtick command substitution is not closed",
	UnterminatedProcessSubstitution: "process substitution is not closed",
	UnterminatedParameterExpansion: "braced parameter expansion is not closed",
	UnterminatedArrayAssignment: "array assignment is not closed",
	UnterminatedArithmetic: "arithmetic expression is not closed",
	UnterminatedSubscript: "array subscript ([ … ]) is not closed",
	ExpansionInHeredocDelimiter: "heredoc delimiter holds an expansion, so its body cannot be found",
	QuotedSubstitutionInExpansion: "a quoted or escaped $ or backtick inside an expansion may open a substitution bash still runs",
	QuotedCloserInExpansion: "a quoted run inside a double-quoted expansion holds syntax POSIX-mode bash would act on",
	UnterminatedHeredoc: "heredoc has no delimiter line",
	EmptyParameterExpansion: "parameter expansion is empty",
	InvalidAnsiCEscape: "escape names a code point above U+10FFFF",
	MissingRedirectionTarget: "redirection has no target",
	EmptyCommand: "control operator has no command before it",
	UnreadAlias: "alias use could not be expanded, so its command is not known",
	DiagnosticLimitReached: "too many diagnostics; the rest were dropped"
};
var ShellDiagnostic = class extends Class("ShellDiagnostic")({
	code: ShellDiagnosticCode,
	offset: Number$1,
	length: Number$1
}) {
	get message() {
		return MESSAGES[this.code];
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellFunction.js
var ShellFunction = class extends Class("ShellFunction")({
	name: String$1,
	start: Number$1,
	end: Number$1,
	parent: Option(Number$1),
	closed: Boolean$1
}) {};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellGroup.js
var ShellGroup = class extends Class("ShellGroup")({
	start: Number$1,
	end: Number$1,
	parent: Option(Number$1),
	closed: Boolean$1
}) {};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/internal/ansiC.js
const SIMPLE_ESCAPES = {
	a: "\x07",
	b: "\b",
	e: "\x1B",
	E: "\x1B",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "	",
	v: "\v",
	"\\": "\\",
	"'": "'",
	"\"": "\"",
	"?": "?"
};
const isOctal = (c) => c !== void 0 && c >= "0" && c <= "7";
const isHex = (c) => c !== void 0 && (c >= "0" && c <= "9" || c >= "a" && c <= "f" || c >= "A" && c <= "F");
const decodeAnsiC = (source, from, to) => {
	let value = "";
	const invalid = [];
	let run = from;
	let i = from;
	while (i < to) {
		if (source[i] !== "\\") {
			i += 1;
			continue;
		}
		value += source.slice(run, i);
		const next = i + 1 < to ? source[i + 1] : void 0;
		if (next === void 0) {
			value += "\\";
			i += 1;
			run = i;
			continue;
		}
		const simple = SIMPLE_ESCAPES[next];
		if (simple !== void 0) {
			value += simple;
			i += 2;
			run = i;
			continue;
		}
		if (isOctal(next)) {
			let j = i + 1;
			let code = 0;
			while (j < to && j < i + 4 && isOctal(source[j])) {
				code = code * 8 + (source.charCodeAt(j) - 48);
				j += 1;
			}
			code &= 255;
			if (code === 0) return {
				value,
				invalid
			};
			value += String.fromCharCode(code);
			i = j;
			run = i;
			continue;
		}
		if (next === "x" || next === "u" || next === "U") {
			const max = next === "x" ? 2 : next === "u" ? 4 : 8;
			let j = i + 2;
			while (j < to && j < i + 2 + max && isHex(source[j])) j += 1;
			if (j === i + 2) {
				value += source.slice(i, j);
				i = j;
				run = i;
				continue;
			}
			const code = Number.parseInt(source.slice(i + 2, j), 16);
			if (code === 0) return {
				value,
				invalid
			};
			if (code > 1114111) {
				invalid.push({
					offset: i,
					length: j - i
				});
				value += source.slice(i, j);
			} else value += String.fromCodePoint(code);
			i = j;
			run = i;
			continue;
		}
		if (next === "c") {
			const target = i + 2 < to ? source[i + 2] : void 0;
			if (target === void 0) {
				value += "\\c";
				i += 2;
				run = i;
				continue;
			}
			const code = target === "?" ? 127 : target.toUpperCase().charCodeAt(0) & 31;
			if (code === 0) return {
				value,
				invalid
			};
			value += String.fromCharCode(code);
			i += 3;
			run = i;
			continue;
		}
		value += `\\${next}`;
		i += 2;
		run = i;
	}
	value += source.slice(run, to);
	return {
		value,
		invalid
	};
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/internal/heredoc.js
const endsWord = (source, i) => {
	switch (source[i]) {
		case " ":
		case "	":
		case "\n":
		case ";":
		case "&":
		case "|":
		case "(":
		case ")":
		case "<":
		case ">": return true;
		case "\r": return source[i + 1] === "\n";
		default: return false;
	}
};
const readHeredocDelimiter = (source, i, limit) => {
	let delimiter = "";
	let quoted = false;
	let j = skipContinuations(source, i, limit);
	const opaque = () => ({
		delimiter,
		quoted,
		end: j,
		opaque: true
	});
	const opensProcess = (at) => {
		const c = source[at];
		if (c !== "<" && c !== ">") return false;
		const open = skipContinuations(source, at + 1, limit);
		return open < limit && source[open] === "(";
	};
	const opensDollar = (at) => {
		const open = skipContinuations(source, at + 1, limit);
		if (open >= limit) return false;
		const c = source[open];
		return c === "(" || c === "{" || c === "[";
	};
	while (j < limit && !endsWord(source, j)) {
		const c = source[j];
		if (c === "`" || c === "$" && opensDollar(j)) return opaque();
		if (c === "$") {
			const open = skipContinuations(source, j + 1, limit);
			if (open < limit && source[open] === "'") {
				quoted = true;
				let close = open + 1;
				while (close < limit && source[close] !== "'") close += source[close] === "\\" ? 2 : 1;
				const stop = Math.min(close, limit);
				delimiter += decodeAnsiC(source, open + 1, stop).value;
				j = stop === limit ? limit : stop + 1;
				continue;
			}
			if (open < limit && source[open] === "\"") {
				j = open;
				continue;
			}
		}
		if (c === "'") {
			quoted = true;
			const close = source.indexOf("'", j + 1);
			const stop = close === -1 || close >= limit ? limit : close;
			delimiter += source.slice(j + 1, stop);
			j = stop === limit ? limit : stop + 1;
			continue;
		}
		if (c === "\"") {
			quoted = true;
			j += 1;
			while (j < limit && source[j] !== "\"") {
				const d = source[j];
				const next = source[j + 1];
				if (d === "`" || d === "$" && opensDollar(j)) return opaque();
				if (d === "\\" && j + 1 < limit && next === "\n") {
					j += 2;
					continue;
				}
				if (d === "\\" && j + 1 < limit && (next === "\"" || next === "\\" || next === "$" || next === "`")) {
					delimiter += next;
					j += 2;
					continue;
				}
				delimiter += d;
				j += 1;
			}
			if (j < limit) j += 1;
			continue;
		}
		if (c === "\\") {
			if (source[j + 1] === "\n" && j + 1 < limit) {
				j += 2;
				continue;
			}
			quoted = true;
			if (j + 1 < limit) delimiter += source[j + 1];
			j += 2;
			continue;
		}
		delimiter += c;
		j += 1;
	}
	if (j < limit && opensProcess(j)) return opaque();
	if (delimiter === "" && !quoted) return void 0;
	return {
		delimiter,
		quoted,
		end: Math.min(j, limit),
		opaque: false
	};
};
const stripLeadingTabs = (line) => {
	let k = 0;
	while (k < line.length && line.charCodeAt(k) === 9) k += 1;
	return k === 0 ? line : line.slice(k);
};
const endsInContinuation = (source, lineStart, lineEnd) => {
	let count = 0;
	for (let k = lineEnd - 1; k >= lineStart && source[k] === "\\"; k -= 1) count += 1;
	return count % 2 === 1;
};
const consumeHeredocBodies = (source, p, limit, pending) => {
	const bodies = [];
	let position = p;
	for (const { delimiter, stripTabs, quoted } of pending) {
		const bodyStart = position;
		let lineStart = position;
		let found = false;
		while (lineStart < limit) {
			let newline = source.indexOf("\n", lineStart);
			let lineEnd = newline === -1 || newline >= limit ? limit : newline;
			let line = source.slice(lineStart, lineEnd);
			if (!quoted && lineEnd < limit && endsInContinuation(source, lineStart, lineEnd)) {
				const pieces = [];
				let physicalStart = lineStart;
				while (lineEnd < limit && endsInContinuation(source, physicalStart, lineEnd)) {
					pieces.push(source.slice(physicalStart, lineEnd - 1));
					physicalStart = lineEnd + 1;
					newline = source.indexOf("\n", physicalStart);
					lineEnd = newline === -1 || newline >= limit ? limit : newline;
				}
				pieces.push(source.slice(physicalStart, lineEnd));
				line = pieces.join("");
			}
			if (line.endsWith("\r")) line = line.slice(0, -1);
			if (stripTabs) line = stripLeadingTabs(line);
			if (line === delimiter) {
				bodies.push({
					start: bodyStart,
					end: lineStart,
					terminated: true
				});
				position = lineEnd === limit ? limit : lineEnd + 1;
				found = true;
				break;
			}
			lineStart = lineEnd === limit ? limit : lineEnd + 1;
		}
		if (!found) {
			bodies.push({
				start: bodyStart,
				end: limit,
				terminated: false
			});
			position = limit;
		}
	}
	return {
		next: position,
		bodies
	};
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/internal/nested.js
const GROUP = 1;
const DQUOTE = 3;
const SQUOTE = 4;
const ANSIC = 5;
const ARITH_PAREN = 9;
const EXPANSION_SQUOTE = 11;
const EXPANSION_ANSIC = 12;
const CASE = 13;
const CS_SUBJECT = 0;
const CS_WORD = 1;
const CS_AFTER = 2;
const CS_PATTERN = 3;
const CS_BODY = 4;
const F_KIND = 0;
const F_START = 1;
const F_OPEN = 2;
const F_RECORD = 3;
const F_COUNTED = 4;
const F_QUOTED = 5;
const F_LITERAL = 6;
const F_CASE = 7;
const FRAME = 8;
const E_OPENING = 0;
const E_IN_DOUBLE_QUOTES = 1;
const E_START = 2;
const E_BODY_START = 3;
const E_END = 4;
const E_ARITHMETIC = 5;
const ENTRY = 6;
const O_DOLLAR = 0;
const O_BACKTICK = 1;
const O_PROCESS_IN = 2;
const O_PROCESS_OUT = 3;
const expandsQuotes = (kind) => kind === 2 || kind === 7 || kind === 8 || kind === ARITH_PAREN || kind === 10;
const holdsDollarOrBacktick = (source, from, to) => {
	for (let i = from; i < to; i += 1) {
		const c = source[i];
		if (c === "$" || c === "`") return true;
	}
	return false;
};
const ansiCRunHoldsOpener = (source, from, to) => {
	const { value } = decodeAnsiC(source, from, to);
	return value.includes("$") || value.includes("`");
};
const isNameOrDigit = (c) => c !== void 0 && (c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c >= "0" && c <= "9" || c === "_");
const isLiteralDollar = (source, at, limit) => {
	const next = skipContinuations(source, at + 1, limit);
	const c = next < limit ? source[next] : void 0;
	return c === void 0 || !(isNameOrDigit(c) || "@*#?!-({[".includes(c));
};
const posixReadingDiffers = (source, from, to) => {
	const open = [];
	for (let i = from; i < to; i += 1) {
		const c = source[i];
		const top = open[open.length - 1];
		if (c === "\\") i += 1;
		else if (c === "\"") {
			if (top === "\"") open.pop();
			else open.push("\"");
		} else if (c === "}" || c === "]") {
			if (top === c) open.pop();
			else if (top !== "\"") return true;
		} else if (c === "$") {
			const next = skipContinuations(source, i + 1, to);
			if (next < to && (source[next] === "{" || source[next] === "[")) {
				open.push(source[next] === "{" ? "}" : "]");
				i = next;
			}
		}
	}
	return open.length > 0;
};
const backtickBody = (source, from, to, inDoubleQuotes) => {
	let out = "";
	let run = from;
	let i = from;
	while (i < to) {
		if (source[i] !== "\\" || i + 1 >= to) {
			i += 1;
			continue;
		}
		const next = source[i + 1];
		if (next === "$" || next === "`" || next === "\\" || inDoubleQuotes && next === "\"") {
			out += source.slice(run, i) + next;
			i += 2;
			run = i;
		} else i += 2;
	}
	return out + source.slice(run, to);
};
const isNameStart$1 = (c) => c !== void 0 && (c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c === "_");
const isNameChar$1 = (c) => isNameStart$1(c) || c !== void 0 && c >= "0" && c <= "9";
const isBlank = (c) => c === " " || c === "	" || c === "\n";
const wordAt = (source, i, limit, word) => {
	if (i + word.length > limit || !source.startsWith(word, i)) return false;
	const after = source[i + word.length];
	return i + word.length === limit || isBlank(after) || after === ";" || after === "&" || after === "|" || after === ")" || after === "<" || after === ">";
};
const KEEPS_COMMAND_POSITION = /* @__PURE__ */ new Set([
	"then",
	"do",
	"else",
	"elif",
	"if",
	"while",
	"until",
	"{",
	"!",
	"time"
]);
const commandStart = (source, i, bodyStart) => {
	let at = i;
	while (at > bodyStart && (source[at - 1] === " " || source[at - 1] === "	")) at -= 1;
	if (at === bodyStart) return true;
	const prev = source[at - 1];
	if ((prev === "&" || prev === "|") && (source[at - 2] === ">" || source[at - 2] === "<")) return false;
	if (prev === "\n" || prev === ";" || prev === "&" || prev === "|" || prev === "(" || prev === ")") return true;
	if (at === i) return false;
	let from = at;
	while (from > bodyStart && at - from < 5 && !isBlank(source[from - 1]) && source[from - 1] !== ";") from -= 1;
	if (from > bodyStart && !isBlank(source[from - 1]) && source[from - 1] !== ";") return false;
	return KEEPS_COMMAND_POSITION.has(source.slice(from, at));
};
const isCommentStart = (source, i, bodyStart) => {
	let at = i;
	for (;;) {
		if (at === bodyStart) return true;
		if (source[at - 1] !== "\n") break;
		let backslashes = 0;
		for (let k = at - 2; k >= bodyStart && source[k] === "\\"; k -= 1) backslashes += 1;
		if (backslashes % 2 === 0) return true;
		at -= 2;
	}
	const prev = source[at - 1];
	return prev === " " || prev === "	" || prev === ";" || prev === "&" || prev === "|" || prev === "(" || prev === ")";
};
const INITIAL = 16;
let spareFrames;
let spareEntries;
const spare = (buffer, count, fields) => buffer.length > fields * INITIAL && count * fields * 4 < buffer.length ? void 0 : buffer;
const scanNested = (source, start, limit, root, inDoubleQuotes = false) => {
	let frames = spareFrames ?? /* @__PURE__ */ new Int32Array(128);
	spareFrames = void 0;
	let depth = 0;
	let deepest = 0;
	const kindAt = (at) => frames[at * FRAME + F_KIND];
	const topKind = () => kindAt(depth - 1);
	const field = (at, offset) => frames[at * FRAME + offset];
	const frame = (kind, at, bodyStart, record, raises, quotedHere, literal, caseState = -1) => {
		if ((depth + 1) * FRAME > frames.length) {
			const grown = new Int32Array(frames.length * 2);
			grown.set(frames);
			frames = grown;
		}
		const base = depth * FRAME;
		frames[base + F_KIND] = kind;
		frames[base + F_START] = at;
		frames[base + F_OPEN] = bodyStart;
		frames[base + F_RECORD] = record;
		frames[base + F_COUNTED] = raises ? 1 : 0;
		frames[base + F_QUOTED] = quotedHere ? 1 : 0;
		frames[base + F_LITERAL] = literal;
		frames[base + F_CASE] = caseState;
		depth += 1;
		if (depth > deepest) deepest = depth;
	};
	frame(root, start, start, -1, false, inDoubleQuotes && root !== 0 && root !== 6, -1);
	let entries = spareEntries ?? /* @__PURE__ */ new Int32Array(96);
	spareEntries = void 0;
	let entryCount = 0;
	const quoted = [];
	const closers = [];
	const recordsQuoted = root !== 0 && root !== 6;
	let substDepth = 0;
	let rootArithmetic = root === 7 || root === 8 || root === 10;
	let pending = [];
	let i = start;
	const push = (kind, at, opener, opening = -1, openedInDoubleQuotes = false) => {
		let record = -1;
		let raises = false;
		if (opening !== -1) {
			if (substDepth === 0) {
				if ((entryCount + 1) * ENTRY > entries.length) {
					const grown = new Int32Array(entries.length * 2);
					grown.set(entries);
					entries = grown;
				}
				record = entryCount;
				const base = entryCount * ENTRY;
				entries[base + E_OPENING] = opening;
				entries[base + E_IN_DOUBLE_QUOTES] = openedInDoubleQuotes ? 1 : 0;
				entries[base + E_START] = at;
				entries[base + E_BODY_START] = at + opener;
				entries[base + E_END] = -1;
				entries[base + E_ARITHMETIC] = 0;
				entryCount += 1;
			}
			if (kind !== 7) {
				substDepth += 1;
				raises = true;
			}
		}
		const inherits = field(depth - 1, F_QUOTED) === 1;
		frame(kind, at, at + opener, record, raises, kind === DQUOTE ? true : kind === 0 || kind === GROUP || kind === 6 ? false : inherits, kind === DQUOTE && expandsQuotes(topKind()) ? 0 : -1);
	};
	const pop = (closerEnd) => {
		depth -= 1;
		const kind = kindAt(depth);
		const record = field(depth, F_RECORD);
		const raised = field(depth, F_COUNTED) === 1;
		if (depth === 0) return true;
		if (raised) substDepth -= 1;
		if (record !== -1) {
			entries[record * ENTRY + E_END] = closerEnd;
			if (kind === 7) entries[record * ENTRY + E_ARITHMETIC] = 1;
		}
		return false;
	};
	const singleQuote = () => {
		push(expandsQuotes(topKind()) ? EXPANSION_SQUOTE : SQUOTE, i, 1);
		i += 1;
	};
	const closeQuotedRun = (end) => {
		const at = depth - 1;
		if (!recordsQuoted || substDepth !== 0) return;
		const from = field(at, F_OPEN);
		if (holdsDollarOrBacktick(source, from, end - 1) || kindAt(at) === EXPANSION_ANSIC && ansiCRunHoldsOpener(source, from, end - 1)) quoted.push({
			start: field(at, F_START),
			end
		});
		if (field(at, F_QUOTED) === 1 && posixReadingDiffers(source, from, end - 1)) closers.push({
			start: field(at, F_START),
			end
		});
	};
	const escapeInExpansion = () => {
		const next = source[i + 1];
		if (recordsQuoted && substDepth === 0 && (next === "$" || next === "`")) quoted.push({
			start: i,
			end: i + 2
		});
		i += 2;
	};
	const literalInDoubleQuotes = () => {
		const slot = (depth - 1) * FRAME + F_LITERAL;
		if (frames[slot] === 0) frames[slot] = 1;
	};
	const closeDoubleQuotedRun = (end) => {
		const at = depth - 1;
		if (field(at, F_LITERAL) === 1 && recordsQuoted && substDepth === 0) quoted.push({
			start: field(at, F_START),
			end
		});
	};
	const dollar = (allowAnsiC, inDoubleQuotes) => {
		const open = skipContinuations(source, i + 1, limit);
		const next = open < limit ? source[open] : void 0;
		const opener = open + 1 - i;
		if (next === "(") {
			const inner = skipContinuations(source, open + 1, limit);
			if (inner < limit && source[inner] === "(") {
				push(7, i, opener, O_DOLLAR, inDoubleQuotes);
				i = inner + 1;
			} else {
				push(0, i, opener, O_DOLLAR, inDoubleQuotes);
				i = open + 1;
			}
		} else if (next === "{") {
			push(2, i, opener);
			i = open + 1;
		} else if (next === "[") {
			push(10, i, opener);
			i = open + 1;
		} else if (next === "'" && allowAnsiC) {
			push(expandsQuotes(topKind()) ? EXPANSION_ANSIC : ANSIC, i, opener);
			i = open + 1;
		} else {
			if (next === "\\" && open + 1 < limit && source[open + 1] === "(" && expandsQuotes(topKind()) && recordsQuoted && substDepth === 0) quoted.push({
				start: i,
				end: open + 2
			});
			i += 1;
		}
	};
	const backtick = (inDoubleQuotes) => {
		push(6, i, 1, O_BACKTICK, inDoubleQuotes);
		i += 1;
	};
	const process = () => {
		const c = source[i];
		if (c !== "<" && c !== ">") return false;
		const open = skipContinuations(source, i + 1, limit);
		if (open >= limit || source[open] !== "(") return false;
		push(0, i, open + 1 - i, c === "<" ? O_PROCESS_IN : O_PROCESS_OUT);
		i = open + 1;
		return true;
	};
	while (i < limit) {
		const top = topKind();
		const c = source[i];
		if (top === SQUOTE || top === EXPANSION_SQUOTE) {
			const close = source.indexOf("'", i);
			if (close === -1 || close >= limit) {
				i = limit;
				break;
			}
			i = close + 1;
			if (top === EXPANSION_SQUOTE) closeQuotedRun(i);
			pop(i);
			continue;
		}
		if (top === ANSIC || top === EXPANSION_ANSIC) {
			if (c === "\\") i += 2;
			else if (c === "'") {
				i += 1;
				if (top === EXPANSION_ANSIC) closeQuotedRun(i);
				pop(i);
			} else i += 1;
			continue;
		}
		if (top === 6) {
			if (c === "\\") i += 2;
			else if (c === "`") {
				i += 1;
				if (pop(i)) return finish(i, true, false);
			} else i += 1;
			continue;
		}
		if (top === DQUOTE) {
			if (c === "\\") {
				const next = source[i + 1];
				if (next === "$" || next === "`") literalInDoubleQuotes();
				i += 2;
			} else if (c === "\"") {
				i += 1;
				closeDoubleQuotedRun(i);
				pop(i);
			} else if (c === "$") {
				const next = skipContinuations(source, i + 1, limit);
				if (next < limit && source[next] === "$") i = next + 1;
				else {
					if (isLiteralDollar(source, i, limit)) literalInDoubleQuotes();
					dollar(false, true);
				}
			} else if (c === "`") backtick(true);
			else i += 1;
			continue;
		}
		if (top === 2) {
			if (c === "\\") escapeInExpansion();
			else if (c === "}") {
				i += 1;
				if (pop(i)) return finish(i, true, false);
			} else if (c === "'") singleQuote();
			else if (c === "\"") {
				push(DQUOTE, i, 1);
				i += 1;
			} else if (c === "$") dollar(true, false);
			else if (c === "`") backtick(false);
			else if (!process()) i += 1;
			continue;
		}
		if (top === 10) {
			switch (c) {
				case "\\":
					escapeInExpansion();
					break;
				case "'":
					singleQuote();
					break;
				case "\"":
					push(DQUOTE, i, 1);
					i += 1;
					break;
				case "`":
					backtick(false);
					break;
				case "$":
					dollar(true, false);
					break;
				case "[":
					push(10, i, 1);
					i += 1;
					break;
				case "]":
					i += 1;
					if (pop(i)) return finish(i, true, false);
					break;
				default: i += 1;
			}
			continue;
		}
		if (top === 7 || top === 8 || top === ARITH_PAREN) {
			switch (c) {
				case "\\":
					escapeInExpansion();
					break;
				case "'":
					singleQuote();
					break;
				case "\"":
					push(DQUOTE, i, 1);
					i += 1;
					break;
				case "`":
					backtick(false);
					break;
				case "$":
					dollar(true, false);
					break;
				case "(":
					push(ARITH_PAREN, i, 1);
					i += 1;
					break;
				case ")":
					if (top === ARITH_PAREN) {
						i += 1;
						pop(i);
					} else if (i + 1 < limit && source[i + 1] === ")") {
						i += 2;
						if (pop(i)) return finish(i, true, false);
					} else if (depth === 1 && top === 8) return finish(i + 1, false, true);
					else {
						frames[(depth - 1) * FRAME + F_KIND] = top === 7 ? 0 : GROUP;
						frames[(depth - 1) * FRAME + F_QUOTED] = 0;
						if (depth === 1) rootArithmetic = false;
						i += 1;
					}
					break;
				default: i += 1;
			}
			continue;
		}
		if (top === CASE) {
			const slot = (depth - 1) * FRAME + F_CASE;
			const state = frames[slot];
			const blank = isBlank(c);
			if (c === ")" && state !== CS_PATTERN) {
				pop(i);
				continue;
			}
			if (state === CS_SUBJECT) {
				if (!blank) frames[slot] = CS_WORD;
			} else if (state === CS_WORD) {
				if (blank) frames[slot] = CS_AFTER;
			} else if (state === CS_AFTER) {
				if (!blank) {
					if (wordAt(source, i, limit, "in") && isBlank(source[i + 2])) {
						frames[slot] = CS_PATTERN;
						i += 2;
					} else pop(i);
					continue;
				}
			} else if (state === CS_PATTERN) {
				if (c === "(" || c === "|") {
					i += 1;
					continue;
				}
				if (c === ")") {
					frames[slot] = CS_BODY;
					i += 1;
					continue;
				}
				if (wordAt(source, i, limit, "esac") && isCommentStart(source, i, field(depth - 1, F_OPEN))) {
					i += 4;
					pop(i);
					continue;
				}
			} else if (c === ";" && (source[i + 1] === ";" || source[i + 1] === "&")) {
				i += 2;
				frames[slot] = CS_PATTERN;
				continue;
			} else if (wordAt(source, i, limit, "esac") && commandStart(source, i, field(depth - 1, F_OPEN))) {
				i += 4;
				pop(i);
				continue;
			}
		}
		switch (c) {
			case ")":
				i += 1;
				if (pop(i)) return finish(i, true, false);
				break;
			case "(": {
				const second = skipContinuations(source, i + 1, limit);
				if (second < limit && source[second] === "(") {
					push(8, i, second + 1 - i);
					i = second + 1;
				} else {
					push(GROUP, i, 1);
					i += 1;
				}
				break;
			}
			case "'":
				push(SQUOTE, i, 1);
				i += 1;
				break;
			case "\"":
				push(DQUOTE, i, 1);
				i += 1;
				break;
			case "`":
				backtick(false);
				break;
			case "\\":
				i += 2;
				break;
			case "$":
				dollar(true, false);
				break;
			case "#":
				if (isCommentStart(source, i, field(depth - 1, F_OPEN))) {
					const newline = source.indexOf("\n", i);
					i = newline === -1 || newline >= limit ? limit : newline;
				} else i += 1;
				break;
			case ">":
				if (!process()) i += 1;
				break;
			case "<": {
				if (process()) break;
				const second = skipContinuations(source, i + 1, limit);
				if (second >= limit || source[second] !== "<") {
					i += 1;
					break;
				}
				const third = skipContinuations(source, second + 1, limit);
				if (third < limit && source[third] === "<") {
					i = third + 1;
					break;
				}
				const stripTabs = third < limit && source[third] === "-";
				let j = stripTabs ? third + 1 : third;
				for (;;) if (j < limit && (source[j] === " " || source[j] === "	")) j += 1;
				else if (j + 1 < limit && source[j] === "\\" && source[j + 1] === "\n") j += 2;
				else break;
				const word = readHeredocDelimiter(source, j, limit);
				if (word === void 0 || word.opaque) {
					i = j;
					break;
				}
				pending.push({
					delimiter: word.delimiter,
					stripTabs,
					quoted: word.quoted
				});
				i = word.end;
				break;
			}
			case "\n":
				i += 1;
				if (pending.length > 0) {
					i = consumeHeredocBodies(source, i, limit, pending).next;
					pending = [];
				}
				break;
			default: if (c === "c" && (top !== CASE || field(depth - 1, F_CASE) === CS_BODY) && wordAt(source, i, limit, "case") && isBlank(source[i + 4]) && commandStart(source, i, field(depth - 1, F_OPEN))) {
				frame(CASE, i, i + 4, -1, false, false, -1, CS_SUBJECT);
				i += 4;
			} else if (isNameStart$1(c) && isCommentStart(source, i, field(depth - 1, F_OPEN))) {
				let j = skipContinuations(source, i + 1, limit);
				while (j < limit && isNameChar$1(source[j])) j = skipContinuations(source, j + 1, limit);
				if (j < limit && source[j] === "[") {
					push(10, j, 1);
					i = j + 1;
				} else i = j;
			} else i += 1;
		}
	}
	return finish(limit, false, false);
	function finish(end, terminated, demoted) {
		const complete = [];
		for (let base = 0; base < entryCount * ENTRY; base += ENTRY) {
			const entryEnd = entries[base + E_END];
			if (entryEnd === -1 || entries[base + E_ARITHMETIC] === 1) continue;
			const entryStart = entries[base + E_START];
			const bodyStart = entries[base + E_BODY_START];
			const bodyEnd = entryEnd - 1;
			const opening = entries[base + E_OPENING];
			if (opening === O_PROCESS_IN || opening === O_PROCESS_OUT) complete.push({
				kind: "processSubstitution",
				direction: opening === O_PROCESS_IN ? "<" : ">",
				start: entryStart,
				end: entryEnd,
				bodyStart,
				bodyEnd
			});
			else complete.push({
				kind: "commandSubstitution",
				style: opening === O_BACKTICK ? "backtick" : "dollar",
				start: entryStart,
				end: entryEnd,
				bodyStart,
				bodyEnd,
				body: opening === O_BACKTICK ? backtickBody(source, bodyStart, bodyEnd, entries[base + E_IN_DOUBLE_QUOTES] === 1) : source.slice(bodyStart, bodyEnd)
			});
		}
		spareFrames = spare(frames, deepest, FRAME);
		spareEntries = spare(entries, entryCount, ENTRY);
		const keepsQuoted = root === 2 || rootArithmetic && !demoted;
		return {
			end: Math.min(end, limit),
			terminated,
			arithmetic: rootArithmetic && !demoted,
			demoted,
			substitutions: complete,
			quoted: keepsQuoted ? quoted : [],
			closers: keepsQuoted ? closers : []
		};
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/internal/lexer.js
const NORMAL = 0;
const ASSIGNMENT_VALUE = 1;
const TILDE_NONE = -1;
const TILDE_SUBSCRIPTED = -2;
const TILDE_VALUE = -3;
const isNameStart = (c) => c !== void 0 && (c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c === "_");
const isNameChar = (c) => isNameStart(c) || c !== void 0 && c >= "0" && c <= "9";
const isDigit = (c) => c !== void 0 && c >= "0" && c <= "9";
const isSpecialParameter = (c) => c === "*" || c === "@" || c === "#" || c === "?" || c === "-" || c === "$" || c === "!";
const MAX_DIAGNOSTICS = 1e3;
const PRECEDES_ASSIGNMENT = /* @__PURE__ */ new Set([...SHELL_RESERVED_WORDS, "time"]);
const ASSIGNMENT_BUILTINS = /* @__PURE__ */ new Set([
	"declare",
	"typeset",
	"local",
	"export",
	"readonly",
	"alias",
	"eval",
	"let"
]);
const assignsArray = (text) => {
	let i = 0;
	if (!isNameStart(text[i])) return false;
	while (isNameChar(text[i])) i += 1;
	if (text[i] === "[") {
		let depth = 0;
		for (; i < text.length; i += 1) {
			const c = text[i];
			if (c === "\\") i += 1;
			else if (c === "'") {
				const close = text.indexOf("'", i + 1);
				if (close === -1) return false;
				i = close;
			} else if (c === "\"") {
				i += 1;
				while (i < text.length && text[i] !== "\"") i += text[i] === "\\" ? 2 : 1;
				if (i >= text.length) return false;
			} else if (c === "[") depth += 1;
			else if (c === "]") {
				depth -= 1;
				if (depth === 0) break;
			}
		}
		if (depth !== 0) return false;
		i += 1;
	}
	const operator = text.slice(i);
	return operator === "=" || operator === "+=";
};
const FOLLOWS_NOTHING = 0;
const FOLLOWS_TIME = 1;
const FOLLOWS_TIME_OPTION = 2;
const FOLLOWS_NAMER = 3;
const FOLLOWS_LOOP = 4;
const FOLLOWS_CLOSED = 5;
const CASE_SUBJECT = 0;
const CASE_IN = 1;
const CASE_PATTERN = 2;
const CASE_BODY = 3;
const COMPOUND_BRACE = 0;
const COMPOUND_IF = 1;
const COMPOUND_LOOP = 2;
const COMPOUND_CASE = 3;
const COMPOUND_GROUP = 4;
const COMPOUND_OPENERS = /* @__PURE__ */ new Map([
	["{", COMPOUND_BRACE],
	["if", COMPOUND_IF],
	["while", COMPOUND_LOOP],
	["until", COMPOUND_LOOP],
	["for", COMPOUND_LOOP],
	["select", COMPOUND_LOOP]
]);
const COMPOUND_CLOSERS = /* @__PURE__ */ new Map([
	["}", COMPOUND_BRACE],
	["fi", COMPOUND_IF],
	["done", COMPOUND_LOOP]
]);
const pipes = (operator) => operator === "|" || operator === "|&";
const keywordOf = (source, word) => {
	const [only, ...rest] = word.parts;
	if (only === void 0 || rest.length > 0 || only.kind !== "bare") return void 0;
	return only.value === removeContinuations(source.slice(only.start, only.end)) ? only.value : void 0;
};
const collectSubstitutions = (part, out) => {
	switch (part.kind) {
		case "commandSubstitution":
		case "processSubstitution":
			out.push(part);
			break;
		case "variable":
		case "arithmetic":
		case "brace":
		case "opaque":
			for (const inner of part.substitutions) out.push(inner);
			break;
		case "doubleQuoted": for (const expansion of part.expansions) if (expansion.kind === "commandSubstitution") out.push(expansion);
		else for (const inner of expansion.substitutions) out.push(inner);
	}
};
const NO_SUBSTITUTIONS = [];
const isTildeUserChar = (c) => isNameChar(c) || c === "." || c === "-";
const bareValue = (source, from, to) => {
	let value = "";
	let run = from;
	let i = from;
	while (i < to) {
		if (source[i] !== "\\") {
			i += 1;
			continue;
		}
		value += source.slice(run, i);
		if (i + 1 >= to) {
			value += "\\";
			i += 1;
		} else if (source[i + 1] === "\n") i += 2;
		else {
			value += source[i + 1];
			i += 2;
		}
		run = i;
	}
	return value + source.slice(run, to);
};
const lex = (source) => new Lexer(source).run();
const BRACE_OPEN = 0;
const BRACE_SEPARATOR = 1;
const BRACE_CLOSE = 2;
const ENDS_WORD = /[ \t\n;&|()<>]/;
var Lexer = class {
	source;
	length;
	segments = [];
	comments = [];
	diagnostics = [];
	pending = [];
	current = void 0;
	awaiting = void 0;
	depth = 0;
	bracketFailUntil = -1;
	arithmeticFailUntil = -1;
	heredocOffUntil = -1;
	diagnosticsDropped = false;
	follows = FOLLOWS_NOTHING;
	conditional = false;
	conditionalFirst = -1;
	groups = [];
	openGroups = [];
	cases = [];
	compounds = [];
	ranges = [];
	functions = [];
	openFunctions = [];
	functionHead = -1;
	functionNaming = -1;
	commandWord = void 0;
	bodies = [];
	coprocSegment = -1;
	coprocBodies = [];
	asyncRanges = [];
	constructor(source) {
		this.source = source;
		this.length = source.length;
	}
	run() {
		const source = this.source;
		const n = this.length;
		let i = 0;
		while (i < n) {
			const c = source[i];
			const after = skipContinuations(source, i + 1);
			const next = source[after];
			if (c === " " || c === "	") {
				i += 1;
				continue;
			}
			if (c === "\\" && source[i + 1] === "\n") {
				i += 2;
				continue;
			}
			if (c === "\n" || c === "\r" && source[i + 1] === "\n") {
				const width = c === "\n" ? 1 : 2;
				this.control("newline", i, width);
				i += width;
				if (this.pending.length > 0) i = this.consumeHeredocs(i);
				continue;
			}
			if (c === "#") {
				const newline = source.indexOf("\n", i);
				let end = newline === -1 ? n : newline;
				if (newline !== -1 && source[end - 1] === "\r") end -= 1;
				this.comments.push({
					start: i,
					end
				});
				i = end;
				continue;
			}
			const caseState = this.caseState();
			if (caseState === CASE_PATTERN && (c === "(" || c === "|")) {
				i += 1;
				continue;
			}
			if (caseState === CASE_PATTERN && c === ")") {
				this.endSegment();
				this.setCaseState(CASE_BODY);
				i += 1;
				continue;
			}
			if (this.conditional && (c === "(" || c === ")" || (c === "<" || c === ">") && next !== "(" && this.redirectionOperator(i).end === i + 1)) {
				i = this.operatorWord(i);
				continue;
			}
			if (c === "&") {
				if (next === "&") {
					this.control("&&", i, after + 1 - i);
					i = after + 1;
				} else if (next === ">") i = this.redirection(i, i, void 0);
				else {
					this.control("&", i, 1);
					i += 1;
				}
				continue;
			}
			if (c === "|") {
				if (next === "|") {
					this.control("||", i, after + 1 - i);
					i = after + 1;
				} else if (next === "&") {
					this.control("|&", i, after + 1 - i);
					i = after + 1;
				} else {
					this.control("|", i, 1);
					i += 1;
				}
				continue;
			}
			if (c === ";") {
				if (next === ";") {
					const third = skipContinuations(source, after + 1);
					if (source[third] === "&") {
						this.control(";;&", i, third + 1 - i);
						i = third + 1;
					} else {
						this.control(";;", i, after + 1 - i);
						i = after + 1;
					}
				} else if (next === "&") {
					this.control(";&", i, after + 1 - i);
					i = after + 1;
				} else {
					this.control(";", i, 1);
					i += 1;
				}
				continue;
			}
			if (c === "(" && next === "(" && i >= this.arithmeticFailUntil) {
				const end = this.arithmeticCommand(i, after + 1);
				if (end !== -1) {
					i = end;
					continue;
				}
			}
			if (c === "(" && next === ")") {
				this.functionParentheses(i);
				this.endSegment();
				i = after + 1;
				continue;
			}
			if (c === "(") {
				this.openGroup(i);
				i += 1;
				continue;
			}
			if (c === ")") {
				this.closeGroup(i);
				i += 1;
				continue;
			}
			if ((c === "<" || c === ">") && next !== "(") {
				i = this.redirection(i, i, void 0);
				continue;
			}
			if (isDigit(c)) {
				let j = after;
				while (j < n && isDigit(source[j])) j = skipContinuations(source, j + 1);
				const op = source[j];
				const digits = removeContinuations(source.slice(i, j));
				if (digits.length <= 9 && (op === "<" || op === ">") && source[skipContinuations(source, j + 1)] !== "(") {
					i = this.redirection(j, i, Number(digits));
					continue;
				}
			}
			if (c === "{" && !this.conditional) {
				const end = this.descriptorVariable(i);
				if (end !== -1) {
					i = this.redirection(end, i, void 0, removeContinuations(source.slice(after, end)).slice(0, -1));
					continue;
				}
				const wordEnd = this.word(i);
				this.expandingDescriptor(i, wordEnd);
				i = wordEnd;
				continue;
			}
			i = this.word(i);
		}
		if (this.current !== void 0) this.segments.push(this.current);
		this.current = void 0;
		this.membership();
		for (const heredoc of this.pending) {
			heredoc.start = n;
			heredoc.end = n;
			this.diagnose("UnterminatedHeredoc", heredoc.operatorStart, heredoc.operatorEnd - heredoc.operatorStart);
		}
		this.pending = [];
		return {
			segments: this.segments,
			groups: this.groups,
			functions: this.functions,
			comments: this.comments,
			diagnostics: this.diagnostics
		};
	}
	segment(at) {
		if (this.current === void 0) {
			const role = this.conditional ? "conditional" : this.caseState() === CASE_PATTERN ? "casePattern" : "command";
			this.current = {
				start: at,
				end: at,
				groupDepth: this.depth,
				commandPosition: role === "command",
				prefixed: false,
				compoundAssignment: false,
				role,
				group: this.innermostGroup(),
				function: this.innermostFunction(),
				inPipeline: false,
				background: false,
				words: [],
				assignments: [],
				redirections: [],
				operator: void 0
			};
			this.awaiting = void 0;
			this.follows = FOLLOWS_NOTHING;
		}
		return this.current;
	}
	control(operator, at, width) {
		if (this.conditional && operator !== "&&" && operator !== "||" && !(operator === "newline" && this.current === void 0)) this.endConditional(this.current === void 0 ? this.segments.length - 1 : this.segments.length);
		this.coprocSegment = -1;
		if (operator !== "newline") this.abandonHead(at, void 0);
		if ((operator === ";;" || operator === ";&" || operator === ";;&") && this.caseState() === CASE_BODY) this.setCaseState(CASE_PATTERN);
		if (this.current !== void 0) {
			this.current.operator = operator;
			this.segments.push(this.current);
			this.current = void 0;
			this.awaiting = void 0;
		} else if (this.awaiting !== void 0) {
			this.awaiting.operator = operator;
			this.awaiting = void 0;
		} else if (operator !== "newline") this.diagnose("EmptyCommand", at, width);
	}
	endSegment() {
		if (this.current !== void 0) {
			this.segments.push(this.current);
			this.awaiting = this.current;
			this.current = void 0;
		}
	}
	openGroup(at) {
		this.endSegment();
		const id = this.groups.length;
		this.groups.push({
			start: at,
			end: this.length,
			parent: this.innermostGroup(),
			closed: false
		});
		this.openGroups.push(id);
		this.depth = this.openGroups.length;
		const opener = this.compounds.length;
		this.compounds.push(COMPOUND_GROUP, this.segments.length);
		this.bodyOpened(opener, this.segments.length - 1);
	}
	innermostFunction() {
		const open = this.openFunctions;
		return open.length === 0 ? -1 : open[open.length - 1];
	}
	openFunction(start, name, segment) {
		const id = this.functions.length;
		this.functions.push({
			start,
			end: this.length,
			name,
			parent: this.innermostFunction(),
			closed: false
		});
		this.openFunctions.push(id);
		this.functionHead = id;
		segment.function = id;
		return id;
	}
	functionParentheses(at) {
		const segment = this.current;
		const name = this.commandWord;
		if (this.functionHead !== -1 || segment === void 0 || name === void 0) return;
		if (segment.words[segment.words.length - 1] !== name || name.end > at) return;
		this.openFunction(name.start, removeContinuations(this.source.slice(name.start, name.end)), segment);
	}
	bodyOpened(opener, coprocAt) {
		if (this.functionHead !== -1) {
			this.bodies.push(opener, this.functionHead);
			this.functionHead = -1;
		}
		if (this.coprocSegment !== -1 && this.coprocSegment === coprocAt) this.coprocBodies.push(opener, this.coprocSegment);
		this.coprocSegment = -1;
	}
	abandonHead(at, segment) {
		if (this.functionHead === -1) return;
		const fn = this.functions[this.functionHead];
		fn.end = at;
		this.openFunctions.pop();
		this.functionHead = -1;
		if (segment !== void 0) segment.function = this.innermostFunction();
	}
	closeBodies(opener, last, end, closed) {
		const bodies = this.bodies;
		while (bodies.length > 0 && bodies[bodies.length - 2] >= opener) {
			const fn = this.functions[bodies[bodies.length - 1]];
			fn.end = end;
			fn.closed = closed;
			this.openFunctions.pop();
			bodies.length -= 2;
		}
		const coprocs = this.coprocBodies;
		while (coprocs.length > 0 && coprocs[coprocs.length - 2] >= opener) {
			this.asyncRanges.push(coprocs[coprocs.length - 1], last);
			coprocs.length -= 2;
		}
	}
	innermostGroup() {
		const open = this.openGroups;
		return open.length === 0 ? -1 : open[open.length - 1];
	}
	closeGroup(at) {
		this.endSegment();
		const id = this.openGroups.pop();
		if (id === void 0) return;
		const group = this.groups[id];
		group.end = at + 1;
		group.closed = true;
		this.depth = this.openGroups.length;
		this.closeCompound(COMPOUND_GROUP, this.segments.length - 1, at + 1);
		while (this.cases.length > 0 && this.cases[this.cases.length - 1] > this.depth) this.cases.length -= 2;
	}
	caseState() {
		const n = this.cases.length;
		return n > 0 && this.cases[n - 1] === this.depth ? this.cases[n - 2] : -1;
	}
	setCaseState(state) {
		this.cases[this.cases.length - 2] = state;
	}
	closeCase(end) {
		this.cases.length -= 2;
		this.closeCompound(COMPOUND_CASE, this.segments.length, end);
	}
	closeCompound(kind, last, end) {
		const compounds = this.compounds;
		let at = compounds.length - 2;
		if (kind === COMPOUND_GROUP) while (at >= 0 && compounds[at] !== COMPOUND_GROUP) at -= 2;
		if (at < 0 || compounds[at] !== kind) return;
		for (let k = compounds.length - 2; k >= at; k -= 2) this.ranges.push(compounds[k + 1], last);
		compounds.length = at;
		this.closeBodies(at, last, end, true);
	}
	endConditional(last) {
		this.conditional = false;
		this.ranges.push(this.conditionalFirst, last);
	}
	membership() {
		const segments = this.segments;
		const n = segments.length;
		if (this.conditional) this.endConditional(n - 1);
		for (let k = this.compounds.length - 2; k >= 0; k -= 2) this.ranges.push(this.compounds[k + 1], n - 1);
		this.compounds.length = 0;
		this.closeBodies(0, n - 1, this.length, false);
		const piped = new Int32Array(n + 1);
		const background = new Int32Array(n + 1);
		const ranges = this.ranges;
		for (let k = 0; k < ranges.length; k += 2) {
			const first = ranges[k];
			const last = ranges[k + 1];
			if (last < first || first < 0) continue;
			const closing = segments[last].operator;
			if (pipes(closing) || first > 0 && pipes(segments[first - 1].operator)) {
				piped[first] = piped[first] + 1;
				piped[last + 1] = piped[last + 1] - 1;
			}
			if (closing === "&") {
				background[first] = background[first] + 1;
				background[last + 1] = background[last + 1] - 1;
			}
		}
		const running = this.asyncRanges;
		for (let k = 0; k < running.length; k += 2) {
			const first = running[k];
			const last = Math.min(running[k + 1], n - 1);
			if (last < first || first < 0) continue;
			background[first] = background[first] + 1;
			background[last + 1] = background[last + 1] - 1;
		}
		let inPipeline = 0;
		let inBackground = 0;
		for (let k = 0; k < n; k += 1) {
			const segment = segments[k];
			inPipeline += piped[k];
			inBackground += background[k];
			segment.inPipeline = inPipeline > 0 || pipes(segment.operator) || k > 0 && pipes(segments[k - 1].operator);
			segment.background = inBackground > 0 || segment.operator === "&";
		}
	}
	operatorWord(at) {
		const segment = this.segment(at);
		const c = this.source[at];
		const word = {
			start: at,
			end: at + 1,
			parts: [{
				kind: "bare",
				start: at,
				end: at + 1,
				value: c
			}]
		};
		segment.words.push(word);
		this.position(segment, word);
		segment.end = at + 1;
		return at + 1;
	}
	diagnose(code, offset, length) {
		if (this.diagnostics.length < MAX_DIAGNOSTICS) this.diagnostics.push({
			code,
			offset,
			length
		});
		else if (!this.diagnosticsDropped) {
			this.diagnosticsDropped = true;
			this.diagnostics.push({
				code: "DiagnosticLimitReached",
				offset,
				length: 0
			});
		}
	}
	nested(from, limit, root, inDoubleQuotes = false) {
		const scan = scanNested(this.source, from, limit, root, inDoubleQuotes);
		this.quotedRuns(scan);
		return scan;
	}
	quotedRuns(scan) {
		for (const run of scan.quoted) this.diagnose("QuotedSubstitutionInExpansion", run.start, run.end - run.start);
		for (const run of scan.closers) this.diagnose("QuotedCloserInExpansion", run.start, run.end - run.start);
	}
	arithmeticCommand(at, bodyStart) {
		const n = this.length;
		const scan = this.nested(bodyStart, n, 8);
		if (scan.demoted) {
			this.arithmeticFailUntil = scan.end;
			this.heredocOffUntil = Math.max(this.heredocOffUntil, scan.end);
			return -1;
		}
		const segment = this.segment(at);
		let word;
		if (!scan.terminated) {
			this.diagnose("UnterminatedArithmetic", at, n - at);
			word = {
				start: at,
				end: n,
				parts: [{
					kind: "opaque",
					start: at,
					end: n,
					substitutions: scan.substitutions
				}]
			};
		} else {
			const part = {
				kind: "arithmetic",
				command: true,
				start: at,
				end: scan.end,
				bodyStart,
				bodyEnd: scan.end - 2,
				substitutions: scan.substitutions
			};
			word = {
				start: at,
				end: scan.end,
				parts: [part]
			};
		}
		this.abandonHead(at, segment);
		segment.words.push(word);
		segment.commandPosition = false;
		this.follows = FOLLOWS_CLOSED;
		segment.end = word.end;
		return word.end;
	}
	word(at) {
		const segment = this.segment(at);
		const source = this.source;
		if (segment.commandPosition && isNameStart(source[at])) {
			let j = skipContinuations(source, at + 1);
			while (isNameChar(source[j])) j = skipContinuations(source, j + 1);
			if (source[j] === "[") return this.subscriptedWord(segment, at, j);
			const equals = this.assignmentOperator(j);
			if (equals !== -1) {
				const name = removeContinuations(source.slice(at, j));
				return this.assignment(segment, at, name, source[j] === "+", equals, NO_SUBSTITUTIONS);
			}
		}
		let word = this.lexWord(at, NORMAL);
		if (segment.compoundAssignment && source[word.end] === "(" && assignsArray(removeContinuations(source.slice(at, word.end)))) word = this.withArrayValue(word);
		segment.words.push(word);
		this.position(segment, word);
		segment.end = word.end;
		return word.end;
	}
	assignmentOperator(at) {
		const source = this.source;
		if (source[at] === "=") return at + 1;
		if (source[at] !== "+") return -1;
		const equals = skipContinuations(source, at + 1);
		return source[equals] === "=" ? equals + 1 : -1;
	}
	assignment(segment, at, name, append, valueStart, subscript) {
		const value = this.lexWord(skipContinuations(this.source, valueStart), ASSIGNMENT_VALUE);
		segment.assignments.push({
			start: at,
			end: value.end,
			name,
			append,
			value,
			subscript
		});
		segment.prefixed = true;
		this.abandonHead(at, segment);
		this.follows = FOLLOWS_NOTHING;
		segment.end = value.end;
		return value.end;
	}
	position(segment, word) {
		const text = keywordOf(this.source, word);
		const armed = segment.commandPosition;
		const keyword = armed && !segment.prefixed;
		const follows = this.follows;
		this.follows = FOLLOWS_NOTHING;
		const reserved = text !== void 0 && PRECEDES_ASSIGNMENT.has(text);
		if (this.functionNaming !== -1) {
			this.functions[this.functionNaming].name = removeContinuations(this.source.slice(word.start, word.end));
			this.functionNaming = -1;
		} else if (this.functionHead !== -1 && !(keyword && text !== void 0 && (COMPOUND_OPENERS.has(text) || text === "case"))) this.abandonHead(word.start, segment);
		if (this.conditional) {
			segment.commandPosition = text === "]]";
			segment.prefixed = false;
			if (text === "]]") this.endConditional(this.segments.length);
			return;
		}
		const caseState = this.caseState();
		if (caseState === CASE_SUBJECT) {
			this.setCaseState(CASE_IN);
			segment.commandPosition = false;
			return;
		}
		if (caseState === CASE_IN) {
			if (text === "in") {
				this.setCaseState(CASE_PATTERN);
				segment.commandPosition = false;
				this.endSegment();
				return;
			}
			this.cases.length -= 2;
			this.compounds.length -= 2;
			this.closeBodies(this.compounds.length, this.segments.length, word.start, false);
		} else if (caseState === CASE_PATTERN) {
			segment.commandPosition = false;
			if (text === "esac" && segment.words.length === 1) {
				segment.role = "command";
				this.closeCase(word.end);
			}
			return;
		}
		if (follows === FOLLOWS_LOOP) {
			segment.commandPosition = false;
			this.follows = FOLLOWS_CLOSED;
			return;
		}
		if (follows === FOLLOWS_CLOSED && reserved) {
			segment.commandPosition = true;
			segment.prefixed = false;
			return;
		}
		if ((follows === FOLLOWS_TIME || follows === FOLLOWS_TIME_OPTION) && text === "--") return;
		if (follows === FOLLOWS_TIME && text === "-p") {
			this.follows = FOLLOWS_TIME_OPTION;
			return;
		}
		if (follows === FOLLOWS_NAMER && !reserved) {
			segment.commandPosition = true;
			segment.prefixed = false;
			return;
		}
		if (armed && !reserved && text !== void 0 && ASSIGNMENT_BUILTINS.has(text)) segment.compoundAssignment = true;
		if (keyword && text === "time") this.follows = FOLLOWS_TIME;
		else if (keyword && (text === "function" || text === "coproc")) {
			this.follows = FOLLOWS_NAMER;
			if (text === "function") this.functionNaming = this.openFunction(word.start, "", segment);
			else {
				this.coprocSegment = this.segments.length;
				this.asyncRanges.push(this.segments.length, this.segments.length);
			}
		} else if (keyword && (text === "for" || text === "select")) this.follows = FOLLOWS_LOOP;
		else if (keyword && text === "[[") {
			this.conditional = true;
			this.conditionalFirst = this.segments.length;
		}
		if (keyword && text !== void 0) {
			const opens = COMPOUND_OPENERS.get(text);
			const closes = COMPOUND_CLOSERS.get(text);
			const opener = this.compounds.length;
			if (opens !== void 0) {
				this.compounds.push(opens, this.segments.length);
				this.bodyOpened(opener, this.segments.length);
			} else if (closes !== void 0) this.closeCompound(closes, this.segments.length, word.end);
			else if (text === "case") {
				this.cases.push(CASE_SUBJECT, this.depth);
				this.compounds.push(COMPOUND_CASE, this.segments.length);
				this.bodyOpened(opener, this.segments.length);
			} else if (text === "esac" && caseState === CASE_BODY) this.closeCase(word.end);
		}
		this.commandWord = keyword && !reserved ? word : void 0;
		segment.commandPosition = keyword && reserved;
	}
	subscriptedWord(segment, at, open) {
		const source = this.source;
		const n = this.length;
		const scan = this.nested(open + 1, n, 10);
		if (!scan.terminated) {
			this.diagnose("UnterminatedSubscript", at, n - at);
			const word = {
				start: at,
				end: n,
				parts: [{
					kind: "opaque",
					start: at,
					end: n,
					substitutions: scan.substitutions
				}]
			};
			segment.words.push(word);
			segment.commandPosition = false;
			segment.end = n;
			return n;
		}
		const close = scan.end;
		const operator = skipContinuations(source, close);
		const equals = this.assignmentOperator(operator);
		if (equals !== -1) {
			const name = removeContinuations(source.slice(at, close));
			return this.assignment(segment, at, name, source[operator] === "+", equals, scan.substitutions);
		}
		const word = this.lexWord(at, NORMAL, {
			start: open,
			end: close,
			substitutions: scan.substitutions
		});
		segment.words.push(word);
		this.position(segment, word);
		segment.end = word.end;
		return word.end;
	}
	withArrayValue(word) {
		const value = this.arrayValue(word.end);
		const parts = [...word.parts, value.part];
		if (!value.closed) return {
			start: word.start,
			end: value.part.end,
			parts
		};
		const rest = this.lexWord(value.part.end, NORMAL);
		return {
			start: word.start,
			end: rest.end,
			parts: [...parts, ...rest.parts]
		};
	}
	tildeEquals(start) {
		const source = this.source;
		if (!isNameStart(source[start])) return TILDE_NONE;
		let i = skipContinuations(source, start + 1);
		while (isNameChar(source[i])) i = skipContinuations(source, i + 1);
		if (source[i] === "[") return TILDE_SUBSCRIPTED;
		const value = this.assignmentOperator(i);
		return value === -1 ? TILDE_NONE : skipContinuations(source, value);
	}
	lexWord(start, mode, subscript) {
		const source = this.source;
		const n = this.length;
		const parts = [];
		const events = [];
		const eventKinds = [];
		let bareStart = -1;
		let tildeAt = -1;
		const tildes = mode === ASSIGNMENT_VALUE ? TILDE_VALUE : this.tildeEquals(start);
		let pendingEquals = tildes === TILDE_SUBSCRIPTED;
		if (tildes >= 0) tildeAt = tildes;
		let i = start;
		const flush = (at) => {
			if (bareStart !== -1 && at > bareStart) parts.push({
				kind: "bare",
				start: bareStart,
				end: at,
				value: bareValue(source, bareStart, at)
			});
			bareStart = -1;
		};
		const bare = () => {
			if (bareStart === -1) bareStart = i;
		};
		const arrayAt = mode === ASSIGNMENT_VALUE && source[start] === "(" ? start : -1;
		while (i < n && (i === arrayAt || !this.endsWordHere(i))) {
			const c = source[i];
			if (i === arrayAt) {
				flush(i);
				const value = this.arrayValue(i);
				parts.push(value.part);
				if (!value.closed) return {
					start,
					end: value.part.end,
					parts
				};
				i = value.part.end;
				continue;
			}
			if (subscript !== void 0 && i === subscript.start) {
				flush(i);
				parts.push({
					kind: "opaque",
					...subscript
				});
				i = subscript.end;
				continue;
			}
			if (c === "\\") {
				bare();
				if (i + 1 >= n) i += 1;
				else i += 2;
				continue;
			}
			if (c === "'") {
				flush(i);
				const close = source.indexOf("'", i + 1);
				if (close === -1) {
					this.diagnose("UnterminatedSingleQuote", i, n - i);
					parts.push({
						kind: "opaque",
						start: i,
						end: n,
						substitutions: NO_SUBSTITUTIONS
					});
					i = n;
					break;
				}
				parts.push({
					kind: "singleQuoted",
					start: i,
					end: close + 1,
					value: source.slice(i + 1, close)
				});
				i = close + 1;
				continue;
			}
			if (c === "\"") {
				flush(i);
				const part = this.doubleQuoted(i, i + 1, false);
				parts.push(part);
				i = part.end;
				if (part.kind === "opaque") break;
				continue;
			}
			if (c === "$") {
				const part = this.dollar(i, false, n);
				if (part === void 0) {
					bare();
					i += 1;
					continue;
				}
				flush(i);
				parts.push(part);
				i = part.end;
				if (part.kind === "opaque") break;
				continue;
			}
			if (c === "`") {
				flush(i);
				const part = this.backtick(i, n, false);
				parts.push(part);
				i = part.end;
				if (part.kind === "opaque") break;
				continue;
			}
			if (c === "<" || c === ">") {
				flush(i);
				const bodyStart = skipContinuations(source, i + 1) + 1;
				const scan = this.nested(bodyStart, n, 0);
				if (!scan.terminated) {
					this.diagnose("UnterminatedProcessSubstitution", i, n - i);
					parts.push({
						kind: "opaque",
						start: i,
						end: n,
						substitutions: scan.substitutions
					});
					i = n;
					break;
				}
				parts.push({
					kind: "processSubstitution",
					direction: c,
					start: i,
					end: scan.end,
					bodyStart,
					bodyEnd: scan.end - 1
				});
				i = scan.end;
				continue;
			}
			if (c === "~" && (i === start || i === tildeAt)) {
				let j = i + 1;
				if (source[j] === "+" || source[j] === "-") j += 1;
				else while (j < n && isTildeUserChar(source[j])) j += 1;
				if (j >= n || source[j] === "/" || this.endsWordHere(j) || source[j] === ":") {
					flush(i);
					parts.push({
						kind: "tilde",
						start: i,
						end: j,
						user: source.slice(i + 1, j)
					});
					i = j;
					continue;
				}
				bare();
				i += 1;
				continue;
			}
			if (mode === NORMAL && (c === "*" || c === "?")) {
				flush(i);
				this.glob(parts, i, i + 1);
				i += 1;
				continue;
			}
			if (mode === NORMAL && c === "[") {
				const close = this.bracketClose(i);
				if (close !== -1) {
					flush(i);
					this.glob(parts, i, close + 1);
					i = close + 1;
					continue;
				}
				bare();
				i += 1;
				continue;
			}
			if (c === ":" && tildes !== TILDE_NONE && !pendingEquals) tildeAt = skipContinuations(source, i + 1);
			else if (c === "=" && pendingEquals) {
				pendingEquals = false;
				tildeAt = skipContinuations(source, i + 1);
			}
			if (mode === NORMAL) {
				if (c === "{") {
					events.push(i);
					eventKinds.push(BRACE_OPEN);
				} else if (c === "}") {
					events.push(i);
					eventKinds.push(BRACE_CLOSE);
				} else if (c === "," || c === "." && source[i + 1] === ".") {
					events.push(i);
					eventKinds.push(BRACE_SEPARATOR);
				}
			}
			bare();
			i += 1;
		}
		flush(i);
		const end = i;
		if (events.length === 0) return {
			start,
			end,
			parts
		};
		return {
			start,
			end,
			parts: this.braceExpansions(parts, events, eventKinds)
		};
	}
	arrayValue(start) {
		const source = this.source;
		const n = this.length;
		const substitutions = [];
		let j = start + 1;
		for (;;) {
			while (j < n) {
				const c = source[j];
				if (c === " " || c === "	" || c === "\n") j += 1;
				else if ((c === "\r" || c === "\\") && source[j + 1] === "\n") j += 2;
				else if (c === "#") {
					const newline = source.indexOf("\n", j);
					j = newline === -1 ? n : newline;
				} else break;
			}
			if (j >= n) {
				this.diagnose("UnterminatedArrayAssignment", start, n - start);
				return {
					part: {
						kind: "opaque",
						start,
						end: n,
						substitutions
					},
					closed: false
				};
			}
			if (source[j] === ")") {
				j += 1;
				return {
					part: {
						kind: "opaque",
						start,
						end: j,
						substitutions
					},
					closed: true
				};
			}
			if (this.endsWordHere(j)) {
				const newline = source.indexOf("\n", j);
				const end = newline === -1 ? n : newline;
				this.diagnose("UnterminatedArrayAssignment", start, end - start);
				return {
					part: {
						kind: "opaque",
						start,
						end,
						substitutions
					},
					closed: false
				};
			}
			const key = source[j] === "[" ? this.arrayKey(j) : void 0;
			if (key === null) return {
				part: {
					kind: "opaque",
					start,
					end: n,
					substitutions
				},
				closed: false
			};
			const element = this.lexWord(j, NORMAL, key);
			for (const part of element.parts) collectSubstitutions(part, substitutions);
			j = element.end;
		}
	}
	arrayKey(open) {
		const n = this.length;
		const scan = scanNested(this.source, open + 1, n, 10);
		if (!scan.terminated) {
			this.diagnose("UnterminatedSubscript", open, n - open);
			return null;
		}
		if (this.assignmentOperator(skipContinuations(this.source, scan.end)) !== -1) this.quotedRuns(scan);
		return {
			start: open,
			end: scan.end,
			substitutions: scan.substitutions
		};
	}
	endsWordHere(i) {
		const c = this.source[i];
		if ((c === "<" || c === ">") && this.source[skipContinuations(this.source, i + 1)] === "(") return false;
		return endsWord(this.source, i);
	}
	glob(parts, start, end) {
		const last = parts[parts.length - 1];
		if (last !== void 0 && last.kind === "glob" && last.end === start) parts[parts.length - 1] = {
			kind: "glob",
			start: last.start,
			end
		};
		else parts.push({
			kind: "glob",
			start,
			end
		});
	}
	bracketClose(open) {
		if (open < this.bracketFailUntil) return -1;
		const source = this.source;
		const n = this.length;
		let j = open + 1;
		if (source[j] === "!" || source[j] === "^") j += 1;
		if (source[j] === "]") j += 1;
		while (j < n) {
			const c = source[j];
			if (c === "]") return j;
			if (endsWord(source, j) || c === "'" || c === "\"" || c === "\\" || c === "$" || c === "`") break;
			j += 1;
		}
		this.bracketFailUntil = j;
		return -1;
	}
	braceExpansions(parts, events, kinds) {
		const stack = [];
		const separated = [];
		const ranges = [];
		for (let k = 0; k < events.length; k += 1) {
			const kind = kinds[k];
			if (kind === BRACE_OPEN) {
				stack.push(events[k]);
				separated.push(false);
			} else if (kind === BRACE_SEPARATOR) {
				if (separated.length > 0) separated[separated.length - 1] = true;
			} else if (stack.length > 0) {
				const open = stack.pop();
				if (separated.pop() === true) ranges.push({
					start: open,
					end: events[k] + 1
				});
			}
		}
		if (ranges.length === 0) return [...parts];
		ranges.sort((a, b) => a.start - b.start);
		const merged = [];
		for (const range of ranges) {
			const last = merged[merged.length - 1];
			if (last !== void 0 && range.start < last.end) last.end = Math.max(last.end, range.end);
			else merged.push({ ...range });
		}
		const out = [];
		let r = 0;
		let emitted = -1;
		let inside = [];
		for (const part of parts) {
			let cursor = part.start;
			while (cursor < part.end) {
				while (r < merged.length && merged[r].end <= cursor) r += 1;
				const range = merged[r];
				if (range === void 0 || range.start >= part.end) {
					out.push(this.slicePart(part, cursor, part.end));
					break;
				}
				if (range.start > cursor) out.push(this.slicePart(part, cursor, range.start));
				if (emitted !== r) {
					inside = [];
					out.push({
						kind: "brace",
						start: range.start,
						end: range.end,
						substitutions: inside
					});
					emitted = r;
				}
				collectSubstitutions(part, inside);
				cursor = range.end;
			}
		}
		return out;
	}
	slicePart(part, from, to) {
		if (from === part.start && to === part.end) return part;
		return {
			kind: "bare",
			start: from,
			end: to,
			value: bareValue(this.source, from, to)
		};
	}
	doubleQuoted(start, contentStart, localized) {
		const content = this.doubleQuotedContent(contentStart, this.length, true, false);
		if (!content.terminated) {
			this.diagnose("UnterminatedDoubleQuote", start, this.length - start);
			const substitutions = [];
			for (const expansion of content.expansions) collectSubstitutions(expansion, substitutions);
			return {
				kind: "opaque",
				start,
				end: this.length,
				substitutions
			};
		}
		return {
			kind: "doubleQuoted",
			start,
			end: content.end,
			value: content.value,
			localized,
			expansions: content.expansions
		};
	}
	doubleQuotedContent(i, limit, stopAtQuote, heredoc) {
		const source = this.source;
		const expansions = [];
		let value = "";
		let run = i;
		while (i < limit) {
			const c = source[i];
			if (stopAtQuote && c === "\"") return {
				value: value + source.slice(run, i),
				expansions,
				end: i + 1,
				terminated: true
			};
			if (c === "\\") {
				if (i + 1 >= limit) {
					i += 1;
					continue;
				}
				const next = source[i + 1];
				if (next === "\n") {
					value += source.slice(run, i);
					i += 2;
					run = i;
				} else if (next === "$" || next === "`" || next === "\\" || next === "\"" && !heredoc) {
					value += source.slice(run, i) + next;
					i += 2;
					run = i;
				} else i += 2;
				continue;
			}
			if (c === "$" || c === "`") {
				const part = c === "$" ? this.dollar(i, true, limit) : this.backtick(i, limit, !heredoc);
				if (part === void 0) {
					i += 1;
					continue;
				}
				if (part.kind === "opaque") return {
					value: value + source.slice(run, limit),
					expansions,
					end: limit,
					terminated: false
				};
				expansions.push(part);
				i = part.end;
				continue;
			}
			i += 1;
		}
		return {
			value: value + source.slice(run, limit),
			expansions,
			end: limit,
			terminated: !stopAtQuote
		};
	}
	dollar(i, inDoubleQuotes, limit) {
		const source = this.source;
		const open = skipContinuations(source, i + 1, limit);
		const next = open < limit ? source[open] : void 0;
		if (next === "(") {
			const inner = skipContinuations(source, open + 1, limit);
			const scan = inner < limit && source[inner] === "(" ? this.nested(inner + 1, limit, 7, inDoubleQuotes) : this.nested(open + 1, limit, 0);
			if (!scan.terminated) {
				this.diagnose(scan.arithmetic ? "UnterminatedArithmetic" : "UnterminatedCommandSubstitution", i, limit - i);
				return {
					kind: "opaque",
					start: i,
					end: limit,
					substitutions: scan.substitutions
				};
			}
			if (scan.arithmetic) return {
				kind: "arithmetic",
				command: false,
				start: i,
				end: scan.end,
				bodyStart: inner + 1,
				bodyEnd: scan.end - 2,
				substitutions: scan.substitutions
			};
			return {
				kind: "commandSubstitution",
				style: "dollar",
				start: i,
				end: scan.end,
				bodyStart: open + 1,
				bodyEnd: scan.end - 1,
				body: source.slice(open + 1, scan.end - 1)
			};
		}
		if (next === "[") {
			const scan = this.nested(open + 1, limit, 10, inDoubleQuotes);
			if (!scan.terminated) {
				this.diagnose("UnterminatedArithmetic", i, limit - i);
				return {
					kind: "opaque",
					start: i,
					end: limit,
					substitutions: scan.substitutions
				};
			}
			return {
				kind: "arithmetic",
				command: false,
				start: i,
				end: scan.end,
				bodyStart: open + 1,
				bodyEnd: scan.end - 1,
				substitutions: scan.substitutions
			};
		}
		if (next === "{") {
			const scan = this.nested(open + 1, limit, 2, inDoubleQuotes);
			if (!scan.terminated) {
				this.diagnose("UnterminatedParameterExpansion", i, limit - i);
				return {
					kind: "opaque",
					start: i,
					end: limit,
					substitutions: scan.substitutions
				};
			}
			if (scan.end - 1 === open + 1) this.diagnose("EmptyParameterExpansion", i, scan.end - i);
			return {
				kind: "variable",
				braced: true,
				start: i,
				end: scan.end,
				expressionStart: open + 1,
				expressionEnd: scan.end - 1,
				substitutions: scan.substitutions
			};
		}
		if (next === "'" && !inDoubleQuotes) return this.ansiC(i, open + 1, limit);
		if (next === "\"" && !inDoubleQuotes) return this.doubleQuoted(i, open + 1, true);
		if (isNameStart(next)) {
			let j = open + 1;
			for (;;) {
				const at = skipContinuations(source, j, limit);
				if (at >= limit || !isNameChar(source[at])) break;
				j = at + 1;
			}
			return {
				kind: "variable",
				braced: false,
				start: i,
				end: j,
				expressionStart: open,
				expressionEnd: j,
				substitutions: []
			};
		}
		if (isDigit(next) || isSpecialParameter(next)) return {
			kind: "variable",
			braced: false,
			start: i,
			end: open + 1,
			expressionStart: open,
			expressionEnd: open + 1,
			substitutions: []
		};
	}
	ansiC(i, bodyStart, limit) {
		const source = this.source;
		let j = bodyStart;
		while (j < limit && source[j] !== "'") j += source[j] === "\\" ? 2 : 1;
		if (j >= limit) {
			this.diagnose("UnterminatedAnsiCQuote", i, limit - i);
			return {
				kind: "opaque",
				start: i,
				end: limit,
				substitutions: NO_SUBSTITUTIONS
			};
		}
		const decoded = decodeAnsiC(source, bodyStart, j);
		for (const bad of decoded.invalid) this.diagnose("InvalidAnsiCEscape", bad.offset, bad.length);
		return {
			kind: "ansiC",
			start: i,
			end: j + 1,
			value: decoded.value
		};
	}
	backtick(i, limit, inDoubleQuotes) {
		const scan = this.nested(i + 1, limit, 6);
		if (!scan.terminated) {
			this.diagnose("UnterminatedBacktick", i, limit - i);
			return {
				kind: "opaque",
				start: i,
				end: limit,
				substitutions: NO_SUBSTITUTIONS
			};
		}
		return {
			kind: "commandSubstitution",
			style: "backtick",
			start: i,
			end: scan.end,
			bodyStart: i + 1,
			bodyEnd: scan.end - 1,
			body: backtickBody(this.source, i + 1, scan.end - 1, inDoubleQuotes)
		};
	}
	descriptorVariable(at) {
		const source = this.source;
		const n = this.length;
		let j = skipContinuations(source, at + 1);
		if (!isNameStart(source[j])) return -1;
		while (isNameChar(source[j])) j = skipContinuations(source, j + 1);
		if (source[j] === "[") {
			const open = j;
			let depth = 0;
			let quote = "";
			for (; j < n; j += 1) {
				const c = source[j];
				if (c === "$" || c === "`") return -1;
				else if (quote === "'") {
					if (c === "'") quote = "";
				} else if (c === "\\") {
					const escaped = source[j + 1];
					if (escaped === "$" || escaped === "`") return -1;
					j += 1;
				} else if (quote !== "") {
					if (c === quote) quote = "";
				} else if (c === "\"" || c === "'") quote = c;
				else if (c === "[") depth += 1;
				else if (c === "]") {
					depth -= 1;
					if (depth === 0) break;
				} else if (ENDS_WORD.test(c)) return -1;
			}
			if (j >= n || skipContinuations(source, open + 1) === j) return -1;
			j = skipContinuations(source, j + 1);
		}
		if (source[j] !== "}") return -1;
		j = skipContinuations(source, j + 1);
		const op = source[j];
		return (op === "<" || op === ">") && source[skipContinuations(source, j + 1)] !== "(" ? j : -1;
	}
	expandingDescriptor(at, end) {
		const source = this.source;
		const operator = skipContinuations(source, end);
		if (source[operator] !== "<" && source[operator] !== ">") return;
		let j = skipContinuations(source, at + 1);
		if (!isNameStart(source[j])) return;
		while (isNameChar(source[j])) j = skipContinuations(source, j + 1);
		if (source[j] === "[" && j < end) this.nested(j + 1, end, 10);
	}
	redirection(at, from, fd, variable) {
		const source = this.source;
		const n = this.length;
		const { operator, end: operatorEnd } = this.redirectionOperator(at);
		const segment = this.segment(from);
		segment.compoundAssignment = false;
		let j = operatorEnd;
		for (;;) if (source[j] === " " || source[j] === "	") j += 1;
		else if (source[j] === "\\" && source[j + 1] === "\n") j += 2;
		else break;
		const missing = () => {
			this.diagnose("MissingRedirectionTarget", from, operatorEnd - from);
			const here = operatorEnd;
			return {
				target: {
					start: here,
					end: here,
					parts: [{
						kind: "opaque",
						start: here,
						end: here,
						substitutions: NO_SUBSTITUTIONS
					}]
				},
				end: here
			};
		};
		let resolved;
		if ((operator === "<<" || operator === "<<-") && from >= this.heredocOffUntil) {
			const word = j < n && source[j] !== "#" ? readHeredocDelimiter(source, j, n) : void 0;
			if (word === void 0) resolved = missing();
			else if (word.opaque) {
				this.diagnose("ExpansionInHeredocDelimiter", from, word.end - from);
				const target = this.lexWord(j, NORMAL);
				resolved = {
					target,
					end: target.end
				};
			} else {
				const heredoc = {
					kind: "heredoc",
					delimiter: word.delimiter,
					quoted: word.quoted,
					stripTabs: operator === "<<-",
					operatorStart: from,
					operatorEnd: word.end,
					start: -1,
					end: -1,
					terminated: false,
					expansions: []
				};
				this.pending.push(heredoc);
				resolved = {
					target: heredoc,
					end: word.end
				};
			}
		} else if (j >= n || source[j] === "#" || this.endsWordHere(j)) resolved = missing();
		else {
			const word = this.lexWord(j, NORMAL);
			resolved = {
				target: word,
				end: word.end
			};
		}
		const redirection = {
			start: from,
			end: resolved.end,
			fd,
			variable,
			operator,
			target: resolved.target
		};
		segment.redirections.push(redirection);
		segment.prefixed = true;
		this.abandonHead(from, segment);
		segment.end = redirection.end;
		return redirection.end;
	}
	redirectionOperator(at) {
		const s = this.source;
		const c = s[at];
		const second = skipContinuations(s, at + 1);
		const third = skipContinuations(s, second + 1);
		const a = s[second];
		const b = s[third];
		const one = (operator) => ({
			operator,
			end: at + 1
		});
		const two = (operator) => ({
			operator,
			end: second + 1
		});
		const three = (operator) => ({
			operator,
			end: third + 1
		});
		if (c === "&") return a === ">" && b === ">" ? three("&>>") : two("&>");
		if (c === ">") {
			if (a === ">") return two(">>");
			if (a === "&") return two(">&");
			if (a === "|") return two(">|");
			return one(">");
		}
		if (a === "<") {
			if (b === "<") return three("<<<");
			if (b === "-") return three("<<-");
			return two("<<");
		}
		if (a === ">") return two("<>");
		if (a === "&") return two("<&");
		return one("<");
	}
	consumeHeredocs(p) {
		const pending = this.pending;
		this.pending = [];
		const { next, bodies } = consumeHeredocBodies(this.source, p, this.length, pending);
		for (let k = 0; k < pending.length; k += 1) {
			const heredoc = pending[k];
			const body = bodies[k];
			heredoc.start = body.start;
			heredoc.end = body.end;
			heredoc.terminated = body.terminated;
			if (!body.terminated) this.diagnose("UnterminatedHeredoc", heredoc.operatorStart, heredoc.operatorEnd - heredoc.operatorStart);
			if (!heredoc.quoted) heredoc.expansions = this.doubleQuotedContent(body.start, body.end, false, true).expansions;
		}
		return next;
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/materialize.js
const commandSubstitution = (source, raw) => ShellCommandSubstitutionPart.make({
	start: raw.start,
	end: raw.end,
	raw: source.slice(raw.start, raw.end),
	style: raw.style,
	body: raw.body,
	bodyStart: raw.bodyStart,
	bodyEnd: raw.bodyEnd
});
const processSubstitution = (source, raw) => ShellProcessSubstitutionPart.make({
	start: raw.start,
	end: raw.end,
	raw: source.slice(raw.start, raw.end),
	direction: raw.direction,
	body: source.slice(raw.bodyStart, raw.bodyEnd),
	bodyStart: raw.bodyStart,
	bodyEnd: raw.bodyEnd
});
const substitution = (source, raw) => raw.kind === "commandSubstitution" ? commandSubstitution(source, raw) : processSubstitution(source, raw);
const substitutions = (source, raws) => raws.map((inner) => substitution(source, inner));
const expansion = (source, raw) => {
	switch (raw.kind) {
		case "commandSubstitution": return commandSubstitution(source, raw);
		case "variable": return ShellVariablePart.make({
			start: raw.start,
			end: raw.end,
			raw: source.slice(raw.start, raw.end),
			braced: raw.braced,
			expression: source.slice(raw.expressionStart, raw.expressionEnd),
			substitutions: substitutions(source, raw.substitutions)
		});
		case "arithmetic": return ShellArithmeticPart.make({
			start: raw.start,
			end: raw.end,
			raw: source.slice(raw.start, raw.end),
			command: raw.command,
			body: source.slice(raw.bodyStart, raw.bodyEnd),
			bodyStart: raw.bodyStart,
			bodyEnd: raw.bodyEnd,
			substitutions: substitutions(source, raw.substitutions)
		});
	}
};
const part = (source, raw) => {
	const span = {
		start: raw.start,
		end: raw.end,
		raw: source.slice(raw.start, raw.end)
	};
	switch (raw.kind) {
		case "bare": return ShellBarePart.make({
			...span,
			value: raw.value
		});
		case "singleQuoted": return ShellSingleQuotedPart.make({
			...span,
			value: raw.value
		});
		case "ansiC": return ShellAnsiCPart.make({
			...span,
			value: raw.value
		});
		case "doubleQuoted": return ShellDoubleQuotedPart.make({
			...span,
			value: raw.value,
			localized: raw.localized,
			expansions: raw.expansions.map((inner) => expansion(source, inner))
		});
		case "variable":
		case "commandSubstitution":
		case "arithmetic": return expansion(source, raw);
		case "processSubstitution": return processSubstitution(source, raw);
		case "glob": return ShellGlobPart.make(span);
		case "brace": return ShellBracePart.make({
			...span,
			substitutions: substitutions(source, raw.substitutions)
		});
		case "tilde": return ShellTildePart.make({
			...span,
			user: raw.user
		});
		case "opaque": return ShellOpaquePart.make({
			...span,
			substitutions: substitutions(source, raw.substitutions)
		});
	}
};
const word = (source, raw) => ShellWord.make({
	start: raw.start,
	end: raw.end,
	raw: source.slice(raw.start, raw.end),
	parts: raw.parts.map((inner) => part(source, inner))
});
const heredoc = (source, raw) => ShellHeredoc.make({
	delimiter: raw.delimiter,
	quoted: raw.quoted,
	stripTabs: raw.stripTabs,
	body: source.slice(raw.start, raw.end),
	start: raw.start,
	end: raw.end,
	terminated: raw.terminated,
	expansions: raw.expansions.map((inner) => expansion(source, inner))
});
const redirection = (source, raw) => ShellRedirection.make({
	fd: raw.fd === void 0 ? none$1() : some(raw.fd),
	variable: raw.variable === void 0 ? none$1() : some(raw.variable),
	operator: raw.operator,
	target: "kind" in raw.target ? heredoc(source, raw.target) : word(source, raw.target),
	start: raw.start,
	end: raw.end
});
const segment = (source, raw) => ShellSegment.make({
	words: raw.words.map((inner) => word(source, inner)),
	assignments: raw.assignments.map((inner) => ShellAssignment.make({
		name: inner.name,
		append: inner.append,
		value: word(source, inner.value),
		subscript: substitutions(source, inner.subscript),
		start: inner.start,
		end: inner.end,
		raw: source.slice(inner.start, inner.end)
	})),
	redirections: raw.redirections.map((inner) => redirection(source, inner)),
	operator: raw.operator === void 0 ? none$1() : some(raw.operator),
	groupDepth: raw.groupDepth,
	group: raw.group === -1 ? none$1() : some(raw.group),
	function: raw.function === -1 ? none$1() : some(raw.function),
	role: raw.role,
	inPipeline: raw.inPipeline,
	background: raw.background,
	start: raw.start,
	end: raw.end
});
const materialize = (input) => {
	const raw = lex(input);
	return {
		segments: raw.segments.map((inner) => segment(input, inner)),
		groups: raw.groups.map((inner) => ShellGroup.make({
			start: inner.start,
			end: inner.end,
			parent: inner.parent === -1 ? none$1() : some(inner.parent),
			closed: inner.closed
		})),
		functions: raw.functions.map((inner) => ShellFunction.make({
			name: inner.name,
			start: inner.start,
			end: inner.end,
			parent: inner.parent === -1 ? none$1() : some(inner.parent),
			closed: inner.closed
		})),
		comments: raw.comments.map((inner) => ShellComment.make({
			text: input.slice(inner.start + 1, inner.end),
			start: inner.start,
			end: inner.end
		})),
		diagnostics: raw.diagnostics.map((inner) => ShellDiagnostic.make(inner))
	};
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/aliases.js
const MAX_NESTING$2 = 32;
const GROWTH = 16;
const SYNTAX = /* @__PURE__ */ new Set([
	...SHELL_RESERVED_WORDS,
	"[[",
	"case",
	"for",
	"function",
	"select",
	"time",
	"-p",
	"--"
]);
const BODY_OPERATORS = /* @__PURE__ */ new Set([
	"&&",
	"||",
	";",
	"|",
	"|&",
	"&"
]);
const aliasTable = (aliases) => {
	let characters = 0;
	let syntax = false;
	for (const [name, body] of aliases) {
		characters += body.length;
		if (SYNTAX.has(name)) syntax = true;
	}
	return {
		aliases,
		characters,
		syntax,
		bodies: /* @__PURE__ */ new Map()
	};
};
const siteOf = (segment) => {
	if (segment.role === "casePattern") return void 0;
	const { words } = segment;
	let from = 0;
	if (segment.role === "conditional") {
		while (from < words.length && keyword(words[from]) !== "]]") from += 1;
		if (from >= words.length - 1) return void 0;
		from += 1;
	}
	const prefixes = prefixesOf(segment);
	const evaluated = [];
	let index = skipPrefix(words, from, evaluated, prefixes);
	let timed = false;
	let disputed = false;
	while (keyword(words[index]) === "time") {
		const word = words[index];
		if (prefixedBetween(prefixes, words[index - 1]?.end ?? -1, word.start)) break;
		if (timed) disputed = true;
		timed = true;
		index += 1;
		if (keyword(words[index]) === "-p") index += 1;
		if (keyword(words[index]) === "--") {
			disputed = true;
			index += 1;
		}
		index = skipPrefix(words, index, evaluated, prefixes);
	}
	const skipped = evaluated.length > 0 || words.slice(0, index).some((word) => keyword(word) === "coproc");
	return {
		segment,
		index,
		disputed,
		skipped
	};
};
const readText = (source, script) => ({
	source,
	sites: script.segments.map(siteOf),
	heads: new Set(script.functions.map((definition) => definition.start))
});
const groups = (source, segments) => {
	const spans = segments.flatMap((segment) => [
		...segment.words,
		...segment.assignments,
		...segment.redirections
	]).sort((a, b) => a.start - b.start);
	let cursor = 0;
	for (const { start, end } of [...spans, {
		start: source.length,
		end: source.length
	}]) {
		if (/[()]/.test(source.slice(cursor, start))) return true;
		cursor = Math.max(cursor, end);
	}
	return false;
};
const readBody = (source) => {
	let escapes = 0;
	while (source[source.length - 1 - escapes] === "\\") escapes += 1;
	if (escapes % 2 === 1 || /[\n\r\0]/.test(source)) return void 0;
	const script = materialize(source);
	const { segments } = script;
	const last = segments[segments.length - 1];
	if (last === void 0 || last.operator._tag === "Some") return void 0;
	if (script.diagnostics.length > 0 || script.comments.length > 0) return void 0;
	if (groups(source, segments)) return void 0;
	const text = readText(source, script);
	for (const site of text.sites) {
		if (site === void 0 || site.skipped) return void 0;
		const { words, operator, heredocs } = site.segment;
		if (heredocs.length > 0 || operator._tag === "Some" && !BODY_OPERATORS.has(operator.value)) return void 0;
		for (let k = 0; k <= site.index && k < words.length; k += 1) {
			const name = keyword(words[k]);
			if (name !== void 0 && SYNTAX.has(name) && ![
				"!",
				"time",
				"-p",
				"--"
			].includes(name)) return void 0;
		}
		if (site !== text.sites[text.sites.length - 1] || site.index < words.length) continue;
		if (words.length > 0 || site.segment.redirections.length > 0) return void 0;
	}
	return text;
};
const quoted$1 = (word) => {
	let answer = "no";
	for (const part of word.parts) switch (part.kind) {
		case "singleQuoted":
		case "doubleQuoted":
		case "ansiC": return "yes";
		case "bare":
			if (removeContinuations(part.raw) !== part.value) return "yes";
			break;
		case "variable":
		case "commandSubstitution":
		case "arithmetic":
		case "processSubstitution": break;
		default: if (/['"\\]/.test(part.raw)) answer = "maybe";
	}
	return answer;
};
const START = {
	command: true,
	prefixed: false,
	blank: "no"
};
const doubt = (blank) => blank === "no" ? "no" : "maybe";
const expandAliases = (source, script, table, limit) => {
	const { aliases, bodies, syntax } = table;
	const allowed = Math.min(limit, GROWTH * (source.length + table.characters));
	const out = [];
	const unread = [];
	const active = /* @__PURE__ */ new Set();
	let length = 0;
	let added = 0;
	const emit = (text) => {
		out.push(text);
		length += text.length;
	};
	const bodyOf = (name) => {
		if (!bodies.has(name)) bodies.set(name, readBody(aliases.get(name)));
		return bodies.get(name);
	};
	const run = (text, entry) => {
		let cursor = 0;
		let at = entry;
		const refuse = (word) => {
			emit(text.source.slice(cursor, word.start));
			cursor = word.start;
			unread.push({
				offset: length,
				length: word.end - word.start
			});
		};
		text.sites.forEach((site, n) => {
			if (n > 0) at = {
				...START,
				blank: doubt(at.blank)
			};
			if (site === void 0) {
				at = {
					command: false,
					prefixed: false,
					blank: "no"
				};
				return;
			}
			const { words, redirections, assignments } = site.segment;
			if (syntax) {
				const word = words.find((w) => {
					const name = keyword(w);
					return name !== void 0 && SYNTAX.has(name) && aliases.has(name);
				});
				if (word !== void 0) {
					refuse(word);
					at = {
						command: false,
						prefixed: false,
						blank: "no"
					};
					return;
				}
			}
			let i = at.command && !at.prefixed ? site.index : 0;
			for (let k = 1; k < i; k += 1) {
				const name = keyword(words[k]);
				if (keyword(words[k - 1]) !== "coproc" || name === void 0 || !aliases.has(name)) continue;
				refuse(words[k]);
				at = {
					command: false,
					prefixed: false,
					blank: "no"
				};
				return;
			}
			if (i > 0) at = {
				...at,
				blank: doubt(at.blank)
			};
			if (assignments.length > 0) at = {
				...at,
				prefixed: true,
				blank: doubt(at.blank)
			};
			let disputed = site.disputed;
			let redirection = 0;
			for (; i < words.length; i += 1) {
				const word = words[i];
				while ((redirections[redirection]?.start ?? Number.POSITIVE_INFINITY) < word.start) {
					redirection += 1;
					disputed = true;
					at = {
						...at,
						blank: "no"
					};
				}
				if (!at.command && at.blank === "no") break;
				const name = keyword(word);
				if (name !== void 0 && aliases.has(name) && !active.has(name)) {
					const body = bodyOf(name);
					const known = at.command ? !disputed : at.blank === "yes";
					const fits = active.size < MAX_NESTING$2 && body !== void 0 && added + body.source.length + 1 <= allowed;
					if (!known || !fits || text.heads.has(word.start)) {
						refuse(word);
						at = {
							command: false,
							prefixed: false,
							blank: "no"
						};
						break;
					}
					added += body.source.length + 1;
					emit(text.source.slice(cursor, word.start));
					cursor = word.end;
					active.add(name);
					at = run(body, at);
					active.delete(name);
					emit(" ");
					continue;
				}
				const quotes = quoted$1(word);
				if (at.command && isShellAssignment(word)) {
					at = {
						command: true,
						prefixed: true,
						blank: quotes === "no" ? "no" : doubt(at.blank)
					};
					continue;
				}
				at = {
					command: false,
					prefixed: false,
					blank: quotes === "yes" ? at.blank : quotes === "no" ? "no" : doubt(at.blank)
				};
			}
			if (i < words.length) at = {
				command: false,
				prefixed: false,
				blank: "no"
			};
		});
		emit(text.source.slice(cursor));
		return {
			...at,
			blank: /[ \t]$/.test(text.source) ? "yes" : doubt(at.blank)
		};
	};
	run(readText(source, script), START);
	if (added === 0 && unread.length === 0) return void 0;
	const expanded = out.join("");
	const parsed = materialize(expanded);
	return {
		source: expanded,
		script: {
			...parsed,
			diagnostics: [...parsed.diagnostics, ...unread.map((use) => ShellDiagnostic.make({
				code: "UnreadAlias",
				...use
			}))]
		}
	};
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellScript.js
var ShellScript = class ShellScript extends Class("ShellScript")({
	source: String$1,
	segments: ArraySchema(ShellSegment),
	groups: ArraySchema(ShellGroup),
	functions: ArraySchema(ShellFunction),
	comments: ArraySchema(ShellComment),
	diagnostics: ArraySchema(ShellDiagnostic)
}) {
	commands(options) {
		if (options?.aliases !== void 0) return expanded(this, aliasTable(options.aliases), ShellScript.walkCharacterLimit).commands();
		const unread = /* @__PURE__ */ new Set();
		for (const { code, offset } of this.diagnostics) if (code === "UnreadAlias") unread.add(offset);
		return this.segments.map((segment) => {
			const command = ShellCommand.fromSegment(segment);
			if (unread.size === 0) return command;
			const at = segment.words.findIndex((word) => unread.has(word.start));
			if (at === -1) return command;
			const { wrappers, evaluated } = command;
			return ShellCommand.make({
				segment,
				name: none$1(),
				args: segment.words.slice(at),
				wrappers,
				evaluated
			});
		});
	}
	static defaultMaxDepth = 16;
	static walkRecordLimit = 1e4;
	static walkCharacterLimit = 67108864;
	allCommands(options) {
		const shellInput = options?.shellInput === true;
		const requested = options?.maxDepth ?? ShellScript.defaultMaxDepth;
		const maxDepth = typeof requested === "number" && requested >= 0 ? Math.floor(requested) || 0 : 0;
		const table = options?.aliases === void 0 ? void 0 : aliasTable(options.aliases);
		const root = table === void 0 ? this : expanded(this, table, ShellScript.walkCharacterLimit);
		const size = root.source.length + (table?.characters ?? 0);
		const budget = Math.min(maxDepth * size || 0, ShellScript.walkCharacterLimit);
		const scripts = [ShellNestedScript.make({
			depth: 0,
			script: root,
			substitution: none$1(),
			parent: none$1(),
			segment: none$1()
		})];
		const frames = [{
			frame: 0,
			base: 0,
			aliased: table !== void 0,
			input: void 0
		}];
		let nextFrame = 1;
		const truncations = [];
		const unread = [];
		const queue = [];
		const seen = /* @__PURE__ */ new Set();
		let overflow;
		let stopped = false;
		const enqueue = (index) => {
			const entry = scripts[index];
			const { frame, base, input: inherited } = frames[index];
			const depth = entry.depth + 1;
			const push = (body) => {
				if (queue.length >= ShellScript.walkRecordLimit - 1) {
					overflow ??= body;
					return false;
				}
				queue.push(body);
				return true;
			};
			for (const { part, segment } of located(entry.script)) {
				const key = `${frame}:${base + part.start}:${base + part.end}`;
				if (seen.has(key)) continue;
				if (!push({
					kind: "substitution",
					part,
					text: part.body,
					depth,
					parent: index,
					segment
				})) return;
				seen.add(key);
			}
			if (options?.commandStrings !== true && !shellInput) return;
			const alone = entry.script.segments.length === 1 && entry.script.groups.length === 0;
			let segment = -1;
			for (const command of entry.script.commands()) {
				segment += 1;
				const string = readCommandString(command);
				if (string.kind === "unread") unread.push(command);
				if (string.kind === "unread" || string.kind === "none") continue;
				let input;
				if (shellInput) {
					const own = readInput(command);
					input = own === null ? alone ? inherited : void 0 : own;
				}
				const at = {
					kind: "string",
					command,
					depth,
					parent: index,
					segment
				};
				if (string.kind === "read") {
					if (!push({
						...at,
						string,
						text: string.script,
						input
					})) return;
				} else if (shellInput) {
					if (input === void 0 || string.elsewhere) {
						unread.push(command);
						continue;
					}
					const { interactive } = string;
					const read = {
						kind: "read",
						script: input,
						sameShell: false,
						interactive
					};
					if (!push({
						...at,
						string: read,
						text: input,
						input: void 0
					})) return;
				}
			}
		};
		const skip = (body, reason) => {
			if (reason !== "depth") stopped = true;
			if (body.kind === "string") unread.push(body.command);
			else {
				const { part, depth, parent, segment } = body;
				truncations.push(ShellTruncation.make({
					reason,
					depth,
					substitution: part,
					parent,
					segment
				}));
			}
		};
		enqueue(0);
		let lexed = 0;
		const stringBudget = Math.min(budget, ShellScript.defaultMaxDepth * size);
		let strings = 0;
		for (let head = 0; head < queue.length; head += 1) {
			const body = queue[head];
			const { text, depth, parent, segment } = body;
			const full = scripts.length + truncations.length + unread.length >= ShellScript.walkRecordLimit;
			if (depth > maxDepth && !full) {
				skip(body, "depth");
				continue;
			}
			if (options?.shouldStop?.() === true) {
				skip(body, "stopped");
				break;
			}
			if (body.kind === "string") strings += text.length;
			if (full || lexed + text.length > budget || strings > stringBudget) {
				skip(body, "budget");
				break;
			}
			const holder = scripts[parent];
			const at = frames[parent];
			const aliased = body.kind === "substitution" || body.string.sameShell ? at.aliased : table !== void 0 && body.string.interactive;
			let script = ShellScript.make({
				source: text,
				...materialize(text)
			});
			if (aliased && table !== void 0) script = expanded(script, table, budget - lexed - text.length);
			lexed += script.source.length;
			const exact = body.kind === "substitution" && script.source === text && holder.script.source.slice(body.part.bodyStart, body.part.bodyEnd) === text;
			const input = body.kind === "string" ? body.input : void 0;
			frames.push(exact ? {
				frame: at.frame,
				base: at.base + body.part.bodyStart,
				aliased,
				input
			} : {
				frame: nextFrame++,
				base: 0,
				aliased,
				input
			});
			scripts.push(ShellNestedScript.make({
				depth,
				script,
				substitution: body.kind === "substitution" ? some(body.part) : none$1(),
				parent: some(parent),
				segment: some(segment)
			}));
			enqueue(scripts.length - 1);
		}
		if (overflow !== void 0 && !stopped) skip(overflow, "budget");
		return ShellCommandWalk.make({
			maxDepth,
			scripts,
			truncations,
			unread
		});
	}
	substitutions() {
		return located(this).map((entry) => entry.part);
	}
};
const expanded = (script, table, limit) => {
	const result = expandAliases(script.source, script, table, limit);
	return result === void 0 ? script : ShellScript.make({
		source: result.source,
		...result.script
	});
};
const located = (script) => {
	const found = [];
	let index = 0;
	const add = (part) => {
		found.push({
			part,
			segment: index
		});
	};
	const expansion = (part) => {
		if (part.kind === "commandSubstitution") add(part);
		else for (const inner of part.substitutions) add(inner);
	};
	const word = (w) => {
		for (const part of w.parts) switch (part.kind) {
			case "commandSubstitution":
			case "processSubstitution":
				add(part);
				break;
			case "variable":
			case "arithmetic":
			case "brace":
			case "opaque":
				for (const inner of part.substitutions) add(inner);
				break;
			case "doubleQuoted": for (const inner of part.expansions) expansion(inner);
		}
	};
	for (const segment of script.segments) {
		for (const assignment of segment.assignments) {
			for (const inner of assignment.subscript) add(inner);
			word(assignment.value);
		}
		for (const w of segment.words) word(w);
		for (const redirection of segment.redirections) {
			const target = redirection.target;
			if (target.kind === "heredoc") for (const inner of target.expansions) expansion(inner);
			else word(target);
		}
		index += 1;
	}
	return found.sort((a, b) => a.part.start - b.part.start);
};
var ShellNestedScript = class extends Class("ShellNestedScript")({
	depth: Number$1,
	script: ShellScript,
	substitution: Option(ShellSubstitutionPart),
	parent: Option(Number$1),
	segment: Option(Number$1)
}) {};
var ShellTruncation = class extends Class("ShellTruncation")({
	reason: Literals([
		"depth",
		"budget",
		"stopped"
	]),
	depth: Number$1,
	substitution: ShellSubstitutionPart,
	parent: Number$1,
	segment: Number$1
}) {};
var ShellCommandWalk = class extends Class("ShellCommandWalk")({
	maxDepth: Number$1,
	scripts: ArraySchema(ShellNestedScript),
	truncations: ArraySchema(ShellTruncation),
	unread: ArraySchema(ShellCommand)
}) {
	get truncated() {
		return this.truncations.length > 0 || this.unread.length > 0;
	}
	commands() {
		return this.scripts.flatMap((entry) => entry.script.commands());
	}
};
// ../node_modules/.pnpm/@effected+shell@0.7.0_effect@4.2.2/node_modules/@effected/shell/ShellSyntax.js
var ShellSyntax = class ShellSyntax {
	constructor() {}
	static parse(input) {
		return ShellScript.make({
			source: input,
			...materialize(input)
		});
	}
	static parseEffect = fn("effected.shell.ShellSyntax.parseEffect")((input) => sync(() => ShellSyntax.parse(input)));
};
const MAX_NESTING$1 = 8;
const MAX_DIRS = 32;
const parseArgs = (args, spec = {}) => {
	const short = spec.short ?? "";
	const stop = spec.stop ?? "";
	const long = spec.long ?? [];
	const operands = [];
	const flags = [];
	const values = [];
	let endOfOptions = false;
	let i = 0;
	while (i < args.length) {
		const arg = args[i++];
		if (endOfOptions || arg === void 0 || arg === "-" || !arg.startsWith("-")) {
			operands.push(arg);
			continue;
		}
		if (arg === "--") {
			endOfOptions = true;
			continue;
		}
		if (arg.startsWith("--")) {
			const eq = arg.indexOf("=");
			if (eq >= 0) values.push([arg.slice(0, eq), arg.slice(eq + 1)]);
			else if (long.includes(arg)) values.push([arg, args[i++]]);
			else flags.push(arg);
			continue;
		}
		for (let j = 1; j < arg.length; j++) {
			const letter = arg[j];
			const rest = arg.slice(j + 1);
			if (short.includes(letter)) {
				values.push([letter, rest === "" ? args[i++] : rest]);
				break;
			}
			flags.push(letter);
			if (stop.includes(letter)) break;
		}
	}
	return {
		operands,
		flags,
		values
	};
};
const optionValue = (parsed, ...names) => {
	const found = parsed.values.find(([name]) => names.includes(name));
	return {
		present: found !== void 0,
		value: found?.[1]
	};
};
const hasFlag = (parsed, ...names) => parsed.flags.some((flag) => names.includes(flag));
const paths = (values) => values.filter((value) => value !== void 0 && value !== "");
const as = (kind, values) => values.map((path) => [kind, path]);
const allOperands = (kind, spec = {}) => (args) => as(kind, paths(parseArgs(args, spec).operands));
const targetDirectory = {
	short: "tS",
	long: ["--target-directory", "--suffix"]
};
const destinationOf = (parsed) => {
	const directory = optionValue(parsed, "t", "--target-directory");
	if (directory.present) return paths([directory.value]);
	return parsed.operands.length >= 2 ? paths([parsed.operands[parsed.operands.length - 1]]) : [];
};
const destinationOnly = (kind, spec) => (args) => as(kind, destinationOf(parseArgs(args, spec)));
const readTee = (args) => {
	const parsed = parseArgs(args);
	return as(hasFlag(parsed, "a", "--append") ? "edit" : "write", paths(parsed.operands));
};
const readMove = (args) => {
	const parsed = parseArgs(args, targetDirectory);
	return as("edit", paths([optionValue(parsed, "t", "--target-directory").value, ...parsed.operands]));
};
const readInstall = (args) => {
	const parsed = parseArgs(args, {
		short: "mogtS",
		long: [
			"--mode",
			"--owner",
			"--group",
			"--target-directory",
			"--suffix",
			"--context"
		]
	});
	return hasFlag(parsed, "d", "--directory") ? as("other", paths(parsed.operands)) : as("write", destinationOf(parsed));
};
const readDd = (args) => as("write", paths(args.map((arg) => arg?.startsWith("of=") ? arg.slice(3) : void 0)));
const readSed = (args) => {
	const normalized = args.filter((arg, index) => !(arg === "" && args[index - 1] === "-i"));
	const parsed = parseArgs(normalized, {
		short: "efl",
		long: [
			"--expression",
			"--file",
			"--line-length"
		],
		stop: "i"
	});
	if (!hasFlag(parsed, "i", "--in-place") && !parsed.values.some(([name]) => name === "--in-place")) return [];
	const scriptGiven = parsed.values.some(([name]) => [
		"e",
		"f",
		"--expression",
		"--file"
	].includes(name));
	return as("edit", paths(scriptGiven ? parsed.operands : parsed.operands.slice(1)));
};
const readPerl = (args) => {
	const parsed = parseArgs(args, {
		short: "eE",
		stop: "iMmFI"
	});
	if (!hasFlag(parsed, "i")) return [];
	const scriptGiven = parsed.values.some(([name]) => name === "e" || name === "E");
	return as("edit", paths(scriptGiven ? parsed.operands : parsed.operands.slice(1)));
};
const OPERAND_READERS = {
	tee: readTee,
	cp: destinationOnly("write", targetDirectory),
	mv: readMove,
	install: readInstall,
	ln: destinationOnly("other", targetDirectory),
	touch: allOperands("other", {
		short: "dtr",
		long: [
			"--date",
			"--reference",
			"--time"
		]
	}),
	mkdir: allOperands("other", {
		short: "m",
		long: ["--mode", "--context"]
	}),
	truncate: allOperands("edit", {
		short: "sr",
		long: [
			"--size",
			"--reference",
			"--io-blocks"
		]
	}),
	rm: allOperands("other"),
	rmdir: allOperands("other"),
	unlink: allOperands("other"),
	dd: readDd,
	sed: readSed,
	perl: readPerl
};
const SHELLS$1 = /* @__PURE__ */ new Set([
	"bash",
	"sh",
	"zsh",
	"dash",
	"ksh"
]);
const WRITING_OPERATORS = /* @__PURE__ */ new Map([
	[">", "write"],
	[">|", "write"],
	["&>", "write"],
	[">&", "write"],
	[">>", "edit"],
	["&>>", "edit"],
	["<>", "edit"]
]);
const literalOf$2 = (word) => getOrUndefined(word.literal);
const plainVariable = (part, vars) => {
	const name = part.expression;
	if (!Object.hasOwn(vars, name)) return void 0;
	return part.raw === `$${name}` || part.raw === `\${${name}}` ? vars[name] : void 0;
};
const textOf = (word, vars) => {
	const literal = literalOf$2(word);
	if (literal !== void 0 || vars === void 0) return literal;
	let text = "";
	for (const part of word.parts) switch (part.kind) {
		case "bare":
		case "singleQuoted":
		case "ansiC":
			text += part.value;
			break;
		case "variable": {
			const value = plainVariable(part, vars);
			if (value === void 0) return void 0;
			text += value;
			break;
		}
		case "doubleQuoted": {
			if (part.raw.includes("\\")) return void 0;
			let rest = part.value;
			let out = "";
			for (const expansion of part.expansions) {
				if (expansion.kind !== "variable") return void 0;
				const value = plainVariable(expansion, vars);
				const at = rest.indexOf(expansion.raw);
				if (value === void 0 || at < 0) return void 0;
				out += rest.slice(0, at) + value;
				rest = rest.slice(at + expansion.raw.length);
			}
			text += out + rest;
			break;
		}
		default: return;
	}
	return text;
};
const baseName$1 = (name) => name.slice(name.lastIndexOf("/") + 1);
const cdTarget = (current, args) => {
	const operands = parseArgs(args).operands;
	const dir = operands[0];
	if (dir === void 0 || dir === "" || dir === "-" || dir.startsWith("~") || operands.length > 1) return void 0;
	if (posix.isAbsolute(dir)) return [resolve$2(dir)];
	return current === void 0 ? void 0 : [...new Set(current.map((at) => resolve$2(at, dir)))];
};
const eitherDir = (before, after) => {
	if (before === void 0 || after === void 0) return void 0;
	const both = [.../* @__PURE__ */ new Set([...before, ...after])];
	if (both.length > MAX_DIRS) throw new TooComplex();
	return both;
};
const COMPOUND_OPEN = /* @__PURE__ */ new Set([
	"if",
	"while",
	"until",
	"{"
]);
const COMPOUND_CLOSE = /* @__PURE__ */ new Set([
	"fi",
	"done",
	"esac",
	"}"
]);
const COMPOUND_NEUTRAL = /* @__PURE__ */ new Set([
	"then",
	"elif",
	"else",
	"do",
	"!",
	"coproc"
]);
const COMPOUND_HEAD = /* @__PURE__ */ new Set([
	"for",
	"case",
	"select",
	"function"
]);
const nestingAfter = (words, nesting) => {
	let level = nesting;
	for (const word of words) {
		const text = literalOf$2(word);
		if (text === void 0) break;
		if (COMPOUND_OPEN.has(text)) level++;
		else if (COMPOUND_CLOSE.has(text)) level = Math.max(0, level - 1);
		else if (COMPOUND_NEUTRAL.has(text)) continue;
		else if (COMPOUND_HEAD.has(text)) return level + 1;
		else break;
	}
	return level;
};
const commandWordOf = (words) => {
	for (const word of words) {
		const text = literalOf$2(word);
		if (text === void 0 || !(COMPOUND_OPEN.has(text) || COMPOUND_NEUTRAL.has(text) || text === "time")) return word;
	}
};
const behindCoproc = (words) => {
	for (const word of words) {
		const text = literalOf$2(word);
		if (text === "coproc") return true;
		if (text === void 0 || !(COMPOUND_OPEN.has(text) || COMPOUND_NEUTRAL.has(text) || text === "time")) return false;
	}
	return false;
};
const gapClosesGroup = (source, from, to, comments) => {
	for (let at = from; at < to; at++) {
		if (source[at] !== ")") continue;
		if (!comments.some((comment) => comment.start <= at && at < comment.end)) return true;
	}
	return false;
};
const GLOB_MARK = "\0glob:";
const escapeRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const BRACKET = /^\[[!^]?(?:\][^[\]]*|[^[\]]+)\]$/;
const MAX_WILD = 3;
const MAX_BRACE_ITEMS = 16;
const globPartRe = (raw) => {
	if (raw === "*") return "[^/]*";
	if (raw === "?") return "[^/]";
	if (!BRACKET.test(raw)) return void 0;
	const negated = raw[1] === "!" || raw[1] === "^";
	const body = raw.slice(negated ? 2 : 1, -1).replace(/[\\\]^]/g, "\\$&");
	return `[${negated ? "^" : ""}${body}]`;
};
const globOf = (word) => {
	const fresh = () => ({
		lit: "",
		re: "",
		raw: "",
		isGlob: false,
		wild: 0,
		open: false,
		lead: false,
		tail: ""
	});
	const segments = [fresh()];
	let open = false;
	let cutAt = -1;
	const last = () => segments[segments.length - 1];
	const addText = (text, literal = true) => {
		text.split("/").forEach((piece, i) => {
			if (i > 0) segments.push(fresh());
			const segment = last();
			segment.raw += piece;
			if (cutAt >= 0 && segments.length - 1 === cutAt) {
				segment.tail += literal ? piece : piece.replace(/[$`\\*?[{].*/, "");
				return;
			}
			if (literal || !/[$`\\*?[{]/.test(piece)) {
				segment.lit += piece;
				segment.re += escapeRegExp(piece);
			} else if (piece !== "") segment.isGlob = segment.open = true;
		});
	};
	const markGlob = (raw) => {
		const segment = last();
		if (segment.raw === "") segment.lead = raw === "*" || raw === "?";
		segment.raw += raw;
		segment.isGlob = true;
	};
	for (const [index, part] of word.parts.entries()) if (part.kind === "bare" || part.kind === "singleQuoted" || part.kind === "ansiC" || part.kind === "doubleQuoted" && part.expansions.length === 0) addText(part.value);
	else if (cutAt >= 0) {
		if (part.kind === "doubleQuoted") addText(part.value, false);
		else {
			markGlob(part.raw);
			last().open = true;
		}
	} else if (part.kind === "glob") {
		const re = globPartRe(part.raw);
		markGlob(part.raw);
		if (re === void 0) open = last().open = true;
		else {
			last().re += re;
			if (re === "[^/]*" && ++last().wild > MAX_WILD) open = last().open = true;
		}
	} else if (part.kind === "brace") {
		const inner = part.raw.slice(1, -1);
		markGlob(part.raw);
		const items = inner.split(",");
		if (/[/{}$*?['"`\\]|\.\./.test(inner) || items.length > MAX_BRACE_ITEMS || ++last().wild > MAX_WILD) open = last().open = true;
		else last().re += `(?:${items.map(escapeRegExp).join("|")})`;
	} else {
		let rest = "";
		if (part.kind === "doubleQuoted") {
			const first = part.expansions[0];
			const slash = part.value.indexOf("\\");
			let at = first === void 0 ? 0 : part.value.indexOf(first.raw);
			if (slash >= 0 && (at < 0 || slash < at)) at = slash;
			if (at < 0) at = 0;
			if (at > 0) addText(part.value.slice(0, at));
			rest = part.value.slice(at);
		}
		if (index === 0 && segments.length === 1 && last().lit === "") return void 0;
		markGlob("$");
		cutAt = segments.length - 1;
		if (rest !== "") addText(rest.slice(rest.indexOf("/") < 0 ? rest.length : rest.indexOf("/")), false);
	}
	const first = segments.findIndex((segment) => segment.isGlob);
	if (first < 0) return void 0;
	const dir = segments.slice(0, first).map((segment) => segment.lit).join("/");
	const at = { dir: dir === "" && first > 0 ? "/" : dir === "" ? "." : dir };
	let climbs = 0;
	segments.slice(first).forEach((segment, i) => {
		if (!segment.isGlob) climbs += segment.lit === ".." ? 1 : 0;
		else if (segment.open || cutAt >= 0 && first + i > cutAt) {
			const n = segment.raw.match(/\.\./g)?.length ?? 0;
			climbs += n > 0 ? n : !segment.lead && segment.raw.includes(".") ? 1 : 0;
		} else if (first + i === cutAt && segment.re === "") climbs += /^\.{1,2}$/.test(segment.tail) ? 1 : 0;
		else if (!segment.lead && segment.re !== "") try {
			climbs += new RegExp(`^${segment.re}${first + i === cutAt ? "" : "$"}`).test("..") ? 1 : 0;
		} catch {
			climbs++;
		}
	});
	if (climbs > 0) return {
		dir: posix.join(at.dir, ...Array(climbs).fill("..")),
		glob: "open"
	};
	if (open) return {
		...at,
		glob: "open"
	};
	const cut = cutAt >= 0;
	try {
		const kept = segments.slice(first, cut ? cutAt + 1 : void 0).filter((segment) => segment.re !== "");
		const glob = kept.map((segment, i) => new RegExp(`^${segment.re}${cut && i === kept.length - 1 ? "" : "$"}`));
		return {
			...at,
			glob: cut && segments[cutAt]?.re === "" ? "open" : glob
		};
	} catch {
		return {
			...at,
			glob: "open"
		};
	}
};
const wordOf = (word, collector) => {
	collector.check();
	const text = textOf(word, collector.vars);
	if (text !== void 0 || collector.globs === void 0) return text;
	const glob = globOf(word);
	if (glob === void 0) return void 0;
	collector.globs.push(glob);
	return `${GLOB_MARK}${collector.globs.length - 1}`;
};
const isMarked = (arg) => arg?.startsWith(GLOB_MARK) === true;
const emit = (collector, kind, path, cwd) => {
	if (path === void 0 || path === "") return;
	let target = { path };
	if (isMarked(path)) {
		const found = collector.globs?.[Number(path.slice(6))];
		if (found === void 0) return;
		target = {
			path: found.dir,
			glob: found.glob
		};
	}
	if (cwd === void 0) {
		if (!posix.isAbsolute(target.path)) return;
		collector.out.push({
			...target,
			cwd: collector.root,
			kind
		});
		return;
	}
	for (const dir of posix.isAbsolute(target.path) ? cwd.slice(0, 1) : cwd) collector.out.push({
		...target,
		cwd: dir,
		kind
	});
};
const collect = (source, cwd, depth, collector) => {
	const walk = ShellSyntax.parse(source).allCommands();
	if (walk.truncated) return false;
	const walkHasCase = walk.scripts.some((nested) => nested.script.segments.some((segment) => segment.words.some((word) => literalOf$2(word) === "case")));
	const cwdAt = [];
	for (const nested of walk.scripts) {
		const index = cwdAt.length;
		if (nested.script.diagnostics.length > 0) return false;
		let start = cwd;
		if (index > 0) {
			const parent = getOrUndefined(nested.parent);
			const sub = getOrUndefined(nested.substitution);
			const parentScript = parent === void 0 ? void 0 : walk.scripts[parent];
			const parentCwd = parent === void 0 ? void 0 : cwdAt[parent];
			if (parentScript === void 0 || parentCwd === void 0 || sub === void 0) return false;
			let at = -1;
			parentScript.script.segments.forEach((segment, i) => {
				if (segment.start <= sub.start) at = i;
			});
			start = at < 0 ? cwd : parentCwd[at];
		}
		const frames = [start];
		const dirty = [false];
		const here = [];
		const hasGroups = nested.script.segments.some((segment) => segment.groupDepth > 0);
		let nesting = 0;
		let poisoned = walkHasCase && hasGroups;
		let previous;
		let previousOperator;
		let inTest = false;
		let chainBefore;
		let chainDepth = 0;
		let chainCd = false;
		for (const segment of nested.script.segments) {
			collector.check();
			const depthNow = segment.groupDepth;
			const before = previous?.groupDepth ?? 0;
			const ambiguous = previous !== void 0 && before > 0 && depthNow >= before && dirty[before] === true && gapClosesGroup(nested.script.source, previous.end, segment.start, nested.script.comments);
			while (frames.length > depthNow + 1) {
				frames.pop();
				dirty.pop();
			}
			while (frames.length < depthNow + 1) {
				frames.push(frames[frames.length - 1]);
				dirty.push(false);
			}
			if (ambiguous) for (let level = before; level <= depthNow; level++) frames[level] = void 0;
			const outside = nesting === 0;
			nesting = nestingAfter(segment.words, nesting);
			if (poisoned) frames.fill(void 0);
			const current = frames[frames.length - 1];
			here.push(current);
			if (outside && ![
				"&&",
				"|",
				"|&"
			].includes(previousOperator ?? "")) {
				chainBefore = current;
				chainDepth = depthNow;
				chainCd = false;
			}
			const opens = commandWordOf(segment.words)?.raw === "[[";
			const touchesTest = inTest || opens;
			if (opens) inTest = true;
			const closer = segment.words.find((word) => word.raw === "]]");
			if (closer !== void 0) inTest = false;
			const redirections = touchesTest ? closer === void 0 ? [] : segment.redirections.filter((redirection) => redirection.start >= closer.end) : segment.redirections;
			for (const redirection of redirections) {
				const kind = WRITING_OPERATORS.get(redirection.operator);
				if (kind === void 0 || redirection.target.kind !== "word") continue;
				const target = wordOf(redirection.target, collector);
				if (redirection.operator === ">&" && target !== void 0 && /^(\d+|-)$/.test(target)) continue;
				emit(collector, kind, target, current);
			}
			const command = ShellCommand.fromSegment(segment);
			const name = getOrUndefined(command.name);
			const args = command.args.map((word) => wordOf(word, collector));
			const operator = getOrUndefined(segment.operator);
			if (name !== void 0) {
				const base = baseName$1(name);
				if ((base === "cd" || base === "pushd") && args.some(isMarked)) {
					for (const arg of args) if (isMarked(arg)) emit(collector, "other", arg, current);
					frames[frames.length - 1] = void 0;
					dirty[dirty.length - 1] = true;
				} else if (base === "cd" || base === "pushd") {
					if (!([
						"|",
						"|&",
						"&"
					].includes(operator ?? "") || ["|", "|&"].includes(previousOperator ?? "") || behindCoproc(segment.words)) && command.wrappers.length === 0) {
						if (nesting > 0) {
							poisoned = true;
							frames.fill(void 0);
						} else {
							const after = cdTarget(current, args);
							const mayNotRun = operator !== "&&" || previousOperator === "||";
							frames[frames.length - 1] = collector.globs === void 0 ? operator === "||" || previousOperator === "||" ? void 0 : after : mayNotRun ? eitherDir(current, after) : after;
							chainCd = true;
						}
						dirty[dirty.length - 1] = true;
					}
				} else if (base === "popd") {
					frames[frames.length - 1] = void 0;
					dirty[dirty.length - 1] = true;
				} else if (SHELLS$1.has(base) || base === "eval") {
					const text = getOrUndefined(ShellCommand.commandString(command, collector.varMap));
					if (text !== void 0 && depth < MAX_NESTING$1 && !collect(text, current, depth + 1, collector)) return false;
				} else {
					const reader = OPERAND_READERS[base];
					if (reader !== void 0) for (const [kind, path] of reader(args)) emit(collector, kind, path, current);
				}
			}
			if (collector.globs !== void 0 && chainCd && depthNow === chainDepth && nesting === 0 && ![
				"&&",
				"|",
				"|&"
			].includes(operator ?? "")) frames[frames.length - 1] = eitherDir(chainBefore, frames[frames.length - 1]);
			previous = segment;
			previousOperator = operator;
		}
		cwdAt.push(here);
	}
	return true;
};
const readCommand = (command, cwd, options) => {
	try {
		const collector = {
			out: [],
			root: cwd,
			vars: options.vars,
			varMap: new Map(Object.entries(options.vars ?? {})),
			check: options.deadline ?? noDeadline,
			...options.globs === true ? { globs: [] } : {}
		};
		return collect(command, [cwd], 0, collector) ? collector.out : void 0;
	} catch (error) {
		if (error instanceof TooComplex) throw error;
		return;
	}
};
const SCAN_BREAK = /[\s;&|()<>`]/;
const SCAN_CUT = /[$*?[{~]/;
const scanWords = (command, check) => {
	const words = [];
	let word = "";
	let quote;
	for (let i = 0; i < command.length; i++) {
		if (i % 4096 === 0) check();
		const char = command[i];
		if (quote !== void 0) {
			if (char === quote) quote = void 0;
			else if (char === "\\" && quote === "\"" && i + 1 < command.length) word += command[++i];
			else word += char;
		} else if (char === "'" || char === "\"") quote = char;
		else if (char === "\\" && i + 1 < command.length) word += command[++i];
		else if (SCAN_BREAK.test(char)) {
			if (word !== "") words.push(word);
			word = "";
		} else word += char;
	}
	if (word !== "") words.push(word);
	return words;
};
const literalScan = (command, cwd, check) => {
	const tokens = scanWords(command.replace(/\\\r?\n/g, ""), check);
	const words = /* @__PURE__ */ new Set();
	for (const token of tokens) {
		check();
		for (const piece of [token, token.slice(token.lastIndexOf("=") + 1)]) {
			const cut = piece.search(SCAN_CUT);
			const text = cut < 0 ? piece : piece.slice(0, cut);
			if (text !== "") words.add(text);
		}
	}
	const dirs = /* @__PURE__ */ new Set([cwd]);
	tokens.forEach((token, i) => {
		const next = tokens[i + 1];
		if ((token === "cd" || token === "pushd") && next !== void 0 && !SCAN_CUT.test(next)) dirs.add(posix.isAbsolute(next) ? resolve$2(next) : resolve$2(cwd, next));
	});
	const globDirs = /* @__PURE__ */ new Set();
	for (const token of tokens) {
		const at = token.search(/[$*?[{]/);
		if (at < 0) continue;
		const start = token.lastIndexOf("/", at) + 1;
		let climbs = 0;
		for (const piece of token.slice(start).split("/")) {
			const n = piece.match(/\.\./g)?.length ?? 0;
			climbs += n > 0 ? n : /[$*?[{]/.test(piece) && !/^[*?]/.test(piece) && piece.includes(".") ? 1 : 0;
		}
		if (climbs === 0 && !/[*?[{]/.test(token)) continue;
		globDirs.add(posix.join(token.slice(0, start) || ".", ...Array(climbs).fill("..")));
	}
	const relative = [...words, ...globDirs].filter((word) => !posix.isAbsolute(word)).length;
	if (words.size + globDirs.size - relative + relative * dirs.size > 2e3) return void 0;
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const path of words) for (const dir of posix.isAbsolute(path) ? [cwd] : dirs) {
		check();
		const at = resolve$2(dir, path);
		if (seen.has(at)) continue;
		seen.add(at);
		out.push({
			path,
			cwd: dir
		});
	}
	for (const path of globDirs) {
		check();
		for (const dir of posix.isAbsolute(path) ? [cwd] : dirs) out.push({
			path,
			cwd: dir,
			glob: "open"
		});
	}
	return out;
};
const guardTargets = (command, cwd, deadline = noDeadline) => {
	if (command.length > 262144) return {
		targets: [],
		complete: false
	};
	const read = readCommand(command, cwd, {
		globs: true,
		deadline
	});
	if (read !== void 0) return {
		targets: read.map(({ kind: _kind, ...target }) => target),
		complete: true
	};
	const scanned = literalScan(command, cwd, deadline);
	return scanned === void 0 ? {
		targets: [],
		complete: false
	} : {
		targets: scanned,
		complete: true
	};
};
// src/guard/inert.ts
const BUILTINS = /* @__PURE__ */ new Set([
	"cd",
	"echo",
	"pwd",
	"true",
	"false",
	":"
]);
const TOOLS = /* @__PURE__ */ new Set([
	"basename",
	"dirname",
	"head",
	"ls",
	"mkdir",
	"mktemp",
	"rm",
	"tail",
	"wc"
]);
const COPIERS = /* @__PURE__ */ new Set(["cp", "mv"]);
const EXCUSED = /* @__PURE__ */ new Set([
	"cp",
	"mv",
	"mkdir",
	"rm"
]);
const LOOPS = /* @__PURE__ */ new Set([
	"for",
	"while",
	"until"
]);
const KEYWORDS = /* @__PURE__ */ new Set([
	"if",
	"then",
	"elif",
	"else",
	"fi",
	"while",
	"until",
	"do",
	"done",
	"!",
	"{",
	"}"
]);
const PLAIN_NAME = /^[a-z][a-z0-9_]*$/;
const SPECIAL_NAME = /^(?:npm_|zsh_|dis_)|path$|functions$|aliases$|^(?:argv|status|pipestatus|prompt|psvar|histchars|fignore|signals|watch|commands|builtins|options|parameters|modules|mapfile|history|dirstack|nameddirs|userdirs|widgets|keymaps|sysparams)$/;
const settable = (name) => PLAIN_NAME.test(name) && !SPECIAL_NAME.test(name);
const PLAIN_VARIABLE = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}|[0-9@*#?])$/;
const plainWord = (word) => {
	let variables = false;
	for (const part of word.parts) switch (part.kind) {
		case "singleQuoted":
		case "ansiC":
		case "commandSubstitution": break;
		case "bare":
			if (part.raw.includes("$")) return false;
			break;
		case "tilde":
			if (part.raw !== "~") return false;
			break;
		case "glob":
			if (part.raw !== "*" && part.raw !== "?") return false;
			break;
		case "variable":
			if (!PLAIN_VARIABLE.test(part.raw)) return false;
			variables = true;
			break;
		case "doubleQuoted":
			if (part.localized) return false;
			for (const piece of part.pieces) if (typeof piece === "string") {
				if (piece.includes("$")) return false;
			} else if (piece.kind === "variable") {
				if (!PLAIN_VARIABLE.test(piece.raw)) return false;
				variables = true;
			} else if (piece.kind !== "commandSubstitution") return false;
			break;
		default: return false;
	}
	return !(variables && word.joined.includes("["));
};
const substitutes = (word) => word.parts.some((part) => part.kind === "commandSubstitution" || part.kind === "doubleQuoted" && part.expansions.some((each) => each.kind === "commandSubstitution"));
const literalOf$1 = (word) => word === void 0 ? void 0 : getOrUndefined(word.literal);
const HTTPS_REPOSITORY = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?\/[A-Za-z0-9_./~-]+$/;
const CLONE_FLAGS = /* @__PURE__ */ new Set([
	"-q",
	"--quiet",
	"-v",
	"--verbose",
	"--progress",
	"--bare",
	"-n",
	"--no-checkout",
	"--single-branch",
	"--no-single-branch",
	"--no-tags"
]);
const CLONE_VALUES = /* @__PURE__ */ new Set([
	"--depth",
	"-b",
	"--branch",
	"-o",
	"--origin"
]);
const CLONE_VALUE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
const NO_OPTION = /^[A-Za-z0-9_./]/;
const startsPlainly = (word) => {
	const literal = literalOf$1(word);
	if (literal !== void 0) return NO_OPTION.test(literal);
	const [first] = word.parts;
	if (first?.kind === "tilde") return true;
	if (first?.kind === "bare") return NO_OPTION.test(first.raw);
	if (first?.kind !== "doubleQuoted") return false;
	const [piece] = first.pieces;
	return typeof piece === "string" && NO_OPTION.test(piece);
};
const isOneArgument = (word) => word.parts.every(({ kind }) => kind !== "variable" && kind !== "commandSubstitution" && kind !== "glob");
const variableOf = (word) => {
	const [part] = word.parts;
	if (word.parts.length !== 1 || part?.kind !== "doubleQuoted" || part.pieces.length !== 1) return void 0;
	const [piece] = part.pieces;
	const name = typeof piece === "object" && piece.kind === "variable" ? piece.raw.replace(/[${}]/g, "") : "";
	return /^[A-Za-z]/.test(name) ? name : void 0;
};
const isOperand = (word, suspects) => {
	const name = variableOf(word);
	return name === void 0 ? isOneArgument(word) && startsPlainly(word) : !suspects.has(name);
};
const plainClone = (args, suspects) => {
	if (literalOf$1(args[0]) !== "clone") return false;
	const operands = [];
	for (let i = 1; i < args.length; i++) {
		const word = args[i];
		const literal = literalOf$1(word);
		if (literal === "--") {
			operands.push(...args.slice(i + 1));
			break;
		}
		if (literal?.startsWith("-") === true) {
			if (CLONE_FLAGS.has(literal)) continue;
			const equals = literal.indexOf("=");
			const value = equals < 0 ? literalOf$1(args[++i]) : literal.slice(equals + 1);
			if (!CLONE_VALUES.has(equals < 0 ? literal : literal.slice(0, equals)) || !CLONE_VALUE.test(value ?? "")) return false;
			continue;
		}
		if (operands.length === 2 || !isOperand(word, suspects)) return false;
		operands.push(word);
	}
	return operands.length <= 2 && HTTPS_REPOSITORY.test(literalOf$1(operands[0]) ?? "");
};
const REGISTRY_PACKAGE = /^(?:okfit|@okfit\/(?:cli|plugin))(?:@(?:[0-9]+(?:\.[0-9]+){0,2}|[a-z]+))?$/;
const registryView = (args, suspects) => literalOf$1(args[0]) === "view" && REGISTRY_PACKAGE.test(literalOf$1(args[1]) ?? "") && args.slice(2).every((word) => literalOf$1(word) === "--json" || isOperand(word, suspects));
const plainFor = (segment, command) => segment.words[segment.words.length - command.args.length - 1]?.joined === "for" && settable(command.args[0]?.joined ?? "") && command.args[1]?.joined === "in";
const CLI_FILE = /(?:^|\/)(?:\.?bin|node_modules|dist)\/|\.(?:[cm]?[jt]s|cmd|exe|ps1|bat)$/i;
const never = () => false;
const inertSegments = (walk) => {
	const top = walk.scripts[0]?.script;
	if (walk.truncated || top === void 0) return never;
	const suspects = /* @__PURE__ */ new Set();
	const commands = /* @__PURE__ */ new Map();
	for (const { script } of walk.scripts) {
		if (script.diagnostics.length > 0 || script.functions.length > 0 || script.comments.length > 0) return never;
		for (const segment of script.segments) {
			const command = ShellCommand.fromSegment(segment);
			if (segment.role !== "command" || command.wrappers.length > 0 || command.evaluated.length > 0) return never;
			if (segment.assignments.length > 0 && segment.words.length > 0) return never;
			for (const { name, value } of segment.assignments) {
				if (!settable(name) || !plainWord(value)) return never;
				if (!startsPlainly(value)) suspects.add(name);
			}
			if (!segment.words.every(plainWord)) return never;
			if (plainFor(segment, command) && !command.args.slice(2).every((word) => isOneArgument(word) && startsPlainly(word))) suspects.add(command.args[0].joined);
			for (const { mode, target, variable } of segment.redirections) {
				const to = target.kind === "word" ? literalOf$1(target) : void 0;
				const discards = (mode === "output" || mode === "append") && to === "/dev/null";
				if (isSome(variable) || !(discards || mode === "duplicate" && to !== void 0)) return never;
			}
			commands.set(segment, command);
		}
	}
	const excused = /* @__PURE__ */ new Set();
	let copier;
	let loops = false;
	let background = false;
	for (const [segment, command] of commands) {
		background ||= segment.background;
		loops ||= segment.words.some((word) => LOOPS.has(word.joined));
		const name = getOrUndefined(command.name);
		if (name === void 0) {
			if (!segment.words.every((word) => KEYWORDS.has(word.joined))) return never;
			continue;
		}
		if (!segment.words.slice(0, -command.args.length - 1).every((word) => KEYWORDS.has(word.joined))) return never;
		if (copier !== void 0 && (COPIERS.has(name) || name === "git")) return never;
		const copies = COPIERS.has(name) || name === "git" && plainClone(command.args, suspects);
		if (!copies && !BUILTINS.has(name) && !TOOLS.has(name) && !(name === "npm" && registryView(command.args, suspects)) && !(name === "for" && plainFor(segment, command))) return never;
		if (copies) copier = segment;
		if (COPIERS.has(name) && command.args.some((word) => CLI_FILE.test(literalOf$1(word) ?? ""))) continue;
		if (EXCUSED.has(name) || name === "git" || name === "npm" || name === "for") excused.add(segment);
	}
	if (copier !== void 0) {
		if (loops || background) return never;
		const last = top.segments.findLastIndex((segment) => {
			const name = commands.get(segment)?.name;
			return name !== void 0 && isSome(name) && !BUILTINS.has(name.value);
		});
		if (top.segments[last] !== copier || top.segments.some((segment) => segment.inPipeline)) return never;
		if (top.segments.slice(last + 1).some(({ words, assignments }) => [...words, ...assignments.map(({ value }) => value)].some(substitutes))) return never;
	}
	return (segment) => excused.has(segment);
};
const VARIABLE = "OKFIT_TRUSTED_ROOTS";
const HAND_OVER = "Give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.";
const TOO_LONG_REASON = [
	"okfit: refusing to run this command unchecked.",
	"A word of an assignment in it is too long for the profile-code grant check to read, and only the user grants profile code.",
	"Split it into smaller commands, or give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal."
].join("\n");
const MAX_SHOWN_WORD = 40;
const shown = (word) => {
	const clean = Array.from(word.slice(0, 160).replace(/[\p{C}\p{Z}`]+/gu, " ").trim());
	return `\`${clean.length > MAX_SHOWN_WORD || word.length > 160 ? `${clean.slice(0, MAX_SHOWN_WORD).join("")}…` : clean.join("")}\``;
};
const trustDenyReason = (finding, words = []) => [sentences(finding), ...words.length > 0 ? [`Matched in the command (its own text, quoted): ${words.map(shown).join(", then ")}.`] : []].join("\n");
const sentences = (finding) => finding === "too-long" ? TOO_LONG_REASON : finding === "trust" ? [
	"okfit: refusing to run `okfit trust`.",
	"Profile code runs with the user's permissions, so only the user grants it: an agent must not grant it, on its own or when asked to.",
	`${HAND_OVER} \`okfit trust --list\` and \`okfit trust --dry-run\` are allowed.`
].join("\n") : [
	`okfit: refusing to set ${VARIABLE}.`,
	"It grants profile code to every okfit run it reaches, with no review, so only the user sets it: an agent must not grant profile code, on its own or when asked to.",
	HAND_OVER
].join("\n");
const MAX_NESTING = 8;
const SHELLS = /* @__PURE__ */ new Set([
	"bash",
	"sh",
	"zsh",
	"dash",
	"ksh",
	"eval"
]);
const NAMES_SHELL = /(?:^|[^\w-])(?:bash|sh|zsh|dash|ksh)(?![\w-])/;
const STRING_RUNNERS = /* @__PURE__ */ new Set([
	"fish",
	"csh",
	"tcsh",
	"su",
	"runuser",
	"ssh",
	"expect",
	"busybox",
	"script",
	"watch",
	"doas",
	"sg"
]);
const READERS = /* @__PURE__ */ new Set([
	"grep",
	"egrep",
	"fgrep",
	"zgrep",
	"rg",
	"ag",
	"ack",
	"ugrep",
	"cat",
	"zcat",
	"tac",
	"nl",
	"less",
	"more",
	"bat",
	"ls",
	"head",
	"tail",
	"wc",
	"diff",
	"which",
	"whereis",
	"type",
	"man"
]);
const GIT_READERS = /* @__PURE__ */ new Set([
	"grep",
	"log",
	"show",
	"diff",
	"blame",
	"shortlog",
	"describe",
	"status",
	"ls-files",
	"ls-tree",
	"cat-file",
	"rev-list",
	"reflog"
]);
const GIT_VALUE_OPTIONS = /* @__PURE__ */ new Set([
	"-C",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--attr-source",
	"--shallow-file",
	"--config-env"
]);
const gitReads = (words) => {
	for (let i = 1; i < words.length; i++) {
		const word = words[i];
		if (word === void 0) return false;
		if (word === "-c" || /^-c./.test(word) || word.startsWith("--config-env")) return false;
		if (word.startsWith("-")) {
			if (GIT_VALUE_OPTIONS.has(word)) i++;
			continue;
		}
		if (!GIT_READERS.has(word)) return false;
		return !(word === "grep" && words.slice(i + 1).some((arg) => arg !== void 0 && /^(?:-O|--open-files-in-pager)/.test(arg)));
	}
	return false;
};
const GH_REQUESTS = /* @__PURE__ */ new Set([
	"api",
	"browse",
	"issue",
	"label",
	"pr",
	"release",
	"repo",
	"run",
	"search",
	"workflow"
]);
const gitSubcommandAt = (words) => {
	let at = 1;
	for (let word = words[at]; word !== void 0; word = words[at]) {
		if (!word.startsWith("-")) return at;
		at += GIT_VALUE_OPTIONS.has(word) || word === "-c" ? 2 : 1;
	}
	return words.length;
};
const GIT_BUILTINS = /* @__PURE__ */ new Set([
	...GIT_READERS,
	"add",
	"apply",
	"branch",
	"checkout",
	"cherry-pick",
	"clean",
	"commit",
	"fetch",
	"init",
	"ls-remote",
	"merge",
	"mv",
	"pull",
	"push",
	"remote",
	"reset",
	"restore",
	"revert",
	"rm",
	"stash",
	"switch",
	"tag",
	"worktree"
]);
const GIT_CONFIG_WORD = /^(?:-c|--config-env(?:=|$))/;
const GIT_PROGRAM_OPTION = /^--(?:rec|e|u)/;
const withoutGitDirectories = (words) => {
	const end = gitSubcommandAt(words);
	if (!GIT_BUILTINS.has(words[end] ?? "") || words.slice(1, end).some((word) => GIT_CONFIG_WORD.test(word ?? "")) || words.slice(end + 1).some((word) => GIT_PROGRAM_OPTION.test(word ?? ""))) return words;
	return words.map((word, i) => i > 0 && i < end && (GIT_VALUE_OPTIONS.has(words[i - 1] ?? "") || GIT_VALUE_OPTIONS.has(word?.split("=")[0] ?? "")) ? "" : word);
};
const PRINTERS = /* @__PURE__ */ new Set(["echo", "printf"]);
const INTERPRETERS = /* @__PURE__ */ new Set([
	"node",
	"nodejs",
	"python",
	"python3",
	"ruby",
	"perl",
	"php",
	"deno",
	"bun",
	"tsx",
	"ts-node"
]);
const RUNNERS = /* @__PURE__ */ new Set([
	"pnpm",
	"npm",
	"npx",
	"pnpx",
	"yarn",
	"bun",
	"bunx",
	"dlx"
]);
const ASSIGNERS = /* @__PURE__ */ new Set([
	"export",
	"declare",
	"typeset",
	"readonly",
	"local",
	"env"
]);
const OTHER_SUBCOMMANDS = /* @__PURE__ */ new Set([
	"validate",
	"init",
	"context",
	"verify",
	"sync",
	"lint",
	"graph",
	"stale",
	"query",
	"mv",
	"bundles",
	"new",
	"untrust"
]);
const baseName = (name) => name.slice(name.lastIndexOf("/") + 1);
const stripExtension = (name) => name.replace(/\.(?:[cm]?[jt]s|cmd|exe|ps1|bat)$/i, "");
const WINDOWS_NAME = /\.(?:cmd|exe|ps1|bat)$/i;
const PACKAGE_DIRECTORIES = [
	"node_modules/okfit/",
	"@okfit/cli/",
	"@okfit/plugin/",
	"packages/cli/",
	"packages/plugin/"
];
const underOkfitPackage = (word) => {
	if (!/\.[cm]?[jt]s$/.test(word)) return false;
	const padded = `/${word}`;
	return PACKAGE_DIRECTORIES.some((directory) => padded.includes(`/${directory}`));
};
const namesOkfit = (word) => {
	if (/^(?:npm:|jsr:)?(?:okfit|@okfit\/(?:cli|plugin))(?:@[^/\s]+)?$/.test(word)) return true;
	const named = baseName(word);
	const base = stripExtension(named);
	if (base === "okfit" || WINDOWS_NAME.test(named) && base.toLowerCase() === "okfit") return true;
	return base === "bin" && /(?:^|\/)(?:@okfit\/(?:cli|plugin)|packages\/(?:cli|plugin))\//.test(word);
};
const NEGATED_READ_ONLY = /^--(?:no-)?(?:list|dry-run)=|^--no-(?:list|dry-run)$/;
const readOnlyFrom = (words) => {
	const flag = new Array(words.length + 1).fill(false);
	const negated = new Array(words.length + 1).fill(false);
	const help = new Array(words.length + 1).fill(false);
	for (let i = words.length - 1; i >= 0; i--) {
		const word = words[i];
		flag[i] = flag[i + 1] === true || word === "--list" || word === "--dry-run";
		negated[i] = negated[i + 1] === true || word !== void 0 && NEGATED_READ_ONLY.test(word);
		help[i] = word === "--" ? false : word === "--help" || word === "-h" || help[i + 1] === true;
	}
	return (from) => flag[from] === true && negated[from] !== true || help[from] === true;
};
const readOnly = (words) => readOnlyFrom(words)(0);
const runsTrustFrom = (words) => {
	const count = words.length;
	const answer = new Uint8Array((count + 1) * 4);
	for (let at = count - 1; at >= 0; at--) {
		const word = words[at];
		for (let ended = 0; ended < 2; ended++) {
			answer[at * 4 + ended * 2 + 1] = answer[(at + 1) * 4 + ended * 2];
			let value;
			if (word === void 0) value = 1;
			else if (ended === 0 && word === "--") value = answer[(at + 1) * 4 + 2];
			else if (ended === 0 && word.startsWith("-")) value = answer[(at + 1) * 4 + (word === "--audience" ? 1 : 0)];
			else if (word === "trust") value = 1;
			else if (OTHER_SUBCOMMANDS.has(word)) value = 0;
			else value = answer[(at + 1) * 4 + ended * 2];
			answer[at * 4 + ended * 2] = value;
		}
	}
	const readOnlyAt = readOnlyFrom(words);
	return (from) => answer[from * 4] === 1 && !readOnlyAt(from);
};
const literalOf = (word) => getOrUndefined(word.literal);
const unquote = (text) => {
	if (!text.includes("'") && !text.includes("\"") && !text.includes("\\")) return text;
	const out = [];
	let quote;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quote === "'") {
			if (char === "'") quote = void 0;
			else out.push(char);
		} else if (char === "\\") {
			const next = text[i + 1];
			if (next === void 0) break;
			if (quote === "\"" && !"$`\"\\\n".includes(next)) out.push(char);
			out.push(next);
			i++;
		} else if (char === "'" && quote === void 0) quote = "'";
		else if (char === "\"") quote = quote === "\"" ? void 0 : "\"";
		else out.push(char);
	}
	return out.join("");
};
const ROOTS_WORD = new RegExp(`^["']?(?:(?:export|declare|typeset|readonly|local|env)\\s+(?:-\\S+\\s+)*)?${VARIABLE}\\+?=`);
const ROOTS_TEXT = new RegExp(`(?:^|[\\s;&|("'\`])(?:(?:export|declare|typeset|readonly|local|env)\\s+(?:-\\S+\\s+)*)?${VARIABLE}\\+?=`);
const ROOTS_CODE = new RegExp(`${VARIABLE}["'\\]}\\s]*(?:\\+?=(?!=)|:)`);
const COMPUTED_NAME = /^["']?[^=\s$`]*[$`][^=\s]*=/;
const assignsRoots = (text) => ROOTS_TEXT.test(text) || ROOTS_TEXT.test(unquote(text));
const trustMatch = (...words) => ({
	finding: "trust",
	words
});
const rootsMatch = (word = VARIABLE) => ({
	finding: "trusted-roots",
	words: [word.split("=", 1)[0] ?? word]
});
const okfitThenTrust = (words) => {
	const last = words.lastIndexOf("trust");
	if (last < 0) return void 0;
	const readOnlyAt = readOnlyFrom(words);
	for (let i = 0; i < last; i++) {
		const word = words[i];
		if (namesOkfit(word) && !readOnlyAt(i + 1)) return trustMatch(word, "trust");
	}
};
const looseFinding = (text) => {
	if (ROOTS_TEXT.test(text)) return rootsMatch();
	for (const statement of text.split(/[;&|\n]+/)) {
		const words = statement.split(/[\s"'`()<>{}\\]+/).filter((word) => word !== "");
		const found = okfitThenTrust(words);
		if (found !== void 0) return found;
	}
};
const CODE_SEPARATORS = /[\s"'`()<>{}[\],;:&|\\]+/;
const codeFinding = (code) => {
	if (ROOTS_TEXT.test(code) || ROOTS_CODE.test(code) || ROOTS_CODE.test(unquote(code))) return rootsMatch();
	return okfitThenTrust(code.split(CODE_SEPARATORS).filter((word) => word !== ""));
};
const quoted = (words) => words.map((word) => word === void 0 ? "\"$_\"" : `'${word.replaceAll("'", "'\\''")}'`).join(" ");
const envSplitStrings = (words) => {
	const strings = [];
	const at = words.findIndex((word) => word !== void 0 && baseName(word) === "env");
	if (at < 0) return strings;
	for (let i = at + 1; i < words.length; i++) {
		const word = words[i];
		if (word === void 0 || !word.startsWith("-")) continue;
		if (word.startsWith("--")) {
			const [flag, ...value] = word.split("=");
			if (flag.length < 3 || !"--split-string".startsWith(flag)) continue;
			const given = value.join("=");
			const next = given !== "" ? given : words[i + 1];
			if (next !== void 0) strings.push(next);
			continue;
		}
		const match = /^-[A-Za-z]*S([\s\S]*)$/.exec(word);
		if (match === null) continue;
		const next = match[1] !== "" ? match[1] : words[i + 1];
		if (next !== void 0) strings.push(next);
	}
	return strings;
};
const gitConfigCommands = (words) => {
	const commands = [];
	const at = gitSubcommandAt(words);
	const alias = words[at] ?? "";
	const plainKey = `alias.${alias}`.toLowerCase();
	const run = /* @__PURE__ */ new Map();
	const take = (pair, beforeSubcommand) => {
		const equals = pair?.indexOf("=") ?? -1;
		if (pair === void 0 || equals < 0) return;
		const value = pair.slice(equals + 1);
		const key = pair.slice(0, equals);
		const plain = key.length === plainKey.length && key.toLowerCase() === plainKey;
		const long = /^alias\.(.*)\.command$/is.exec(key)?.[1] === alias;
		if (beforeSubcommand && value.startsWith("!") && (plain || long)) run.set(plain ? "plain" : "long", value.slice(1));
		if (value.startsWith("!")) commands.push(value.slice(1));
		else if (/\s/.test(value)) commands.push(value);
	};
	for (let i = 1; i < words.length; i++) {
		const word = words[i];
		if (word === void 0) continue;
		if (word === "-c" || word === "--config") take(words[i + 1], i < at);
		else if (/^-c./.test(word) && !word.startsWith("--")) take(word.slice(2), i < at);
		else if (word.startsWith("--config=")) take(word.slice(9), i < at);
		else if (word === "--upload-pack" || word === "-u" && alias === "clone") commands.push(words[i + 1] ?? "");
		else if (word.startsWith("--upload-pack=")) commands.push(word.slice(14));
		else if (word.startsWith("-O") && word.length > 2) commands.push(word.slice(2));
		else if (word.startsWith("--open-files-in-pager=")) commands.push(word.slice(22));
		else if (word.startsWith("alias.") && !word.includes("=") && words[i + 1]?.startsWith("!")) commands.push(words[i + 1].slice(1));
	}
	if (run.size > 0) {
		const given = quoted(words.slice(at + 1));
		for (const command of run.values()) commands.push(`${command} ${given}`);
	}
	return commands;
};
const FILE_WRITERS = /* @__PURE__ */ new Set([
	"tee",
	"dd",
	"sponge"
]);
const trustAt = (named, words) => {
	const trustFrom = runsTrustFrom(words);
	const cli = named.findIndex((word, i) => word !== void 0 && (namesOkfit(word) || underOkfitPackage(word)) && trustFrom(i + 1));
	if (cli < 0) return void 0;
	const trust = words.findIndex((word, i) => i > cli && words[i - 1] !== "--audience" && (word === void 0 || word === "trust"));
	return trust < 0 ? [cli] : [cli, trust];
};
const segmentFinding = (segment, nested, source, inert) => {
	const command = ShellCommand.fromSegment(segment);
	const name = getOrUndefined(command.name);
	const base = name === void 0 ? void 0 : baseName(name);
	const reader = base !== void 0 && (READERS.has(base) || base === "git" && gitReads([name, ...command.args.map(literalOf)]));
	const ghWords = name === "gh" ? command.args.map(literalOf) : [];
	const ghGit = ghWords.indexOf("--");
	const ghRequest = GH_REQUESTS.has(ghWords[0] ?? "");
	const printer = base !== void 0 && (PRINTERS.has(base) || ghGit < 0 && ghRequest);
	if (segment.assignments.some((assignment) => assignment.name === VARIABLE)) return rootsMatch();
	if (!reader) {
		const assigning = command.wrappers.includes("env") || base !== void 0 && ASSIGNERS.has(base);
		for (const word of segment.words) {
			const text = word.joined;
			if (ROOTS_WORD.test(text) || ROOTS_WORD.test(unquote(text))) return rootsMatch(text);
			if (!assigning) continue;
			if (text.length > 8192) return {
				finding: "too-long",
				words: []
			};
			if (COMPUTED_NAME.test(text)) return rootsMatch(text);
		}
	}
	if (segment.redirections.some((redirection) => redirection.writes) || base !== void 0 && FILE_WRITERS.has(base)) {
		for (const heredoc of segment.heredocs) if (assignsRoots(heredoc.joined)) return rootsMatch();
		for (const redirection of segment.redirections) if (redirection.mode === "hereString" && redirection.target.kind === "word" && assignsRoots(redirection.target.joined)) return rootsMatch();
	}
	for (const text of envSplitStrings(segment.words.map(literalOf))) {
		const split = getOrUndefined(ShellCommand.splitString(text));
		const found = nested(split === void 0 ? text : quoted(split.map((word) => getOrUndefined(word.value))));
		if (found !== void 0) return found;
	}
	if (reader || printer) return void 0;
	const words = [name, ...command.args.map(literalOf)];
	if (base !== void 0 && SHELLS.has(base)) {
		const text = getOrUndefined(ShellCommand.commandString(command));
		if (text !== void 0) {
			const found = nested(text);
			if (found !== void 0 || !NAMES_SHELL.test(text)) return found;
		}
		for (const heredoc of segment.heredocs) {
			const found = nested(heredoc.joined);
			if (found !== void 0) return found;
		}
		for (const redirection of segment.redirections) {
			if (redirection.mode !== "hereString" || redirection.target.kind !== "word") continue;
			const found = nested(unquote(redirection.target.joined));
			if (found !== void 0) return found;
		}
		if (text !== void 0) return void 0;
		return looseFinding(source);
	}
	const lines = [];
	if (base !== void 0 && STRING_RUNNERS.has(base)) {
		for (const word of words.slice(1)) if (word !== void 0 && /\s/.test(word)) lines.push(word);
	}
	if (base === "trap") {
		for (const word of words.slice(1)) if (word !== void 0 && word !== "") lines.push(word);
	}
	if (base === "git") lines.push(...gitConfigCommands(words));
	if (ghGit >= 0) lines.push(...gitConfigCommands([
		"git",
		"clone",
		...ghWords.slice(ghGit + 1)
	]));
	for (const text of lines) {
		const found = nested(text);
		if (found !== void 0) return found;
	}
	if (name === void 0 && command.args.length > 0 && words.includes("trust") && !readOnly(words)) return trustMatch(segment.words[0]?.joined ?? "", "trust");
	const named = base === "git" ? withoutGitDirectories(words) : ghRequest && ghGit >= 0 ? words.map((word, i) => i > 0 && i <= ghGit ? "" : word) : words;
	const at = trustAt(named, words);
	const known = (word) => word ?? "";
	if (at !== void 0 && !(inert(segment) && trustAt(named, words.map(known)) === void 0)) return trustMatch(...at.map((i) => i === 0 ? name ?? "" : command.args[i - 1]?.joined ?? ""));
	if (base !== void 0 && RUNNERS.has(base) && words.includes(void 0) && words.includes("trust") && !readOnly(words)) return trustMatch(name ?? "", "trust");
	if (base !== void 0 && INTERPRETERS.has(base)) {
		for (const word of words.slice(1)) {
			const found = word === void 0 ? void 0 : codeFinding(word);
			if (found !== void 0) return found;
		}
		for (const heredoc of segment.heredocs) {
			const found = codeFinding(heredoc.joined);
			if (found !== void 0) return found;
		}
	}
};
const scriptFinding = (script, source, depth, check) => {
	const walk = script.allCommands();
	let isInert;
	const inert = (segment) => {
		if (depth > 0) return false;
		isInert ??= inertSegments(walk);
		return isInert(segment);
	};
	let unreadable = walk.truncated;
	for (const { script: each } of walk.scripts) {
		if (each.diagnostics.length > 0) unreadable = true;
		for (const segment of each.segments) {
			check();
			const found = segmentFinding(segment, (text) => depth >= MAX_NESTING ? looseFinding(text) : textFinding(text, depth + 1, check), source, inert);
			if (found !== void 0) return found;
		}
	}
	return unreadable ? looseFinding(source) : void 0;
};
const textFinding = (text, depth, check) => scriptFinding(ShellSyntax.parse(text), text, depth, check);
const findTrust = (command, check = noDeadline) => textFinding(command, 0, check);
// src/guard/main.ts
const WRITE_TOOLS = [
	"Write",
	"Edit",
	"MultiEdit",
	"NotebookEdit"
];
const FAILED_UNEXPECTEDLY = "okfit: the access guard failed unexpectedly; allowing this call.\n";
const CLI_FAILED = "okfit: could not ask the okfit CLI what is read-only; allowing this call.\n";
const ALLOW = { decision: "allow" };
const ceilingReason = (path, root, ceiling) => [
	`okfit: refusing to write ${path}.`,
	`It is inside bundle "${root.name}", ${ceiling.state === "read" ? "which its own okfit.toml makes read-only wherever it is mounted (access = \"read\" under [bundle])" : "whose own okfit.toml could not be read, so whether this project may write it is not known"}${ceiling.also.length === 0 ? "" : `; this project mounts it read-only too (${ceiling.also.join(", ")}, in ${root.where})`}.`,
	ceiling.state === "read" ? "Make the change in the repository that holds the bundle: no setting of this project can lift this." : "Ask the user, or a session in the repository that holds the bundle, to repair that file; then try again."
].join("\n");
const denyReason = (path, root) => {
	if (root.ceiling !== void 0) return ceilingReason(path, root, root.ceiling);
	return [
		`okfit: refusing to write ${path}.`,
		`It is inside ${root.kind} "${root.name}", which ${root.enclosing === true ? "the project around it" : "this project"} mounts read-only (access = "read" in ${root.where}).`,
		root.enclosing === true ? "Make the change in a separate clone of that repository, or ask the user to set access = \"read-write\" for it there if it should be edited in place." : "Make the change in that repository itself, or ask the user to set access = \"read-write\" for it if this project should write there."
	].join("\n");
};
const TOO_COMPLEX_REASON = [
	"okfit: refusing to run this command unchecked.",
	"The access guard could not check it against what this project mounts read-only in time: it is too long or too complex to read, or names a path too long to resolve.",
	"Split it into smaller commands, or ask the user to run it."
].join("\n");
const GUARD_BUDGET_MS = 3e3;
const GUARD_TOTAL_MS = 9e3;
const memo = (fn) => {
	const cache = /* @__PURE__ */ new Map();
	return (path) => {
		if (cache.has(path)) return cache.get(path);
		const value = fn(path);
		cache.set(path, value);
		return value;
	};
};
const shownPath = (target) => isAbsolute(target.path) ? target.path : resolve$2(target.cwd, target.path);
const asRequest = (value) => {
	if (!isRecord(value)) return void 0;
	const r = value;
	if (typeof r.tool !== "string" || typeof r.cwd !== "string" || typeof r.project_dir !== "string") return void 0;
	return {
		tool: r.tool,
		cwd: r.cwd,
		project_dir: r.project_dir,
		...typeof r.file_path === "string" ? { file_path: r.file_path } : {},
		...typeof r.command === "string" ? { command: r.command } : {},
		...typeof r.patch === "string" ? { patch: r.patch } : {},
		...typeof r.notebook_path === "string" ? { notebook_path: r.notebook_path } : {},
		...typeof r.started_ms === "number" && Number.isFinite(r.started_ms) ? { started_ms: r.started_ms } : {}
	};
};
const decide = (input, deps) => {
	const now = deps.now ?? Date.now;
	let startedAt = deps.startedAt ?? now();
	try {
		const request = asRequest(input);
		if (request === void 0) return ALLOW;
		const isBash = request.tool === "Bash";
		const isPatch = request.tool === "Patch";
		if (!isBash && !isPatch && !WRITE_TOOLS.includes(request.tool)) return ALLOW;
		const filePath = request.file_path ?? (request.tool === "NotebookEdit" ? request.notebook_path : void 0);
		const subject = isBash ? request.command : isPatch ? request.patch : filePath;
		if (subject === void 0) return ALLOW;
		if (isBash && subject.length > 262144) return {
			decision: "deny",
			reason: TOO_COMPLEX_REASON
		};
		if (request.started_ms !== void 0) startedAt = Math.min(startedAt, request.started_ms);
		const hardCap = startedAt + GUARD_TOTAL_MS;
		const left = hardCap - now();
		if (left <= 0) return {
			decision: "deny",
			reason: TOO_COMPLEX_REASON
		};
		if (isBash) {
			const found = findTrust(subject, deadlineAt(Math.min(now() + GUARD_BUDGET_MS, hardCap), now));
			if (found !== void 0) return {
				decision: "deny",
				reason: trustDenyReason(found.finding, found.words)
			};
		}
		const snapshot = deps.snapshot(request.project_dir, Math.min(left, CLI_TIMEOUT_MS));
		if (snapshot === void 0) return ALLOW;
		let { roots } = snapshot.envelope;
		if (roots.length === 0 && (snapshot.envelope.mounts ?? []).length === 0) return ALLOW;
		let check = deadlineAt(Math.min(now() + GUARD_BUDGET_MS, hardCap), now);
		check();
		let targets;
		if (isBash) {
			const read = deps.targets === void 0 ? guardTargets(subject, request.cwd, check) : {
				targets: deps.targets(subject, request.cwd),
				complete: true
			};
			if (!read.complete) return {
				decision: "deny",
				reason: TOO_COMPLEX_REASON
			};
			targets = read.targets;
		} else targets = isPatch ? patchTargets(subject, request.cwd) : [{
			path: subject,
			cwd: request.cwd
		}];
		const real = memo(deps.real);
		const readLink = memo(deps.readLink ?? nodeReadLink);
		const reached = function* () {
			for (const target of targets) {
				if (tooLong(target.path, target.cwd)) continue;
				yield* placesOf(target.path, target.cwd, real, readLink, check);
			}
		};
		const unseen = unseenConfigs(snapshot, reached());
		if (unseen.length > 0) {
			const again = hardCap - now();
			if (again <= 0) return {
				decision: "deny",
				reason: TOO_COMPLEX_REASON
			};
			roots = deps.snapshot(request.project_dir, Math.min(again, 8e3), unseen)?.envelope.roots ?? roots;
			check = deadlineAt(Math.min(now() + GUARD_BUDGET_MS, hardCap), now);
		}
		for (const target of targets) {
			check();
			if (tooLong(target.path, target.cwd)) return {
				decision: "deny",
				reason: TOO_COMPLEX_REASON
			};
			const root = target.glob === void 0 ? rootOf(target.path, target.cwd, roots, real, readLink, check) : globRootOf(target.path, target.cwd, target.glob, roots, real, readLink, check);
			if (root !== void 0) return {
				decision: "deny",
				reason: denyReason(shownPath(target), root)
			};
		}
		return ALLOW;
	} catch (error) {
		if (error instanceof TooComplex) return {
			decision: "deny",
			reason: TOO_COMPLEX_REASON
		};
		deps.onError?.(error);
		return ALLOW;
	}
};
const readStdin = async () => {
	const chunks = [];
	for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
	return Buffer.concat(chunks).toString("utf8");
};
const run = async () => {
	let verdict = ALLOW;
	try {
		const input = JSON.parse(await readStdin());
		let cliFailed = false;
		const started = Date.now();
		const snapshot = (projectDir, timeoutMs, unseen) => loadSnapshot(projectDir, {
			...unseen === void 0 ? {} : { unseen },
			since: started,
			cacheDir: defaultCacheDir(),
			context: () => {
				const asked = Date.now();
				const answer = runContext(projectDir, process.env, timeoutMs);
				if (readEnvelope(answer) === void 0) {
					if (timeoutMs < 8e3 && Date.now() - asked >= timeoutMs) throw new DeadlineExceeded();
					cliFailed = true;
				}
				return answer;
			}
		});
		let threw = false;
		verdict = decide(input, {
			snapshot,
			real: nodeRealPath,
			startedAt: Date.now() - performance.now(),
			onError: () => {
				threw = true;
			}
		});
		if (threw) process.stderr.write(FAILED_UNEXPECTEDLY);
		else if (cliFailed) process.stderr.write(CLI_FAILED);
	} catch {
		verdict = ALLOW;
		process.stderr.write(FAILED_UNEXPECTEDLY);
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
		process.stderr.write(FAILED_UNEXPECTEDLY);
		stdout.write(`${JSON.stringify(ALLOW)}\n`);
		process.exit(0);
	});
	await run();
	process.exitCode = 0;
}
export { GUARD_BUDGET_MS, GUARD_TOTAL_MS, TOO_COMPLEX_REASON, WRITE_TOOLS, decide, denyReason };
