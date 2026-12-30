import { assert, describe, it } from "@effect/vitest";
import type { ConceptId } from "@okfit/core";
import { Effect, Schema } from "effect";
import type { ContextBundle } from "../../src/config/contextBundles.js";
import type { ConceptSignal } from "../../src/provenance/Trust.js";
import { ContextEnvelope, contextEnvelope } from "../../src/render/context.js";
import { GraphEnvelope, graphSetEnvelope } from "../../src/render/graph.js";
import type { JsonBundle } from "../../src/render/json.js";
import {
	QueryGetEnvelope,
	QueryListEnvelope,
	QueryNeighborsEnvelope,
	queryGetEnvelope,
	queryListEnvelope,
	queryNeighborsEnvelope,
	toConceptSummary,
} from "../../src/render/query.js";
import { SyncEnvelope, syncEnvelope } from "../../src/render/sync.js";
import type { SyncResult } from "../../src/sync/run.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";
import { concept, graphAt, own } from "../utils/setGraph.js";

const BUNDLES: ReadonlyArray<JsonBundle> = [
	{
		name: "aa",
		path: "aa",
		access: "read-write",
		state: "present",
		declared_in: "project",
		concepts: 2,
		okf_version: null,
		profile: null,
	},
	{
		name: "pv",
		path: "../private-okf/planning",
		access: "read",
		state: "not-mounted",
		declared_in: "local",
		concepts: 0,
		okf_version: null,
		profile: null,
	},
];
const SOURCES = [
	{ path: "/repo/okfit.toml", tier: "project" },
	{ path: "/repo/okfit.local.toml", tier: "local" },
] as const;

const FILES: Record<string, string> = {
	"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.pv]\npath = "pv"\n',
	"aa/okfit.toml": own("[types.Note]\n"),
	"aa/index.md": "# Index\n",
	"aa/idea.md": concept("See [own](decisions/x.md) and [theirs](../pv/decisions/x.md).\n"),
	"aa/decisions/x.md": concept(),
	"pv/okfit.toml": own(),
	"pv/index.md": "# Index\n",
	"pv/decisions/x.md": concept(),
};

describe("graph envelope over a set", () => {
	it.effect("stamps each node and edge with its bundle and lists the edges that cross", () =>
		withDir("okfit-envset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, FILES);
				const result = yield* graphAt(dir);
				const built = graphSetEnvelope({
					okfitVersion: "1.2.3",
					producer: "okfit",
					okfVersion: null,
					root: dir,
					profile: null,
					graph: result.graph,
					bundles: BUNDLES,
					configSources: SOURCES,
				});
				// the same id in two bundles is two nodes
				assert.deepStrictEqual(
					built.nodes.filter((n) => n.id === "decisions/x").map((n) => n.bundle),
					["aa", "pv"],
				);
				assert.isTrue(built.nodes.every((n) => n.bundle !== undefined));
				// in-bundle edges name the bundle they are in
				const own_ = built.edges.find((e) => e.from === "idea" && e.to === "decisions/x");
				assert.strictEqual(own_?.bundle, "aa");
				// the edge across is separate, with both ends as bundle plus id
				assert.deepStrictEqual(built.cross_edges, [
					{ from: { bundle: "aa", id: "idea" }, to: { bundle: "pv", id: "decisions/x" }, via: "sibling" },
				]);
				assert.strictEqual(built.summary.nodes, built.nodes.length);
				assert.strictEqual(built.summary.edges, built.edges.length);
				assert.deepStrictEqual(built.bundles, BUNDLES);
				assert.deepStrictEqual(built.config_sources, SOURCES);
				const wire = Schema.encodeSync(GraphEnvelope)(built);
				assert.deepStrictEqual(Schema.decodeUnknownSync(GraphEnvelope)(wire), built);
			}),
		),
	);
});

