import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import type { Diagnostic, ReferencedConcepts } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Derivation } from "@okfit/profiles";
import { Effect, Layer, PlatformError } from "effect";
import { Digest } from "effect/crypto";
import { sameReferencedConcepts } from "../../src/checks/referencedConcepts.js";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeEngineWith } from "../../src/engine/Engine.js";
import type { EngineChange, EventOutcome } from "../../src/engine/events.js";
import { stampPublication } from "../../src/sync/publication.js";
import { run } from "../../src/validate/run.js";
import { runSet } from "../../src/validate/runSet.js";
import { OWN, note } from "../fixtures/folderValidate.js";
import { probe } from "../utils/checks.js";
import { NOW, NO_GIT_CHECKS, edited, opened } from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import type { foldersPlatform } from "../utils/folders.js";
import { addAndValidateAll, heldNodes, platformOver, setOf, unopenable, validating } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { contextOf, rootOf } from "../utils/references.js";
import { entryNamed, gitAnswering, resolvedAt, resultOf, setAt, writeTree } from "../utils/set.js";

// A page rendered from a concept of another bundle: the engine publishes what the bundle's named references resolve to as
// `Facts.ReferencedConcepts`, and the profile's `publications` check compares its digests with the page's stamps.

const DRIFT = "software-project/publication-drift";
const PUBLICATIONS = "software-project/publications";
const PAGE = "publications/p.md";
const X = note("", "The X text.");
const Y = note("", "The Y text.");
const A = "---\ntype: Module\ntitle: A\n---\n\n# A\n";

/** A Publication whose `x-okfit-renders` lines are `renders`. */
const page = (...renders: ReadonlyArray<string>): string =>
	`---\ntype: Publication\ntitle: P\nresource: ../../page.md\nx-okfit-surface: ../surfaces/s.md\nx-okfit-renders:\n${renders.join("\n")}\n---\n\nNotes.\n`;
const from = (path: string, stamp?: string, key = "body"): string =>
	`  - path: ${path}${stamp === undefined ? "" : `\n    ${key}: "${stamp}"`}`;

const reference = (name: string, repo = "o/n", path = name): string =>
	`\n[references.${name}]\nrepo = "${repo}"\npath = "${path}"\n`;

/** An own bundle `okf` that publishes `text` and declares `kit` (present beside it) and `gone` (not mounted). */
const treeOf = (text: string, extra: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> => ({
	"okfit.toml": `[bundle]\npath = "okf"\nprofile = "software-project"\n\n[bundles.kit]\npath = "kit"\n${reference("kit")}${reference("gone", "o/elsewhere")}`,
	"page.md": "# Page\n",
	"okf/index.md": "# Index\n",
	"okf/surfaces/s.md": "---\ntype: Surface\ntitle: S\n---\n\n# S\n",
	"okf/modules/a.md": A,
	[`okf/${PAGE}`]: text,
	"kit/okfit.toml": OWN(),
	"kit/index.md": "# Index\n",
	"kit/notes.txt": "plain\n",
	"kit/x.md": X,
	"kit/y.md": Y,
	...extra,
});

/** Every text a digest was made of, in order, over the real digest. */
const recordingDigest = (hashed: Array<string>): Layer.Layer<Digest.Digest> =>
	Layer.effect(
		Digest.Digest,
		Effect.map(Digest.Digest, (real) =>
			Digest.Digest.of({
				digest: (algorithm, data) => real.digest(algorithm, data),
				digestHex: (algorithm, data) =>
					Effect.suspend(() => {
						hashed.push(new TextDecoder().decode(data as Uint8Array));
						return real.digestHex(algorithm, data);
					}),
			}),
		),
	).pipe(Layer.provide(NodeCrypto.layerDigest));

interface World {
	readonly dir: string;
	readonly engine: EngineShape;
	readonly okf: string;
	readonly kit: string;
	readonly first: EventOutcome;
	/** Every value the probe read, newest last. */
	readonly values: ReadonlyArray<ReferencedConcepts>;
}

/** The engine over `tree`, every bundle validated once on the full tier, with a probe that reads the fact. */
const inWorld = <A, E>(
	tree: Readonly<Record<string, string>>,
	body: (world: World) => Effect.Effect<A, E, Layer.Success<typeof foldersPlatform>>,
	options: {
		readonly platform?: typeof foldersPlatform;
		readonly disabled?: ReadonlyArray<string>;
		readonly probed?: boolean;
	} = {},
) =>
	withDir("okfit-referenced-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, tree);
			const values: Array<ReferencedConcepts> = [];
			const reader = probe({
				id: "reader",
				code: "footnote-undefined",
				scope: "bundle",
				reads: { referenced: Facts.ReferencedConcepts },
				give: ({ values: read }) => {
					values.push(read.referenced as ReferencedConcepts);
					return [];
				},
			});
			const engine = yield* makeEngineWith(
				{ disabledChecks: new Set([...NO_GIT_CHECKS, ...(options.disabled ?? [])]) },
				options.probed === false ? {} : { checks: [...BUILTIN_CHECKS, reader.check] },
			);
			const { outcome } = yield* addAndValidateAll(engine, dir);
			const set = yield* setOf(engine, dir);
			return yield* body({
				dir,
				engine,
				okf: entryNamed(set, "okf").root,
				kit: entryNamed(set, "kit").root,
				first: outcome,
				values,
			});
		}),
	).pipe(Effect.scoped, Effect.provide(options.platform ?? platformOver()));

