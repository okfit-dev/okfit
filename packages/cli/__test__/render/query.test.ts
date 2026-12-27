import { assert, describe, it } from "@effect/vitest";
import { Timestamp } from "@okfit/core";
import type { ConceptSummary, QueryLink, QueryNeighbor, TrustDrift } from "@okfit/engine";
import { Schema } from "effect";
import { humanQueryGet, humanQueryList, humanQueryNeighbors, queryListSummary } from "../../src/render/query.js";

const summary = (id: string, over: Partial<ConceptSummary> = {}): ConceptSummary => ({
	id,
	type: "Decision",
	title: `Title of ${id}`,
	description: null,
	status: "draft",
	raw_status: null,
	tags: [],
	path: `${id}.md`,
	tier: "unverified",
	integrity: "none",
	cited: "none",
	stale: false,
	staleness: "fresh",
	...over,
});

describe("humanQueryList", () => {
	it("prints one `<id>  <status>  <type>  <title>` line per concept, in input order", () => {
		assert.deepStrictEqual(humanQueryList([summary("a/x"), summary("b", { status: "stable", type: "Module" })]), [
			"a/x  draft  unverified  Decision  Title of a/x",
			"b  stable  unverified  Module  Title of b",
		]);
	});
	it("prints unknown(<raw>) for a status outside the vocabulary and the plain status otherwise", () => {
		assert.deepStrictEqual(
			humanQueryList([
				summary("a", { status: "unknown", raw_status: "archived" }),
				summary("b", { status: "unknown", raw_status: "5" }),
				summary("c", { status: "stable" }),
			]),
			[
				"a  unknown(archived)  unverified  Decision  Title of a",
				"b  unknown(5)  unverified  Decision  Title of b",
				"c  stable  unverified  Decision  Title of c",
			],
		);
	});
	it("prints nothing for no concepts", () => {
		assert.deepStrictEqual(humanQueryList([]), []);
	});
	it("shows the tier in the trust column", () => {
		const cells = (["unverified", "machine-confirmed", "human-reviewed"] as const).map(
			(tier) => humanQueryList([summary("a", { tier })])[0],
		);
		assert.deepStrictEqual(cells, [
			"a  draft  unverified  Decision  Title of a",
			"a  draft  machine-confirmed  Decision  Title of a",
			"a  draft  human-reviewed  Decision  Title of a",
		]);
	});
	it("shows drifted in place of the tier when integrity is drifted", () => {
		assert.deepStrictEqual(humanQueryList([summary("a", { tier: "human-reviewed", integrity: "drifted" })]), [
			"a  draft  drifted  Decision  Title of a",
		]);
	});
	it("list marks a malformed stale_after in the trust cell (#464)", () => {
		assert.deepStrictEqual(humanQueryList([summary("a", { staleness: "malformed", stale: false })]), [
			"a  draft  unverified,malformed-stale_after  Decision  Title of a",
		]);
		for (const staleness of ["fresh", "unknown"] as const) {
			assert.deepStrictEqual(humanQueryList([summary("a", { staleness, stale: false })]), [
				"a  draft  unverified  Decision  Title of a",
			]);
		}
	});
	it("appends ,stale to the cell when stale", () => {
		assert.deepStrictEqual(
			humanQueryList([
				summary("a", { tier: "human-reviewed", stale: true, staleness: "stale" }),
				summary("b", { tier: "human-reviewed", integrity: "drifted", stale: true, staleness: "stale" }),
			]),
			["a  draft  human-reviewed,stale  Decision  Title of a", "b  draft  drifted,stale  Decision  Title of b"],
		);
	});
});

describe("queryListSummary", () => {
	it("reads `<N> concepts in <root>`", () => {
		assert.strictEqual(queryListSummary(3, "okf"), "3 concepts in okf");
		assert.strictEqual(queryListSummary(1, "okf"), "1 concept in okf");
	});
});

