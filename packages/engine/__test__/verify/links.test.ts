import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { ActorPattern } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer } from "effect";
import { runRevoke, runRevokeIds, runVerify, runVerifyBatch, runVerifyIds } from "../../src/verify/run.js";
import { identityConfigGet } from "../utils/gitIdentity.js";
import { TestPlatform } from "../utils/platform.js";

/**
 * #534: no verify writer writes through a link. Real files and a real in-bundle link in a temp directory; the alias is
 * a concept of its own, and verifying it must neither write through it nor record a verification on the file it names.
 */

const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	types: { Decision: { require_verified: true } },
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});
const platform = Layer.mergeAll(Git.layerTest({ configGet: identityConfigGet }), TestPlatform);
const DECISION = "---\ntype: Decision\ntitle: Real\n---\n\n# Real\n";
const VERIFIED = "verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\n";

/** A bundle with `real.md` and `alias.md -> real.md`, removed afterwards. */
const withAlias = <A, E, R>(
	use: (root: string, files: { readonly real: string; readonly alias: string }) => Effect.Effect<A, E, R>,
	real: string = DECISION,
) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-verify-links-")));
			await writeFile(join(root, "real.md"), real);
			await symlink("real.md", join(root, "alias.md"));
			return root;
		}),
		(root) => use(root, { real: join(root, "real.md"), alias: join(root, "alias.md") }),
		(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
	).pipe(Effect.provide(platform));

const options = (root: string, dryRun: boolean) => ({
	bundleRoot: root,
	projectRoot: root,
	config,
	at: AT,
	dryRun,
});
const unchanged = (file: string, text: string) =>
	Effect.promise(() => readFile(file, "utf8")).pipe(Effect.map((now) => assert.strictEqual(now, text)));

describe("verify never writes through a link (#534)", () => {
	for (const dryRun of [false, true]) {
		it.effect(
			`refuses to verify an alias, leaves the file it points to alone, and verifies that file as itself (dryRun ${dryRun})`,
			() =>
				withAlias((root, files) =>
					Effect.gen(function* () {
						const refusal = yield* Effect.flip(runVerify({ ...options(root, dryRun), id: "alias" }));
						assert.strictEqual(refusal._tag, "VerifyConceptNotFoundError");
						if (refusal._tag === "VerifyConceptNotFoundError") assert.strictEqual(refusal.reason, "symlinked");
						yield* unchanged(files.real, DECISION);
						assert.isTrue((yield* Effect.promise(() => lstat(files.alias))).isSymbolicLink());
						// Control: the same call by the file's own id succeeds, and writes unless it is a dry run.
						const verified = yield* runVerify({ ...options(root, dryRun), id: "real" });
						assert.strictEqual(verified.id, "real");
						const text = yield* Effect.promise(() => readFile(files.real, "utf8"));
						assert.strictEqual(text.includes("by: human:ada"), !dryRun);
					}),
				),
		);
	}

	it.effect("an id list skips the alias as symlinked and verifies the file it points to once", () =>
		withAlias((root, files) =>
			Effect.gen(function* () {
				const result = yield* runVerifyIds({ ...options(root, false), ids: ["alias", "real"] });
				assert.deepStrictEqual(result.skipped, [{ id: "alias", reason: "symlinked" }]);
				assert.deepStrictEqual(
					result.verified.map((entry) => entry.id),
					["real"],
				);
				const text = yield* Effect.promise(() => readFile(files.real, "utf8"));
				assert.strictEqual(text.split("  - by: human:ada").length - 1, 1);
				assert.isTrue((yield* Effect.promise(() => lstat(files.alias))).isSymbolicLink());
			}),
		),
	);

	it.effect("a batch skips the alias as symlinked and still verifies the file it points to", () =>
		withAlias((root, files) =>
			Effect.gen(function* () {
				const result = yield* runVerifyBatch({ ...options(root, false), types: [] });
				assert.deepStrictEqual(result.skipped, [{ id: "alias", reason: "symlinked" }]);
				assert.deepStrictEqual(
					result.verified.map((entry) => entry.id),
					["real"],
				);
				const text = yield* Effect.promise(() => readFile(files.real, "utf8"));
				assert.strictEqual(text.split("  - by: human:ada").length - 1, 1);
			}),
		),
	);

	it.effect("revoking an alias is refused, and the file it points to keeps its verification", () =>
		withAlias(
			(root, files) =>
				Effect.gen(function* () {
					const base = { bundleRoot: root, projectRoot: root, config, dryRun: false };
					const one = yield* Effect.flip(runRevoke({ ...base, id: "alias" }));
					assert.strictEqual(one._tag, "VerifyConceptNotFoundError");
					const many = yield* Effect.flip(runRevokeIds({ ...base, ids: ["real", "alias"] }));
					assert.strictEqual(many._tag, "VerifyConceptNotFoundError");
					yield* unchanged(files.real, `---\ntype: Decision\ntitle: Real\n${VERIFIED}---\n\n# Real\n`);
					// Control: the file's own id revokes.
					const revoked = yield* runRevoke({ ...base, id: "real" });
					assert.deepStrictEqual(revoked.removed, ["2026-09-01T00:00:00Z"]);
					yield* unchanged(files.real, DECISION);
				}),
			`---\ntype: Decision\ntitle: Real\n${VERIFIED}---\n\n# Real\n`,
		),
	);

	it.effect("a file under a directory that is a link is refused too", () =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-verify-links-")));
				await mkdir(join(root, "real"));
				await writeFile(join(root, "real", "a.md"), DECISION);
				await symlink("real", join(root, "alias"));
				return root;
			}),
			(root) =>
				Effect.gen(function* () {
					// The walker never enters a linked directory, so the file is not a concept at all: not-a-concept, nothing written.
					const refusal = yield* Effect.flip(runVerify({ ...options(root, false), id: "alias/a" }));
					assert.strictEqual(refusal._tag, "VerifyConceptNotFoundError");
					yield* unchanged(join(root, "real", "a.md"), DECISION);
				}),
			(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
		).pipe(Effect.provide(platform)),
	);
});