describe("context envelope", () => {
	const bundles: ReadonlyArray<ContextBundle> = [
		{
			name: "pv",
			path: "../private-okf/planning",
			access: "read",
			state: "present",
			declaredIn: "local",
			description: "Planning notes.",
			purpose: "Shared planning.",
		},
		{ name: "gone", path: "gone", access: "read-write", state: "not-mounted", declaredIn: "project" },
	];
	const base = {
		projectRoot: "/repo",
		bundleRoot: "/repo/okf",
		configPath: "/repo/okfit.toml",
		profile: null,
		profileRequested: null,
		indexPath: "/repo/okf/index.md",
		indexExists: true,
		config: { extensions: {} },
		checks: [],
		configStates: [],
	} as const;

	it("lists the bundles with description and purpose, null when absent", () => {
		const built = contextEnvelope({ ...base, bundles, configSources: SOURCES });
		assert.deepStrictEqual(built.bundles, [
			{
				name: "pv",
				path: "../private-okf/planning",
				access: "read",
				state: "present",
				declared_in: "local",
				description: "Planning notes.",
				purpose: "Shared planning.",
			},
			{
				name: "gone",
				path: "gone",
				access: "read-write",
				state: "not-mounted",
				declared_in: "project",
				description: null,
				purpose: null,
			},
		]);
		assert.deepStrictEqual(built.config_sources, SOURCES);
		const wire = Schema.encodeSync(ContextEnvelope)(built);
		assert.deepStrictEqual(Schema.decodeUnknownSync(ContextEnvelope)(wire), built);
	});

	it("has neither key when no bundles are given", () => {
		const built = contextEnvelope(base);
		assert.isFalse(Object.hasOwn(built, "bundles"));
		assert.isFalse(Object.hasOwn(built, "config_sources"));
	});
});

describe("query envelopes over a set", () => {
	const signal = { tier: "unverified", integrity: "current", stale: false, staleness: "fresh" } as ConceptSignal;
	/** The real concept `decisions/x` of bundle `pv`. */
	const conceptX = (dir: string) =>
		Effect.gen(function* () {
			yield* writeTree(dir, FILES);
			const result = yield* graphAt(dir);
			const found = result.present.get("pv")?.concepts.get("decisions/x" as ConceptId);
			if (found === undefined) return yield* Effect.die(new Error("fixture has no pv concept"));
			return found;
		});

	it.effect("a summary names its bundle only when given one, and keeps its other fields", () =>
		withDir("okfit-envset-", (dir) =>
			Effect.gen(function* () {
				const loaded = yield* conceptX(dir);
				const plain = toConceptSummary(loaded, signal, "none");
				const stamped = toConceptSummary(loaded, signal, "none", "pv");
				assert.isFalse(Object.hasOwn(plain, "bundle"));
				assert.strictEqual(stamped.bundle, "pv");
				const { bundle: _bundle, ...rest } = stamped;
				assert.deepStrictEqual(rest, plain);
				assert.strictEqual(plain.id, "decisions/x");
			}),
		),
	);

	it.effect("list carries the bundles and each item's bundle", () =>
		withDir("okfit-envset-", (dir) =>
			Effect.gen(function* () {
				const loaded = yield* conceptX(dir);
				const built = queryListEnvelope({
					okfitVersion: "1.2.3",
					total: 1,
					items: [toConceptSummary(loaded, signal, "none", "pv")],
					bundles: BUNDLES,
					configSources: SOURCES,
				});
				assert.strictEqual(built.items[0]?.bundle, "pv");
				assert.deepStrictEqual(built.bundles, BUNDLES);
				assert.deepStrictEqual(built.config_sources, SOURCES);
				const wire = Schema.encodeSync(QueryListEnvelope)(built);
				assert.deepStrictEqual(Schema.decodeUnknownSync(QueryListEnvelope)(wire), built);
				const without = queryListEnvelope({ okfitVersion: "1.2.3", total: 0, items: [] });
				assert.isFalse(Object.hasOwn(without, "bundles"));
				assert.isFalse(Object.hasOwn(without, "config_sources"));
			}),
		),
	);

	it.effect("get carries the concept's bundle through its summary, and the bundles", () =>
		withDir("okfit-envset-", (dir) =>
			Effect.gen(function* () {
				const loaded = yield* conceptX(dir);
				const built = queryGetEnvelope({
					okfitVersion: "1.2.3",
					concept: toConceptSummary(loaded, signal, "none", "pv"),
					drift: null,
					citedChanged: [],
					frontmatter: {},
					links: [],
					bundles: BUNDLES,
				});
				assert.strictEqual(built.concept.bundle, "pv");
				assert.deepStrictEqual(built.bundles, BUNDLES);
				const wire = Schema.encodeSync(QueryGetEnvelope)(built);
				assert.deepStrictEqual(Schema.decodeUnknownSync(QueryGetEnvelope)(wire), built);
			}),
		),
	);

	it.effect("neighbors name the bundle of the concept and of each neighbour, with its summary", () =>
		withDir("okfit-envset-", (dir) =>
			Effect.gen(function* () {
				const loaded = yield* conceptX(dir);
				const built = queryNeighborsEnvelope({
					okfitVersion: "1.2.3",
					id: "idea",
					bundle: "aa",
					outgoing: [
						{
							id: "decisions/x",
							bundle: "pv",
							kind: "concept",
							summary: toConceptSummary(loaded, signal, "none", "pv"),
						},
						{ id: "data.csv", bundle: "aa", kind: "file", summary: null },
					],
					incoming: [],
					bundles: BUNDLES,
				});
				assert.strictEqual(built.bundle, "aa");
				assert.deepStrictEqual(
					built.outgoing.map((n) => [n.bundle, n.summary?.id ?? null]),
					[
						["pv", "decisions/x"],
						["aa", null],
					],
				);
				const wire = Schema.encodeSync(QueryNeighborsEnvelope)(built);
				assert.deepStrictEqual(Schema.decodeUnknownSync(QueryNeighborsEnvelope)(wire), built);
				const plain = queryNeighborsEnvelope({ okfitVersion: "1.2.3", id: "idea", outgoing: [], incoming: [] });
				assert.isFalse(Object.hasOwn(plain, "bundle"));
				assert.isFalse(Object.hasOwn(plain, "bundles"));
			}),
		),
	);
});

