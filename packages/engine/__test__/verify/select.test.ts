import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { ActorPattern } from "@okfit/core";
import { Bundle, Derive, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Exit, Layer } from "effect";
import { Trust } from "../../src/provenance/Trust.js";
import { loadPreviews } from "../../src/verify/run.js";
import type { PickerCandidate } from "../../src/verify/select.js";
import {
	notCurrentAt,
	resolveBatchTypes,
	selectAttestable,
	selectPickerCandidates,
	selectStaleCandidates,
} from "../../src/verify/select.js";
import { DIGEST, bindFixtures } from "../utils/binding.js";
import { commit, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";

const NOW = DateTime.makeUnsafe("2026-10-09T00:00:00Z");

describe("selectAttestable (issues #138, #143)", () => {
	const decision = (title: string, extra = ""): string =>
		`---\ntype: Decision\ntitle: ${title}\n${extra}---\n\n# ${title}\n`;
	const entry = (by: string): string => `verified:\n  - by: ${by}\n    at: 2026-09-01T00:00:00Z\n`;
	const binding = (by: string, content = DIGEST): string =>
		`x-okfit-integrity:\n  verified:\n    by: ${by}\n    at: 2026-09-01T00:00:00Z\n    content: ${content}\n`;
	const boundByAda = entry("human:ada") + binding("human:ada");

	it.effect("skips drafts, deprecated and still-bound; offers drifted, unbound and another actor's", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-select-")));
			try {
				yield* Effect.promise(() => mkdir(join(root, "decisions")));
				const files: ReadonlyArray<readonly [string, string]> = [
					["a", decision("A")],
					["b", decision("B", "status: draft\n")],
					["c", decision("C", "status: deprecated\n")],
					["d", decision("D", boundByAda)],
					["e", decision("E", `status: deprecated\n${boundByAda}`)],
					// verified by ada, but no binding records what was verified: drifted (unbound)
					["f", decision("F", entry("human:ada"))],
					// bound, then the content digest no longer matches: drifted (content-changed)
					["g", decision("G", entry("human:ada") + binding("human:ada", "0123456789abcdef"))],
					// current, but bound to another actor
					["h", decision("H", entry("human:bob") + binding("human:bob"))],
				];
				for (const [name, text] of files) {
					yield* Effect.promise(() => writeFile(join(root, "decisions", `${name}.md`), text));
				}
				yield* Effect.promise(() => writeFile(join(root, "module.md"), "---\ntype: Module\ntitle: M\n---\n\n# M\n"));
				yield* bindFixtures(root, ["decisions/d.md", "decisions/e.md", "decisions/h.md"]).pipe(
					Effect.provide(TestPlatform),
				);
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
				const signals = yield* Trust.signals(bundle, OkfitConfig.DEFAULTS, NOW).pipe(Effect.provide(TestPlatform));
				assert.strictEqual(signals.get("decisions/d")?.integrity, "current");
				assert.strictEqual(signals.get("decisions/f")?.drift?.reason, "unbound");
				assert.strictEqual(signals.get("decisions/g")?.drift?.reason, "content-changed");
				const selection = selectAttestable(bundle, new Set(["Decision"]), "human:ada", signals);
				assert.deepStrictEqual(
					selection.candidates.map((concept) => concept.id),
					["decisions/a", "decisions/f", "decisions/g", "decisions/h"],
				);
				assert.deepStrictEqual(selection.skipped, [
					{ id: "decisions/b", reason: "draft" },
					{ id: "decisions/c", reason: "deprecated" },
					{ id: "decisions/d", reason: "already-verified" },
					{ id: "decisions/e", reason: "deprecated" },
				]);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}),
	);

	it.effect(
		"a binding older than generated.at is a candidate and a drifted picker row; at generated.at it is skipped",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-select-")));
				const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
					types: { Decision: { require_verified: true } },
					actors: { humans: ["human:ada" as ActorPattern] },
					extensions: {},
				});
				const generated = (at: string): string => `generated:\n  by: agent:claude\n  at: ${at}\n`;
				try {
					yield* Effect.promise(() => mkdir(join(root, "decisions")));
					const files: ReadonlyArray<readonly [string, string]> = [
						// the binding (2026-09-01T00:00:00Z) is 42 seconds before the last change
						["before", decision("Before", boundByAda + generated("2026-09-01T00:00:42Z"))],
						// control: generated.at equal to the binding, so the verification is current
						["equal", decision("Equal", boundByAda + generated("2026-09-01T00:00:00Z"))],
					];
					for (const [name, text] of files) {
						yield* Effect.promise(() => writeFile(join(root, "decisions", `${name}.md`), text));
					}
					yield* bindFixtures(root, ["decisions/before.md", "decisions/equal.md"]).pipe(Effect.provide(TestPlatform));
					const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
					const signals = yield* Trust.signals(bundle, config, NOW).pipe(Effect.provide(TestPlatform));
					assert.strictEqual(signals.get("decisions/before")?.drift?.reason, "verified-before-change");
					assert.strictEqual(signals.get("decisions/equal")?.integrity, "current");
					const selection = selectAttestable(bundle, new Set(["Decision"]), "human:ada", signals);
					assert.deepStrictEqual(
						selection.candidates.map((concept) => concept.id),
						["decisions/before"],
					);
					assert.deepStrictEqual(selection.skipped, [{ id: "decisions/equal", reason: "already-verified" }]);
					assert.deepStrictEqual(
						selectPickerCandidates(bundle, config, "human:ada", signals, new Map()).map((row) => [
							row.id,
							row.integrity,
						]),
						[["decisions/before", "drifted"]],
					);
				} finally {
					yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
				}
			}),
	);

	it.effect("with drifted: true, also takes a drifted concept outside types, never a current or unverified one", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-select-")));
			const module = (title: string, extra = ""): string =>
				`---\ntype: Module\ntitle: ${title}\n${extra}---\n\n# ${title}\n`;
			try {
				yield* Effect.promise(() => mkdir(join(root, "modules")));
				const files: ReadonlyArray<readonly [string, string]> = [
					["drifted", module("Drifted", entry("human:ada") + binding("human:ada", "0123456789abcdef"))],
					["current", module("Current", entry("human:bob") + binding("human:bob"))],
					["never", module("Never")],
				];
				for (const [name, text] of files) {
					yield* Effect.promise(() => writeFile(join(root, "modules", `${name}.md`), text));
				}
				yield* bindFixtures(root, ["modules/current.md"]).pipe(Effect.provide(TestPlatform));
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
				const signals = yield* Trust.signals(bundle, OkfitConfig.DEFAULTS, NOW).pipe(Effect.provide(TestPlatform));
				const types = new Set(["Decision"]);
				assert.deepStrictEqual(selectAttestable(bundle, types, "human:ada", signals).candidates, []);
				const widened = selectAttestable(bundle, types, "human:ada", signals, { drifted: true });
				assert.deepStrictEqual(
					widened.candidates.map((concept) => concept.id),
					["modules/drifted"],
				);
				assert.deepStrictEqual(widened.skipped, []);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}),
	);
});