describe("humanQueryGet", () => {
	it("prints the bare id, labelled fields, verified entries and links", () => {
		const at = Schema.decodeUnknownSync(Timestamp)("2026-09-07T00:00:00Z");
		const links: ReadonlyArray<QueryLink> = [
			{ to: "modules/core", kind: "concept", source: "body" },
			{ to: "gone", kind: "missing", source: "frontmatter", field: "supersedes" },
		];
		assert.deepStrictEqual(
			humanQueryGet({
				summary: summary("decisions/x", { tags: ["a", "b"] }),
				drift: null,
				verified: [{ by: "human:ada", at }],
				links,
			}),
			[
				"decisions/x",
				"type: Decision",
				"title: Title of decisions/x",
				"status: draft",
				"tier: unverified",
				"integrity: none",
				"staleness: fresh",
				"tags: a, b",
				"path: decisions/x.md",
				"verified: human:ada at 2026-09-07T00:00:00Z",
				"links:",
				"  -> modules/core (concept, body)",
				"  -> gone (missing, frontmatter, supersedes)",
			],
		);
	});
	it("marks a concept whose cited code changed, and get names the values", () => {
		const changed = summary("a", { tier: "human-reviewed", integrity: "current", cited: "changed", stale: true });
		assert.deepStrictEqual(humanQueryList([changed]), [
			"a  draft  human-reviewed,code-changed,stale  Decision  Title of a",
		]);
		const get = (cited: ConceptSummary["cited"], values: ReadonlyArray<string>) =>
			humanQueryGet({ summary: { ...changed, cited }, drift: null, changed: values, verified: [], links: [] }).filter(
				(line) => line.startsWith("cited code"),
			);
		assert.deepStrictEqual(get("changed", ["api:a.ts", "../b.ts"]), ["cited code: changed (api:a.ts, ../b.ts)"]);
		assert.deepStrictEqual(get("not-checked", []), ["cited code: not-checked"]);
		assert.deepStrictEqual(get("none", []), []);
	});
	it("get names the staleness, telling a malformed stale_after from a fresh one (#464)", () => {
		for (const staleness of ["fresh", "stale", "unknown", "malformed"] as const) {
			const lines = humanQueryGet({
				summary: summary("a", { staleness, stale: staleness === "stale" }),
				drift: null,
				verified: [],
				links: [],
			});
			assert.include(lines, `staleness: ${staleness}`);
			assert.isFalse(lines.some((l) => l.startsWith("stale:")));
		}
	});
	it("prints status: unknown(<raw>) for a status outside the vocabulary", () => {
		const lines = humanQueryGet({
			summary: summary("a", { status: "unknown", raw_status: "archived" }),
			drift: null,
			verified: [],
			links: [],
		});
		assert.include(lines, "status: unknown(archived)");
		const control = humanQueryGet({
			summary: summary("a", { status: "stable" }),
			drift: null,
			verified: [],
			links: [],
		});
		assert.include(control, "status: stable");
	});
	it("prints (none) for no tags and no links", () => {
		const lines = humanQueryGet({ summary: summary("p"), drift: null, verified: [], links: [] });
		assert.include(lines, "tags: (none)");
		assert.deepStrictEqual(lines.slice(-2), ["links:", "  (none)"]);
		assert.isFalse(lines.some((l) => l.startsWith("verified:")));
	});
});

describe("humanQueryGet replacement", () => {
	it("adds a replacement line only when non-null", () => {
		const input = { summary: summary("p"), drift: null, verified: [], links: [] };
		const withIt = humanQueryGet({ ...input, replacement: "metrics/margin" });
		assert.include(withIt, "replacement: metrics/margin");
		assert.isFalse(humanQueryGet(input).some((l) => l.startsWith("replacement:")));
		assert.isFalse(humanQueryGet({ ...input, replacement: null }).some((l) => l.startsWith("replacement:")));
	});
});

describe("humanQueryGet trust lines", () => {
	const lines = (over: Partial<ConceptSummary>, drift: TrustDrift | null = null) =>
		humanQueryGet({ summary: summary("p", over), drift, verified: [], links: [] }).filter((l) =>
			/^(tier|integrity|staleness):/.test(l),
		);
	it("reports a current binding", () => {
		assert.deepStrictEqual(lines({ tier: "human-reviewed", integrity: "current" }), [
			"tier: human-reviewed",
			"integrity: current",
			"staleness: fresh",
		]);
	});
	it("reports drift with its reason", () => {
		assert.deepStrictEqual(
			lines(
				{ tier: "human-reviewed", integrity: "drifted", stale: true, staleness: "stale" },
				{ reason: "unbound", edited_by: null, edited_at: null },
			),
			["tier: human-reviewed", "integrity: drifted (unbound)", "staleness: stale"],
		);
	});
	it("names who edited and when for content-changed", () => {
		assert.deepStrictEqual(
			lines(
				{ integrity: "drifted" },
				{ reason: "content-changed", edited_by: "agent:claude", edited_at: "2026-09-08T00:00:00Z" },
			)[1],
			"integrity: drifted (content-changed; edited by agent:claude at 2026-09-08T00:00:00Z)",
		);
	});
});

describe("humanQueryNeighbors", () => {
	const n = (id: string): QueryNeighbor => ({ id, kind: "concept", summary: null });
	it("lists outgoing and incoming", () => {
		assert.deepStrictEqual(humanQueryNeighbors({ outgoing: [n("a")], incoming: [n("b")] }), [
			"outgoing:",
			"  -> a (concept)",
			"incoming:",
			"  <- b (concept)",
		]);
	});
	it("prints (none) for empty sides", () => {
		assert.deepStrictEqual(humanQueryNeighbors({ outgoing: [], incoming: [] }), [
			"outgoing:",
			"  (none)",
			"incoming:",
			"  (none)",
		]);
	});
});
