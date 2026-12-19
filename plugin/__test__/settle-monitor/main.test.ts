import { describe, expect, it } from "vitest";
import { checkoutsOf, childEnv, millis, settleReports, waitAfter } from "../../src/settle-monitor/main.js";

describe("waitAfter", () => {
	it("is the poll interval after a good call, doubles for each failure in a row, and stops at five minutes", () => {
		expect(waitAfter(60_000, 0)).toBe(60_000);
		expect(waitAfter(60_000, 1)).toBe(120_000);
		expect(waitAfter(60_000, 2)).toBe(240_000);
		expect(waitAfter(60_000, 3)).toBe(300_000);
		expect(waitAfter(60_000, 500)).toBe(300_000);
		expect(waitAfter(10, 2)).toBe(40);
	});
	it("never waits less than a poll interval longer than the cap", () => {
		expect(waitAfter(400_000, 3)).toBe(400_000);
	});
});

describe("millis", () => {
	it("reads a positive whole number and falls back for anything else", () => {
		expect(millis("250", 9)).toBe(250);
		for (const bad of [undefined, "", "0", "-5", "1.5", "1e3", "abc", " 5", "5\n", "1234567890"]) {
			expect(millis(bad, 9), String(bad)).toBe(9);
		}
	});
});

describe("checkoutsOf", () => {
	const entry = (over: Record<string, unknown> = {}) => ({
		name: "kb",
		path: "kb",
		managed: true,
		access: "read-write",
		state: "present",
		...over,
	});
	it("keeps only managed, present, read-write checkouts with a name okfit accepts, placed under the project root", () => {
		const found = checkoutsOf(
			{
				project_root: "/p",
				checkouts: [
					entry(),
					entry({ name: "ro", access: "read" }),
					entry({ name: "un", managed: false }),
					entry({ name: "gone", state: "not-mounted" }),
					entry({ name: "Bad\n" }),
					entry({ name: "nopath", path: "" }),
					entry({ name: "pathless", path: undefined }),
					"x",
					null,
				],
			},
			"/fallback",
		);
		expect(found).toEqual([{ name: "kb", dir: "/p/kb" }]);
	});
	it("falls back to the working directory for a root that is missing or not absolute, and is empty for a non-document", () => {
		expect(checkoutsOf({ project_root: "rel", checkouts: [entry()] }, "/w")).toEqual([{ name: "kb", dir: "/w/kb" }]);
		expect(checkoutsOf(null, "/w")).toEqual([]);
		expect(checkoutsOf({ checkouts: "no" }, "/w")).toEqual([]);
	});
});

describe("settleReports", () => {
	const doc = JSON.stringify({ schema: "okfit.bundles.settle/1", checkouts: [{ checkout: "kb" }] });
	it("reads the document of an exit 0, 1 or 64 (a refusal of one checkout keeps the others' rows)", () => {
		expect(settleReports({ status: 0, stdout: doc })).toHaveLength(1);
		expect(settleReports({ status: 1, stdout: doc })).toHaveLength(1);
		expect(settleReports({ status: 64, stdout: doc })).toHaveLength(1);
	});
	it("is undefined for another exit, another schema, bad JSON, or no run", () => {
		expect(settleReports({ status: 3, stdout: doc })).toBeUndefined();
		expect(settleReports({ status: 2, stdout: doc })).toBeUndefined();
		expect(settleReports({ status: 64, stdout: '{"schema":"x/1","checkouts":[]}' })).toBeUndefined();
		expect(settleReports({ status: 0, stdout: "{" })).toBeUndefined();
		expect(settleReports({ status: 0, stdout: '{"schema":"x/1","checkouts":[]}' })).toBeUndefined();
		expect(settleReports({ status: 0, stdout: '{"schema":"okfit.bundles.settle/1"}' })).toBeUndefined();
		expect(settleReports(undefined)).toBeUndefined();
	});
});

describe("childEnv", () => {
	it("hands the CLI the NODE_OPTIONS the launcher took away from node, and never the carrier variable", () => {
		expect(childEnv({ PATH: "/bin", OKFIT_HOST_NODE_OPTIONS: "--use-system-ca" })).toEqual({
			PATH: "/bin",
			NODE_OPTIONS: "--use-system-ca",
		});
	});
	it("leaves an environment the launcher did not touch as it is", () => {
		expect(childEnv({ PATH: "/bin" })).toEqual({ PATH: "/bin" });
		expect(childEnv({ PATH: "/bin", NODE_OPTIONS: "--max-old-space-size=300" })).toEqual({
			PATH: "/bin",
			NODE_OPTIONS: "--max-old-space-size=300",
		});
	});
});