const driftOf = (engine: EngineShape, root: string) =>
	Effect.map(engine.bundleDiagnostics(root), (byFile) =>
		(byFile.get(PAGE) ?? []).filter(({ code }) => code === DRIFT).map(({ message }) => message),
	);
const ranPublications = (outcome: EventOutcome): boolean => outcome.checkRuns.some(({ id }) => id === PUBLICATIONS);
const write = (file: string, text: string) => Effect.promise(() => writeFile(file, text));
const full = (world: World, changes: ReadonlyArray<EngineChange> = []) =>
	validating(world.engine, [world.okf], "full", { changes });

describe("Facts.ReferencedConcepts", () => {
	it.effect("holds the values that are a concept of a loaded bundle, by what was written, and no other", () =>
		inWorld(
			treeOf(
				page(
					from("kit:x.md"),
					from("kit:/y.md#why"),
					from("kit:none.md"),
					from("kit:notes.txt"),
					from("gone:x.md"),
					from("other:x.md"),
					from("../modules/a.md"),
				),
				{ "okf/modules/b.md": "---\ntype: Module\ntitle: B\nresource: ' kit:y.md '\n---\n\n# B\n\n[x](kit:x.md)\n" },
			),
			({ values }) =>
				Effect.gen(function* () {
					const x = { bundle: "kit", id: "x", body: yield* Derivation.bodyDigest(X) };
					const y = { bundle: "kit", id: "y", body: yield* Derivation.bodyDigest(Y) };
					// The bundle that declares references reads its map, the one that declares none an empty one.
					assert.lengthOf(values, 2);
					assert.deepStrictEqual(
						new Map(values.find((value) => value.size > 0)),
						new Map([
							["kit:x.md", x],
							["kit:/y.md#why", y],
							["kit:y.md", y],
						]),
					);
					assert.isTrue(values.some((value) => value.size === 0));
				}),
		),
	);

	it("is equal by content: the same keys with the same three strings", () => {
		const one = { bundle: "kit", id: "x", body: "0" };
		const base = new Map([["kit:x.md", one]]);
		assert.isTrue(sameReferencedConcepts(base, new Map([["kit:x.md", { ...one }]])));
		for (const other of [
			new Map(),
			new Map([["kit:y.md", one]]),
			new Map([["kit:x.md", { ...one, bundle: "b" }]]),
			new Map([["kit:x.md", { ...one, id: "y" }]]),
			new Map([["kit:x.md", { ...one, body: "1" }]]),
		])
			assert.isFalse(sameReferencedConcepts(base, other));
	});

	it.effect("hashes a concept once for every way it is written, and not again while it is the same", () => {
		const hashed: Array<string> = [];
		return inWorld(
			treeOf(page(from("kit:x.md"), from("kit:/x.md"))),
			(world) =>
				Effect.gen(function* () {
					const ofX = () => hashed.filter((text) => text.includes("The X text."));
					assert.lengthOf(ofX(), 1);
					yield* full(world);
					assert.lengthOf(ofX(), 1);
					yield* write(join(world.kit, "x.md"), X.replace("The X text.", "The X text. More."));
					yield* full(world);
					assert.lengthOf(ofX(), 2);
				}),
			{ platform: Layer.merge(platformOver(), recordingDigest(hashed)) },
		);
	});

	it.effect("is not worked out when no check that runs reads it", () => {
		const tree = treeOf(page(from("kit:x.md")));
		const off = tree["okfit.toml"] ?? "";
		const cases = [
			{ name: "control", tree, disabled: [], hashes: 1 },
			{ name: "disabled by the front end", tree, disabled: [PUBLICATIONS], hashes: 0 },
			{
				name: "every code off",
				tree: {
					...tree,
					"okfit.toml": `${off}\n[lint.software-project]\npublication_drift = "off"\npublication_orphan = "off"\n`,
				},
				disabled: [],
				hashes: 0,
			},
			{
				name: "no profile has the check",
				tree: { ...tree, "okfit.toml": off.replace('"software-project"', '"none"') },
				disabled: [],
				hashes: 0,
			},
		];
		return Effect.forEach(
			cases,
			({ name, tree: files, disabled, hashes }) => {
				const hashed: Array<string> = [];
				return inWorld(
					files,
					() =>
						Effect.sync(() =>
							assert.lengthOf(
								hashed.filter((text) => text.includes("The X text.")),
								hashes,
								name,
							),
						),
					{ probed: false, disabled, platform: Layer.merge(platformOver(), recordingDigest(hashed)) },
				);
			},
			{ discard: true },
		);
	});

	it.effect("leaves out a value whose read fails, and the event goes on", () =>
		inWorld(
			treeOf(page(from("kit:x.md"), from("kit:y.md"))),
			({ values, first, okf, engine }) =>
				Effect.gen(function* () {
					assert.strictEqual(first.bundles.get(okf)?._tag, "Validated");
					assert.deepStrictEqual([...(values.find((value) => value.size > 0)?.keys() ?? [])], ["kit:x.md"]);
					const [message] = yield* driftOf(engine, okf);
					assert.include(message, "kit:x.md (never stamped)");
					assert.notInclude(message, "kit:y.md");
				}),
			{
				platform: Layer.provideMerge(
					MemoryFileSystem.layerFaulty({
						exists: (path) =>
							path.endsWith("kit/y.md")
								? Effect.fail(
										PlatformError.systemError({
											_tag: "PermissionDenied",
											module: "FileSystem",
											method: "exists",
											pathOrDescriptor: path,
										}),
									)
								: undefined,
					}),
					platformOver(),
				),
			},
		),
	);

	it.effect("goes with the root", () =>
		inWorld(treeOf(page(from("kit:x.md"))), (world) =>
			Effect.gen(function* () {
				const held = Effect.map(heldNodes(world.engine), (nodes) =>
					nodes.filter((node) => node.startsWith("referencedConcepts[")),
				);
				assert.isNotEmpty(yield* held);
				yield* validating(world.engine, [], "edit", { changes: [{ _tag: "FolderRemoved", folder: world.dir }] });
				yield* Effect.promise(macrotask);
				assert.deepStrictEqual(yield* held, []);
			}),
		),
	);
});