describe("resolveBatchTypes", () => {
	const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
		types: { Decision: { require_verified: true }, Module: {}, Gotcha: { require_verified: false } },
		actors: { humans: ["human:ada" as ActorPattern] },
		extensions: {},
	});

	it.effect("defaults to every type with require_verified = true", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual([...(yield* resolveBatchTypes(config, []))], ["Decision"]);
		}),
	);

	it.effect("returns explicit declared types as given", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual([...(yield* resolveBatchTypes(config, ["Module"]))], ["Module"]);
		}),
	);

	it.effect("fails an undeclared explicit type with unknown-type", () =>
		Effect.gen(function* () {
			const exit = yield* Effect.exit(resolveBatchTypes(config, ["Decision", "Nope"]));
			assert.isTrue(Exit.isFailure(exit));
			if (Exit.isFailure(exit)) {
				const error = exit.cause.reasons.map((r) => (r as { error?: unknown }).error)[0] as {
					reason: string;
					detail: string;
				};
				assert.strictEqual(error.reason, "unknown-type");
				assert.strictEqual(error.detail, "Nope");
			}
		}),
	);
});

describe("selectPickerCandidates (picker)", () => {
	const concept = (type: string, title: string, extra = ""): string =>
		`---\ntype: ${type}\ntitle: ${title}\n${extra}---\n\n# ${title}\n`;
	const by = (actor: string): string => `  - by: ${actor}\n    at: 2026-09-01T00:00:00Z\n`;
	const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
		types: { Decision: { require_verified: true }, Gotcha: { require_verified: true }, Module: {} },
		actors: { humans: ["human:ada" as ActorPattern] },
		extensions: {},
	});

	it.effect(
		"lists unattested require_verified concepts incl. drafts, excluding deprecated and own, sorted type then id",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-picker-")));
				try {
					yield* Effect.promise(() => mkdir(join(root, "decisions")));
					yield* Effect.promise(() => mkdir(join(root, "gotchas")));
					const files: ReadonlyArray<readonly [string, string]> = [
						["gotchas/z.md", concept("Gotcha", "Z")],
						[
							"decisions/b.md",
							concept("Decision", "B", "description: bee\nstatus: draft\nstale_after: 2020-01-01T00:00:00Z\n"),
						],
						["decisions/a.md", concept("Decision", "A", `verified:\n${by("human:bob")}${by("agent:x")}`)],
						["decisions/c.md", concept("Decision", "C", "status: deprecated\n")],
						[
							"decisions/d.md",
							concept(
								"Decision",
								"D",
								`verified:\n${by("human:ada")}${by("human:bob")}x-okfit-integrity:\n  verified:\n    by: human:bob\n    at: 2026-09-01T00:00:00Z\n    content: ${DIGEST}\n`,
							),
						],
						[
							"decisions/e.md",
							concept(
								"Decision",
								"E",
								`verified:\n${by("human:ada")}x-okfit-integrity:\n  verified:\n    by: human:ada\n    at: 2026-09-01T00:00:00Z\n    content: ${DIGEST}\n`,
							),
						],
						["module.md", concept("Module", "M")],
					];
					for (const [name, text] of files) yield* Effect.promise(() => writeFile(join(root, name), text));
					yield* bindFixtures(root, ["decisions/d.md", "decisions/e.md"]).pipe(Effect.provide(TestPlatform));
					const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
					const signals = yield* Trust.signals(bundle, OkfitConfig.DEFAULTS, NOW).pipe(Effect.provide(TestPlatform));
					const rows = selectPickerCandidates(bundle, config, "human:ada", signals, new Map());
					const onDisk = (name: string) => readFileSync(join(root, name), "utf8");
					assert.deepStrictEqual(rows, [
						{
							id: "decisions/a",
							path: "decisions/a.md",
							source: onDisk("decisions/a.md"),
							boundAt: null,
							type: "Decision",
							status: "stable",
							title: "A",
							description: null,
							otherAttestations: 2,
							integrity: "drifted",
							cited: "none",
							stale: false,
						},
						{
							id: "decisions/b",
							path: "decisions/b.md",
							source: onDisk("decisions/b.md"),
							boundAt: null,
							type: "Decision",
							status: "draft",
							title: "B",
							description: "bee",
							otherAttestations: 0,
							integrity: "none",
							cited: "none",
							stale: true,
						},
						{
							id: "decisions/d",
							path: "decisions/d.md",
							source: onDisk("decisions/d.md"),
							boundAt: "2026-09-01T00:00:00.000Z",
							type: "Decision",
							status: "stable",
							title: "D",
							description: null,
							otherAttestations: 1,
							integrity: "current",
							cited: "none",
							stale: false,
						},
						{
							id: "gotchas/z",
							path: "gotchas/z.md",
							source: onDisk("gotchas/z.md"),
							boundAt: null,
							type: "Gotcha",
							status: "stable",
							title: "Z",
							description: null,
							otherAttestations: 0,
							integrity: "none",
							cited: "none",
							stale: false,
						},
					]);
				} finally {
					yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
				}
			}),
	);

	it.effect(
		"also offers a drifted concept of any type, but not a current or never-verified one outside require_verified",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-picker-")));
				const bound = (actor: string) =>
					`verified:\n${by(actor)}x-okfit-integrity:\n  verified:\n    by: ${actor}\n    at: 2026-09-01T00:00:00Z\n    content: ${DIGEST}\n`;
				try {
					yield* Effect.promise(() => mkdir(join(root, "modules")));
					const files: ReadonlyArray<readonly [string, string]> = [
						// Bound to a digest that is not its content: drifted.
						["modules/drifted.md", concept("Module", "Drifted", bound("human:ada"))],
						// Re-bound to its real content below: current.
						["modules/current.md", concept("Module", "Current", bound("human:bob"))],
						["modules/never.md", concept("Module", "Never")],
						["modules/gone.md", concept("Module", "Gone", `status: deprecated\n${bound("human:ada")}`)],
					];
					for (const [name, text] of files) yield* Effect.promise(() => writeFile(join(root, name), text));
					yield* bindFixtures(root, ["modules/current.md"]).pipe(Effect.provide(TestPlatform));
					const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
					const signals = yield* Trust.signals(bundle, OkfitConfig.DEFAULTS, NOW).pipe(Effect.provide(TestPlatform));
					const rows = selectPickerCandidates(bundle, config, "human:ada", signals, new Map());
					assert.deepStrictEqual(
						rows.map((row) => [row.id, row.integrity]),
						[["modules/drifted", "drifted"]],
					);
				} finally {
					yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
				}
			}),
	);
});

