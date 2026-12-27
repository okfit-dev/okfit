import { describe, expect, it } from "vitest";
import { readEnvelope } from "../../src/guard/roots.js";

const source = (path: string, tier: string) => ({ path, tier });

const base = {
	project_root: "/p",
	cli_version: "1.2.3",
	config_sources: [source("/p/okfit.toml", "project")],
};

const checkout = (name: string, path: string, access: string, extra: Record<string, unknown> = {}) => ({
	name,
	path,
	access,
	state: "present",
	declared_in: "project",
	...extra,
});

const bundle = (name: string, path: string, access: string, extra: Record<string, unknown> = {}) => ({
	name,
	path,
	access,
	state: "present",
	declared_in: "project",
	...extra,
});

describe("readEnvelope", () => {
	it("keeps read checkouts as roots and drops read-write ones", () => {
		const env = readEnvelope({
			...base,
			checkouts: [checkout("shared", "bundles/shared", "read"), checkout("mine", "bundles/mine", "read-write")],
		});
		expect(env?.projectRoot).toBe("/p");
		expect(env?.cliVersion).toBe("1.2.3");
		expect(env?.roots).toEqual([
			{
				path: "/p/bundles/shared",
				kind: "checkout",
				name: "shared",
				where: "the project config (/p/okfit.toml)",
			},
		]);
	});

	it("holds a code repository's bundle, in a writable checkout or a read-only one", () => {
		for (const access of ["read", "read-write"]) {
			const by = access === "read" ? ["lib", "code repository"] : ["code repository"];
			const env = readEnvelope({
				...base,
				checkouts: [checkout("lib", "../lib", access)],
				bundles: [bundle("lib", "../lib/okf", "read", { read_only_by: by })],
			});
			expect(env?.roots[0]).toEqual({
				path: "/lib/okf",
				kind: "bundle",
				name: "lib",
				where: "the project config (/p/okfit.toml)",
				repository: true,
			});
			expect(env?.roots.length).toBe(access === "read" ? 2 : 1);
		}
	});

	const enclosing = {
		name: "shared",
		path: "/app/bundles/shared",
		access: "read",
		config: "/app/okfit.toml",
		read_only: [{ name: "shared", path: "/app/bundles/shared", config: "/app/okfit.toml" }],
		own_config: false,
		sources: ["/app/okfit.toml", "/app/okfit.local.toml"],
	};
	const inside = { project_root: "/app/bundles/shared", cli_version: "1", enclosing_checkout: enclosing };

	it("makes a read-only checkout around a project with no config of its own a root", () => {
		for (const config_sources of [[], [source("/home/me/.config/okfit/config.toml", "user")]]) {
			const env = readEnvelope({ ...inside, config_sources });
			expect(env?.roots).toEqual([
				{ path: enclosing.path, kind: "checkout", name: "shared", where: "/app/okfit.toml", enclosing: true },
			]);
			// A config that appears above is not stamped, so the snapshot expires with time too.
			expect(env?.expires).toBe(true);
			// Stamped by the cache, so a change of the declaring files is noticed.
			expect(env?.configFiles).toEqual([...config_sources.map((entry) => entry.path), ...enclosing.sources]);
		}
	});

	it("leaves a checkout with a config of its own, a writable one and a malformed entry alone", () => {
		for (const tier of ["project", "local"]) {
			const own = readEnvelope({ ...inside, config_sources: [source("/app/bundles/shared/okfit.toml", tier)] });
			expect(own?.roots).toEqual([]);
			expect(own?.expires).toBeUndefined();
		}
		expect(readEnvelope({ ...inside, enclosing_checkout: { ...enclosing, own_config: true } })?.roots).toEqual([]);
		expect(readEnvelope({ ...inside, enclosing_checkout: { ...enclosing, read_only: [] } })?.roots).toEqual([]);
		const [entry] = enclosing.read_only;
		for (const bad of [null, "x", [], { read_only: "x" }, { read_only: [null, { ...entry, path: 1 }] }]) {
			expect(readEnvelope({ ...inside, enclosing_checkout: bad })?.roots).toEqual([]);
		}
	});

	it("takes every read-only checkout of the project around it, not only the one the session is in", () => {
		const closed = { name: "closed", path: "/app/closed", config: "/app/okfit.local.toml" };
		const env = readEnvelope({
			...inside,
			enclosing_checkout: { ...enclosing, access: "read-write", read_only: [closed] },
		});
		expect(env?.roots).toEqual([
			{ path: closed.path, kind: "checkout", name: "closed", where: closed.config, enclosing: true },
		]);
	});

	it("keeps an absolute checkout path as is", () => {
		const env = readEnvelope({ ...base, checkouts: [checkout("kb", "/elsewhere/kb", "read")] });
		expect(env?.roots.map((r) => r.path)).toEqual(["/elsewhere/kb"]);
	});

	it("adds a read bundle outside any read checkout, not one inside", () => {
		const env = readEnvelope({
			...base,
			checkouts: [checkout("shared", "bundles/shared", "read")],
			bundles: [bundle("docs", "docs/kb", "read"), bundle("alpha", "bundles/shared/alpha", "read")],
		});
		expect(env?.roots.map((r) => [r.kind, r.name, r.path])).toEqual([
			["checkout", "shared", "/p/bundles/shared"],
			["bundle", "docs", "/p/docs/kb"],
		]);
	});

	it("puts a bundle its own config makes read-only first, with what else does, inside a read checkout too", () => {
		const env = readEnvelope({
			...base,
			checkouts: [checkout("shared", "bundles/shared", "read"), checkout("mine", "bundles/mine", "read-write")],
			bundles: [
				bundle("docs", "docs/kb", "read", { read_only_by: ["[bundles.docs]"] }),
				bundle("alpha", "bundles/shared/alpha", "read", { read_only_by: ["shared", "okfit.toml"] }),
				bundle("beta", "bundles/mine/beta", "read", { read_only_by: ["okfit.toml"], state: "invalid" }),
				bundle("open", "bundles/mine/open", "read-write"),
			],
		});
		expect(env?.roots.map((root) => [root.name, root.ceiling])).toEqual([
			["alpha", { state: "read", also: ['checkout "shared"'] }],
			["beta", { state: "unread", also: [] }],
			["shared", undefined],
			["docs", undefined],
		]);
		expect(env?.bundleConfigs).toEqual([
			"/p/docs/kb/okfit.toml",
			"/p/bundles/shared/alpha/okfit.toml",
			"/p/bundles/mine/beta/okfit.toml",
			"/p/bundles/mine/open/okfit.toml",
		]);
	});

	it("treats a read bundle inside a read-write checkout as its own root", () => {
		const env = readEnvelope({
			...base,
			checkouts: [checkout("mine", "bundles/mine", "read-write")],
			bundles: [bundle("alpha", "bundles/mine/alpha", "read")],
		});
		expect(env?.roots.map((r) => [r.kind, r.name, r.path])).toEqual([["bundle", "alpha", "/p/bundles/mine/alpha"]]);
	});

	it("keeps not-mounted and invalid read checkouts", () => {
		const env = readEnvelope({
			...base,
			checkouts: [
				checkout("a", "a", "read", { state: "not-mounted" }),
				checkout("b", "b", "read", { state: "invalid" }),
			],
		});
		expect(env?.roots.map((r) => r.name)).toEqual(["a", "b"]);
	});

	it("words where by tier and source count", () => {
		const one = readEnvelope({ ...base, checkouts: [checkout("a", "a", "read")] });
		expect(one?.roots[0]?.where).toBe("the project config (/p/okfit.toml)");

		const two = readEnvelope({
			...base,
			config_sources: [source("/p/okfit.toml", "project"), source("/p/sub/okfit.toml", "project")],
			checkouts: [checkout("a", "a", "read")],
		});
		expect(two?.roots[0]?.where).toBe("the project config");

		const local = readEnvelope({
			...base,
			config_sources: [source("/p/okfit.toml", "project"), source("/p/okfit.local.toml", "local")],
			checkouts: [checkout("a", "a", "read", { declared_in: "local" })],
		});
		expect(local?.roots[0]?.where).toBe("the local config file (/p/okfit.local.toml)");
		expect(local?.configFiles).toEqual(["/p/okfit.toml", "/p/okfit.local.toml"]);
	});

	it("names the user or system tier, with its path, when the entry came from there", () => {
		const user = readEnvelope({
			...base,
			config_sources: [source("/home/u/.config/okfit/okfit.toml", "user")],
			checkouts: [checkout("a", "a", "read")],
		});
		expect(user?.roots[0]?.where).toBe("the user config (/home/u/.config/okfit/okfit.toml)");

		const system = readEnvelope({
			...base,
			config_sources: [source("/etc/okfit/okfit.toml", "system")],
			checkouts: [checkout("a", "a", "read")],
		});
		expect(system?.roots[0]?.where).toBe("the system config (/etc/okfit/okfit.toml)");

		// declared_in cannot tell the merged tiers apart: name every candidate file
		const mixed = readEnvelope({
			...base,
			config_sources: [
				source("/etc/okfit/okfit.toml", "system"),
				source("/home/u/.config/okfit/okfit.toml", "user"),
				source("/p/okfit.toml", "project"),
				source("/p/okfit.local.toml", "local"),
			],
			checkouts: [checkout("a", "a", "read")],
		});
		expect(mixed?.roots[0]?.where).toBe(
			"the system, user or project config (/etc/okfit/okfit.toml, /home/u/.config/okfit/okfit.toml, /p/okfit.toml)",
		);
	});

	it("returns no roots without checkouts or bundles, still listing config files", () => {
		const env = readEnvelope(base);
		expect(env?.roots).toEqual([]);
		expect(env?.configFiles).toEqual(["/p/okfit.toml"]);
	});

	it("returns undefined for values that are not an envelope", () => {
		expect(readEnvelope(null)).toBeUndefined();
		expect(readEnvelope("x")).toBeUndefined();
		expect(readEnvelope({})).toBeUndefined();
		expect(readEnvelope({ project_root: 1 })).toBeUndefined();
	});

	it("skips malformed entries instead of throwing", () => {
		const env = readEnvelope({
			...base,
			checkouts: [null, "x", { name: "n" }, { name: 1, path: "a", access: "read" }, checkout("ok", "ok", "read")],
			bundles: [42, { name: "b" }],
			config_sources: [null, { path: 1 }, source("/p/okfit.toml", "project")],
		});
		expect(env?.roots.map((r) => r.name)).toEqual(["ok"]);
		expect(env?.configFiles).toEqual(["/p/okfit.toml"]);
	});

	it("uses an empty cliVersion when the envelope has none", () => {
		expect(readEnvelope({ project_root: "/p", cli_version: null })?.cliVersion).toBe("");
	});
});