describe("publication-drift for a source in another bundle", () => {
	/** Restamps the page as `okfit sync --publication` does. */
	const restamp = (world: World) =>
		Effect.gen(function* () {
			const set = yield* setOf(world.engine, world.dir);
			return yield* stampPublication({
				bundleRoot: world.okf,
				entry: entryNamed(set, "okf"),
				set,
				id: "publications/p",
				dryRun: false,
			});
		});

	it.effect("is clean when stamped, stale when the source's body changes, and clean again once restamped", () =>
		inWorld(treeOf(page(from("kit:x.md"))), (world) =>
			Effect.gen(function* () {
				assert.include((yield* driftOf(world.engine, world.okf))[0], "kit:x.md (never stamped)");
				assert.isTrue((yield* restamp(world)).written);
				yield* full(world);
				assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), []);

				yield* write(join(world.kit, "x.md"), `${X}\nMore.\n`);
				yield* full(world);
				assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), [
					"Rendered page ../../page.md is stale against: kit:x.md (changed); re-render it, then run okfit sync --publication publications/p",
				]);

				assert.isTrue((yield* restamp(world)).written);
				yield* full(world);
				assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), []);
			}),
		),
	);

	it.effect("a change of the source's frontmatter, or of another concept there, reruns nothing", () =>
		inWorld(treeOf(page(from("kit:x.md", "0000000000000000"))), (world) =>
			Effect.gen(function* () {
				const before = yield* driftOf(world.engine, world.okf);
				assert.lengthOf(before, 1);
				yield* write(join(world.kit, "x.md"), X.replace("title: Idea", "title: Renamed"));
				assert.isFalse(ranPublications(yield* full(world)));
				yield* write(join(world.kit, "y.md"), `${Y}\nMore.\n`);
				assert.isFalse(ranPublications(yield* full(world)));
				assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), before);
				// Control: the source's own body does.
				yield* write(join(world.kit, "x.md"), `${X}\nMore.\n`);
				assert.isTrue(ranPublications(yield* full(world)));
			}),
		),
	);

	it.effect("one finding names the sources of both bundles", () =>
		inWorld(treeOf(page(from("../modules/a.md", "0000000000000000"), from("kit:x.md"))), (world) =>
			Effect.gen(function* () {
				const found = yield* driftOf(world.engine, world.okf);
				assert.lengthOf(found, 1);
				assert.include(found[0], "stale against: modules/a (changed), kit:x.md (never stamped);");
			}),
		),
	);

	it.effect("reads a legacy body_sha256 stamp", () =>
		Effect.gen(function* () {
			const whole = yield* Derivation.digestFull(Derivation.body(X));
			const stamped = (sum: string) =>
				inWorld(treeOf(page(from("kit:x.md", sum, "body_sha256"))), ({ engine, okf }) => driftOf(engine, okf));
			assert.deepStrictEqual(yield* stamped(whole), []);
			assert.include((yield* stamped("0".repeat(64)))[0], "kit:x.md (changed)");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("says nothing of a bundle that is not mounted, a source that is missing and one that is no concept", () =>
		inWorld(treeOf(page(from("gone:x.md"), from("kit:none.md"), from("kit:notes.txt"))), ({ engine, okf }) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* driftOf(engine, okf), []);
				// Control: the `references` check judged them.
				const codes = ((yield* engine.bundleDiagnostics(okf)).get(PAGE) ?? []).map(({ code }) => code);
				assert.includeMembers(codes, ["reference-not-mounted", "reference-missing"]);
			}),
		),
	);

	it.effect("a page edited in a buffer is judged against the bundles its context holds, with no load", () =>
		inWorld(treeOf(page(from("../modules/a.md"))), (world) =>
			Effect.gen(function* () {
				const file = join(world.okf, PAGE);
				yield* validating(world.engine, [world.okf], "edit", { changes: [opened(file, page(from("kit:x.md")))] });
				assert.include((yield* driftOf(world.engine, world.okf))[0], "kit:x.md (never stamped)");
				const body = yield* Derivation.bodyDigest(X);
				yield* validating(world.engine, [world.okf], "edit", {
					changes: [edited(file, page(from("kit:x.md", body)))],
				});
				assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), []);
			}),
		),
	);

	it.effect("an unsaved edit of the source is seen by the page's next full event, not by a keystroke in the page", () =>
		Effect.gen(function* () {
			const body = yield* Derivation.bodyDigest(X);
			yield* inWorld(treeOf(page(from("kit:x.md", body))), (world) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), []);
					yield* validating(world.engine, [world.kit], "edit", {
						changes: [opened(join(world.kit, "x.md"), `${X}\nMore.\n`)],
					});
					// The context of an `edit` event is the last one, as the `references` check has it.
					yield* validating(world.engine, [world.okf], "edit");
					assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), []);
					yield* full(world);
					assert.include((yield* driftOf(world.engine, world.okf))[0], "kit:x.md (changed)");
				}),
			);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("a bundle that no longer loads fails the page's bundle as before, and its last result stands", () => {
		const blocked = new Set<string>();
		return inWorld(
			treeOf(page(from("kit:x.md"))),
			(world) =>
				Effect.gen(function* () {
					const before = yield* driftOf(world.engine, world.okf);
					assert.lengthOf(before, 1);
					blocked.add(join(world.kit, "index.md"));
					const outcome = yield* full(world);
					assert.strictEqual(outcome.bundles.get(world.okf)?._tag, "Failed");
					assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), before);
				}),
			{ platform: unopenable(blocked) },
		);
	});

	it.effect("a source in a private bundle is named as the page wrote it, and nothing else of it is told", () => {
		const tree = treeOf(page(from("kit:x.md")));
		return inWorld(
			{
				...tree,
				"okfit.toml": (tree["okfit.toml"] ?? "").replace('path = "kit"\n', 'path = "kit"\nprivate = true\n'),
			},
			(world) =>
				Effect.gen(function* () {
					assert.isDefined(entryNamed(yield* setOf(world.engine, world.dir), "kit").private);
					assert.deepStrictEqual(yield* driftOf(world.engine, world.okf), [
						"Rendered page ../../page.md is stale against: kit:x.md (never stamped); re-render it, then run okfit sync --publication publications/p",
					]);
				}),
			{ disabled: ["private-concept-named"] },
		);
	});

	const drifts = (found: ReadonlyArray<Diagnostic>) => found.filter(({ code }) => code === DRIFT);

	it.effect("a set run finds it, on either tier", () =>
		withDir("okfit-referenced-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, treeOf(page(from("kit:x.md"))));
				const set = yield* setAt(dir, gitAnswering("o/n"));
				for (const tier of ["edit", "full"] as const) {
					const out = yield* runSet({ set, bundles: set.bundles, now: NOW, tier, disabledChecks: NO_GIT_CHECKS });
					assert.lengthOf(drifts(resultOf(out.runs, "okf").profileDiagnostics), 1, tier);
				}
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a run of one bundle finds it with a context that holds the other, and not without", () =>
		withDir("okfit-referenced-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, treeOf(page(from("kit:x.md"))));
				const set = yield* setAt(dir, gitAnswering("o/n"));
				const loaded = yield* runSet({ set, bundles: set.bundles, now: NOW, tier: "edit" });
				const kit = resultOf(loaded.runs, "kit").bundle;
				const resolved = yield* resolvedAt(dir, gitAnswering("o/n"));
				const base = {
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					now: NOW,
					tier: "edit",
				} as const;
				const at = [rootOf("kit", kit.root)];
				const held = contextOf(at, { loaded: [{ name: "kit", bundle: kit }] });
				const found = drifts((yield* run({ ...base, references: held })).profileDiagnostics);
				assert.lengthOf(found, 1);
				assert.include(found[0]?.message, "kit:x.md (never stamped)");
				assert.deepStrictEqual(drifts((yield* run({ ...base, references: contextOf(at) })).profileDiagnostics), []);
				assert.deepStrictEqual(drifts((yield* run(base)).profileDiagnostics), []);
				assert.include(yield* Effect.promise(() => readFile(join(dir, "okf", PAGE), "utf8")), "kit:x.md");
			}),
		).pipe(Effect.provide(platformOver())),
	);
});