describe("loadPreviews (verify picker diff preview)", () => {
	const layer = Layer.mergeAll(Git.layer, GitFixture.layer).pipe(Layer.provideMerge(TestPlatform));
	const candidate = (id: string, path: string, integrity: PickerCandidate["integrity"], boundAt: string | null) =>
		({
			id,
			type: "Decision",
			status: "stable",
			title: null,
			description: null,
			otherAttestations: 0,
			integrity,
			cited: "none",
			stale: false,
			path,
			boundAt,
			source: "",
		}) satisfies PickerCandidate;

	it.effect("diffs a drifted candidate inside a repository and skips every row that is not drifted", () =>
		withDir("okfit-preview-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const drifted = join(dir, "a.md");
				const current = join(dir, "b.md");
				yield* Effect.promise(() => writeFile(drifted, "one\n"));
				yield* Effect.promise(() => writeFile(current, "same\n"));
				commit(dir, "first", "2026-09-01T00:00:00Z");
				yield* Effect.promise(() => writeFile(drifted, "one\ntwo\n"));
				const previews = yield* loadPreviews([
					candidate("a", drifted, "drifted", "2026-09-05T00:00:00.000Z"),
					candidate("b", current, "current", "2026-09-05T00:00:00.000Z"),
					candidate("c", join(dir, "c.md"), "none", null),
					candidate("u", join(dir, "u.md"), "drifted", null),
				]);
				assert.deepStrictEqual([...previews.keys()], ["a", "u"]);
				const a = previews.get("a")?.own;
				assert.strictEqual(a?._tag, "diff");
				if (a?._tag !== "diff") return;
				assert.match(a.baseline, /^[0-9a-f]{7}$/);
				assert.include(a.patch, "@@");
				assert.include(a.patch, "+two");
				assert.deepStrictEqual(previews.get("u")?.own, { _tag: "no-baseline", reason: "unbound" });
			}).pipe(Effect.provide(layer)),
		),
	);

	it.effect("a drifted candidate outside a repository is no-baseline not-a-repository", () =>
		withDir("okfit-preview-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "a.md");
				yield* Effect.promise(() => writeFile(file, "one\n"));
				const previews = yield* loadPreviews([candidate("a", file, "drifted", "2026-09-05T00:00:00.000Z")]);
				assert.deepStrictEqual(previews.get("a")?.own, { _tag: "no-baseline", reason: "not-a-repository" });
			}).pipe(Effect.provide(layer)),
		),
	);

	it.effect("a git command failure maps to no-baseline not-a-repository", () =>
		Effect.gen(function* () {
			const failing = Git.layerTest({
				log: (cwd: string) =>
					Effect.fail(new GitCommandError({ kind: "failed", args: ["log"], cwd, stderr: "boom", detail: "boom" })),
			});
			const previews = yield* loadPreviews([
				candidate("a", "/nowhere/a.md", "drifted", "2026-09-05T00:00:00.000Z"),
			]).pipe(Effect.provide(Layer.mergeAll(failing, TestPlatform)));
			assert.deepStrictEqual(previews.get("a")?.own, { _tag: "no-baseline", reason: "not-a-repository" });
		}),
	);
});

