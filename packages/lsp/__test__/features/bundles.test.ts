import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { BundlesResult, DeclaredBundle } from "../../src/features/bundles.js";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import type { ConceptsResult } from "../../src/features/concepts.js";
import { makeServeHarness, notify, request } from "../utils/harness.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarness, makeSetHarnessWith } from "../utils/setHarness.js";

const bundlesOf = (h: Pick<SetHarness, "client">) =>
	Effect.map(request<BundlesResult>(h.client, BUNDLES_REQUEST, {}), (result) => result.bundles);

const named = (bundles: ReadonlyArray<DeclaredBundle>, name: string): DeclaredBundle => {
	const found = bundles.find((bundle) => bundle.name === name);
	if (found === undefined) throw new Error(`no row ${name}; have ${bundles.map((bundle) => bundle.name).join(", ")}`);
	return found;
};

/** Rewrites the fixture's project config: the own bundle, then `checkouts`. */
const configured =
	(...checkouts: ReadonlyArray<string>) =>
	(root: string) =>
		Effect.promise(() =>
			writeFile(
				join(root, ".config", "okfit.toml"),
				['[bundle]\npath = "okf"\nprofile = "none"', ...checkouts, ""].join("\n\n"),
			),
		);

const CLONE =
	'[checkouts.away]\nrepo = "acme/away"\npath = "mounts/away"\nkind = "clone"\naccess = "read"\nbundles = ["planning"]';

describe("okfit/bundles", () => {
	it.live(
		"answers a present and a not-mounted bundle as two rows",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({ prepare: configured(CLONE) });
				const bundles = yield* bundlesOf(h);
				assert.deepStrictEqual<unknown>(bundles, [
					{
						root: join(h.root, "okf"),
						rootUri: h.uriOf("okf"),
						name: "okf",
						path: "okf",
						own: true,
						access: "read-write",
						state: "present",
						purpose: null,
						description: null,
						concepts: 10,
					},
					{
						root: join(h.root, "mounts/away/planning"),
						rootUri: h.uriOf("mounts/away/planning"),
						name: "planning",
						path: "mounts/away/planning",
						own: false,
						access: "read",
						state: "not-mounted",
						purpose: null,
						description: null,
						concepts: null,
						readOnlyReason: named(bundles, "planning").readOnlyReason,
						mount: "away",
						reason: "nothing is at its path",
					},
				]);
				assert.include(named(bundles, "planning").readOnlyReason ?? "", 'checkout "away"');
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"says of a bundle it has checked that it was not checked for secrets, and why",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({ prepare: configured(CLONE) });
				yield* request<ConceptsResult>(h.client, "okfit/concepts", {});
				const bundles = yield* bundlesOf(h);
				assert.strictEqual(
					named(bundles, "okf").secrets,
					"Not checked for secrets (the Betterleaks SDK is not installed)",
				);
				assert.isUndefined(named(bundles, "planning").secrets);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"lists every declared bundle in declaration order, and okfit/concepts still answers the loaded ones only",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				const bundles = yield* bundlesOf(h);
				assert.deepStrictEqual(
					bundles.map(({ name, own, access, state, concepts }) => [name, own, access, state, concepts]),
					[
						["okf", true, "read-write", "present", 10],
						["infra", false, "read", "present", 2],
						["ghost", false, "read", "not-mounted", null],
						["api", false, "read-write", "present", 2],
						["broken", false, "read", "invalid", null],
					],
				);
				// The checkout is a `path` one okfit does not manage, so there is no mount to offer.
				assert.isUndefined(named(bundles, "ghost").mount);
				assert.isUndefined(named(bundles, "okf").readOnlyReason);
				assert.include(named(bundles, "broken").readOnlyReason, "Its own okfit.toml could not be read");
				const concepts = yield* request<ConceptsResult>(h.client, "okfit/concepts", {});
				assert.deepStrictEqual(
					concepts.bundles.map((bundle) => bundle.name),
					["infra", "api", "okf"],
				);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"offers no mount for a bundle missing from a checkout that is already there",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({
					prepare: (root) =>
						Effect.andThen(
							configured(CLONE)(root),
							Effect.promise(async () => {
								await mkdir(join(root, "mounts/away"), { recursive: true });
								await writeFile(join(root, "mounts/away/README.md"), "# Away\n");
							}),
						),
				});
				const row = named(yield* bundlesOf(h), "planning");
				assert.strictEqual(row.state, "not-mounted");
				assert.isUndefined(row.mount);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"answers a root two workspace folders share once, with the narrowest access either sees",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				const root = join(h.root, "mounts/knowledge/infra");
				// The checkout's own folder first: alone it would answer the bundle as writable.
				yield* h.removeFolder;
				yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
					event: {
						added: [root, h.root].map((path) => ({ uri: LspUri.fromPath(path, URI_OPTIONS), name: path })),
						removed: [],
					},
				});
				const bundles = yield* bundlesOf(h);
				assert.strictEqual(new Set(bundles.map((bundle) => bundle.root)).size, bundles.length);
				assert.deepStrictEqual(
					bundles.filter((bundle) => bundle.root === root).map((bundle) => bundle.access),
					["read"],
				);
				assert.isDefined(named(bundles, "infra").readOnlyReason);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"answers another repository's words as one plain line",
		() =>
			Effect.gen(function* () {
				const hostile = `a\nb${String.fromCodePoint(0x202e)}c![x](command:evil)`;
				const h = yield* makeSetHarnessWith({
					prepare: (root) =>
						Effect.andThen(
							configured(`${CLONE}\npurpose = ${JSON.stringify(hostile)}`)(root),
							Effect.promise(async () => {
								await mkdir(join(root, "mounts/away/planning"), { recursive: true });
								await writeFile(join(root, "mounts/away/planning/okfit.toml"), '[bundle]\nprofile = "none"\n');
								await writeFile(
									join(root, "mounts/away/planning/index.md"),
									`---\ndescription: ${JSON.stringify(hostile)}\n---\n\n# Index\n`,
								);
							}),
						),
				});
				const row = named(yield* bundlesOf(h), "planning");
				assert.strictEqual(row.state, "present");
				assert.strictEqual(row.purpose, "a bc![x](command:evil)");
				assert.strictEqual(row.description, "a bc![x](command:evil)");
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"answers no rows, not an error, for a folder whose set does not resolve",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({
					prepare: (root) => Effect.promise(() => writeFile(join(root, ".config", "okfit.toml"), "this is [not toml")),
				});
				assert.deepStrictEqual(yield* bundlesOf(h), []);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live("is advertised beside okfitConcepts", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			const result = yield* h.initialize;
			assert.deepStrictEqual(result.capabilities.experimental, { okfitConcepts: true, okfitBundles: true });
		}).pipe(Effect.scoped),
	);
});
