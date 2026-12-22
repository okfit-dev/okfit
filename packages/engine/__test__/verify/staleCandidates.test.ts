import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { ActorPattern, ConceptId } from "@okfit/core";
import { Bundle, Derive, OkfitConfig } from "@okfit/core";
import { Derivation, Trust } from "@okfit/profiles";
import { DateTime, Effect, Layer } from "effect";
import { loadStaleCandidates } from "../../src/verify/run.js";
import { selectStaleCandidates } from "../../src/verify/select.js";
import { identityConfigGet } from "../utils/gitIdentity.js";
import { TestPlatform } from "../utils/platform.js";

describe("selectStaleCandidates (issue #228)", () => {
	const NOW = DateTime.makeUnsafe("2026-10-09T00:00:00Z");
	const doc = (type: string, extra: string): string => `---\ntype: ${type}\ntitle: T\n${extra}---\n\n# T\n`;
	const stale = 'stale_after: "2026-01-01T00:00:00Z"\n';
	const byAda = "verified:\n  - by: human:ada\n    at: 2026-01-01T00:00:00Z\n";

	it.effect("keeps stale non-deprecated concepts of any type, including ones the actor attested", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-stale-cand-")));
			try {
				yield* Effect.promise(() => mkdir(join(root, "decisions")));
				const files: ReadonlyArray<readonly [string, string]> = [
					["decisions/a.md", doc("Decision", stale + byAda)],
					["decisions/old.md", doc("Decision", `${stale}status: deprecated\n`)],
					["decisions/fresh.md", doc("Decision", 'stale_after: "2099-01-01T00:00:00Z"\n')],
					["mod.md", doc("Module", stale)],
					["bad.md", doc("Module", "stale_after: next tuesday\n")],
				];
				for (const [name, text] of files) yield* Effect.promise(() => writeFile(join(root, name), text));
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(TestPlatform));
				const signals = yield* Trust.signals(bundle, OkfitConfig.DEFAULTS, NOW).pipe(Effect.provide(TestPlatform));
				const rows = selectStaleCandidates(bundle, Derive.staleReport(bundle, NOW), "human:ada", signals);
				assert.deepStrictEqual(
					rows.map((row) => [row.id, row.type, row.otherAttestations, row.integrity]),
					[
						["decisions/a", "Decision", 0, "drifted"],
						["mod", "Module", 0, "none"],
					],
				);
				// an unreadable stale_after is reported as malformed and never offered for re-verify (OKF 0.3 section 5.5)
				assert.deepStrictEqual(
					Derive.malformedStaleAfter(bundle).map((m) => [m.id, m.raw]),
					[["bad", "next tuesday"]],
				);
				assert.notOk(rows.some((row) => row.id === "bad"));
				assert.deepStrictEqual(
					rows.map((row) => [row.path, row.boundAt]),
					[
						["decisions/a.md", null],
						["mod.md", null],
					],
				);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}),
	);

	it.effect("loadStaleCandidates gives each row its content digest, null for one that cannot be hashed (#605)", () =>
		Effect.gen(function* () {
			const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-stale-cand-")));
			try {
				yield* Effect.promise(() => writeFile(join(root, "a.md"), doc("Decision", stale)));
				yield* Effect.promise(() =>
					writeFile(join(root, "b.md"), `---\ntype: Decision\ntitle: "x\\uD800"\n${stale}---\n`),
				);
				const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
					actors: { humans: ["human:ada" as ActorPattern] },
					extensions: {},
				});
				const rows = yield* loadStaleCandidates({ bundleRoot: root, projectRoot: root, config, now: NOW });
				const bundle = yield* Bundle.load({ root });
				const a = bundle.concepts.get("a" as ConceptId);
				if (a === undefined) return yield* Effect.die("fixture missing");
				const content = yield* Derivation.contentDigest(a.frontmatter.raw, a.document.source);
				assert.deepStrictEqual(
					rows.candidates.map((row) => [row.id, row.content]),
					[
						["a", content],
						["b", null],
					],
				);
			} finally {
				yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
			}
		}).pipe(Effect.provide(Layer.mergeAll(Git.layerTest({ configGet: identityConfigGet }), TestPlatform))),
	);
});