describe("an unknown status is never offered (OKF 0.3 5.4)", () => {
	const doc = (name: string, extra: string): string =>
		`---\ntype: Decision\ntitle: ${name}\n${extra}stale_after: "2026-01-01T00:00:00Z"\n---\n\n# ${name}\n`;

	it.effect('batch, picker and stale selection skip archived and 5; "" is the offered control', () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-select-unknown-")));
			try {
				yield* Effect.promise(() => mkdir(join(root, "decisions")));
				const files: ReadonlyArray<readonly [string, string]> = [
					["archived", doc("archived", "status: archived\n")],
					["numeric", doc("numeric", "status: 5\n")],
					["draft", doc("draft", "status: draft\n")],
					["empty", doc("empty", 'status: ""\n')],
				];
				for (const [name, text] of files) {
					yield* Effect.promise(() => writeFile(join(root, "decisions", `${name}.md`), text));
				}
				const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
					types: { Decision: { require_verified: true } },
					extensions: {},
				});
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
				const signals = yield* Trust.signals(bundle, config, NOW).pipe(Effect.provide(TestPlatform));
				const selection = selectAttestable(bundle, new Set(["Decision"]), "human:ada", signals);
				assert.deepStrictEqual(
					selection.candidates.map((concept) => concept.id),
					["decisions/empty"],
				);
				assert.deepStrictEqual(selection.skipped, [
					{ id: "decisions/archived", reason: "unknown-status", status: "archived" },
					{ id: "decisions/draft", reason: "draft" },
					{ id: "decisions/numeric", reason: "unknown-status", status: "5" },
				]);
				assert.deepStrictEqual(
					selectPickerCandidates(bundle, config, "human:ada", signals, new Map()).map((row) => [row.id, row.status]),
					[
						["decisions/draft", "draft"],
						["decisions/empty", "stable"],
					],
				);
				assert.deepStrictEqual(
					selectStaleCandidates(bundle, Derive.staleReport(bundle, NOW), "human:ada", signals, new Map()).map(
						(row) => row.id,
					),
					["decisions/draft", "decisions/empty"],
				);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}),
	);
});