describe("sync envelope over a set", () => {
	const mode = { selected: true, written: [], unchanged: [], migrated: [], skipped: [] } as const;
	const resultOf = (written: string): SyncResult => ({
		bundleRoot: "/repo/x",
		dryRun: false,
		generated: { ...mode, written: [written] },
		index: mode,
		log: mode,
	});

	it("lists each bundle's own modes under its name", () => {
		const built = syncEnvelope({
			okfitVersion: "1.2.3",
			root: "/repo",
			dryRun: false,
			result: resultOf("a"),
			bundles: BUNDLES,
			configSources: SOURCES,
			perBundle: [
				{ bundle: "aa", result: resultOf("a") },
				{ bundle: "bb", result: resultOf("b") },
			],
		});
		assert.deepStrictEqual(
			built.by_bundle?.map((b) => [b.bundle, b.generated.written]),
			[
				["aa", ["a"]],
				["bb", ["b"]],
			],
		);
		assert.deepStrictEqual(built.bundles, BUNDLES);
		const wire = Schema.encodeSync(SyncEnvelope)(built);
		assert.deepStrictEqual(Schema.decodeUnknownSync(SyncEnvelope)(wire), built);
		const plain = syncEnvelope({ okfitVersion: "1.2.3", root: "/repo", dryRun: false, result: resultOf("a") });
		for (const key of ["bundles", "config_sources", "by_bundle"]) assert.isFalse(Object.hasOwn(plain, key));
	});
});

describe("contextEnvelope checkouts", () => {
	const base = {
		projectRoot: "/repo",
		bundleRoot: "/repo/okf",
		configPath: "/repo/okfit.toml",
		profile: null,
		profileRequested: null,
		indexPath: "/repo/okf/index.md",
		indexExists: true,
		config: { extensions: {} },
		checks: [],
		configStates: [],
	};

	it("omits the key when none are declared, and for an empty list", () => {
		assert.notProperty(contextEnvelope(base), "checkouts");
		assert.notProperty(contextEnvelope({ ...base, checkouts: [] }), "checkouts");
	});

	it("emits snake_case entries, omitting absent optional fields", () => {
		const built = contextEnvelope({
			...base,
			checkouts: [
				{
					name: "pat",
					repo: "github.com/o/pat",
					path: "pat",
					kind: "submodule",
					managed: true,
					access: "read",
					state: "not-mounted",
					declaredIn: "local",
					startHere: "kit/index.md",
					bundles: ["kit"],
				},
			],
		});
		assert.deepStrictEqual(built.checkouts, [
			{
				name: "pat",
				repo: "github.com/o/pat",
				path: "pat",
				kind: "submodule",
				managed: true,
				access: "read",
				state: "not-mounted",
				declared_in: "local",
				start_here: "kit/index.md",
				bundles: ["kit"],
			},
		]);
		const wire = Schema.encodeSync(ContextEnvelope)(built);
		assert.notProperty(wire.checkouts?.[0] ?? {}, "purpose");
		assert.notProperty(wire.checkouts?.[0] ?? {}, "layout");
	});
});