describe("selectAttestable at the verification time (#470)", () => {
	const doc = (title: string, extra: string): string =>
		`---\ntype: Decision\ntitle: ${title}\n${extra}---\n\n# ${title}\n`;
	const generated = "generated:\n  by: process:sync\n  at: 2026-09-16T12:00:00Z\n";
	const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
		types: { Decision: { require_verified: true } },
		extensions: {},
	});

	const select = (at: DateTime.Utc) =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-select-at-")));
			try {
				yield* Effect.promise(() => writeFile(join(root, "a.md"), doc("A", generated)));
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
				const signals = yield* Trust.signals(bundle, config, at).pipe(Effect.provide(TestPlatform));
				const concept = bundle.concepts.get("a" as never);
				if (concept === undefined) return yield* Effect.die("fixture concept a missing");
				return {
					selection: selectAttestable(bundle, new Set(["Decision"]), "human:ada", signals, { at }),
					notCurrent: notCurrentAt(concept, at),
				};
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		});

	it.effect("selectAttestable skips a concept whose generated.at is later than at, with not-current (#470)", () =>
		Effect.gen(function* () {
			const { selection, notCurrent } = yield* select(DateTime.makeUnsafe("2026-09-16T11:59:59Z"));
			assert.deepStrictEqual(selection.skipped, [
				{
					id: "a",
					reason: "not-current",
					notCurrent: { at: "2026-09-16T11:59:59Z", generatedAt: "2026-09-16T12:00:00Z" },
				},
			]);
			assert.deepStrictEqual(selection.candidates, []);
			assert.isTrue(notCurrent);
		}),
	);

	it.effect("a concept whose generated.at equals at is a candidate", () =>
		Effect.gen(function* () {
			const { selection, notCurrent } = yield* select(DateTime.makeUnsafe("2026-09-16T12:00:00Z"));
			assert.deepStrictEqual(selection.skipped, []);
			assert.deepStrictEqual(
				selection.candidates.map((concept) => concept.id),
				["a"],
			);
			assert.isFalse(notCurrent);
		}),
	);
});
