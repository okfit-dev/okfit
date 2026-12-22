/**
 * @module-tag e2e
 */

// The write commands over a bundle set (multi-bundle slice 1, task 10): `verify`, `mv`, `stale` and
// `validate --fix` act on the one bundle that holds their target, and refuse a read-only one before any file changes.

import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { OWN_CONFIG, note, setProject } from "./utils/set.js";

/** A sandbox holding the scenario, with a git identity for `verify` (the actor is always your own). */
const scenario = (options?: {
	readonly sharedAccess?: "read" | "read-write";
	readonly extra?: Record<string, string>;
}) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(async () => {
			await writeSeedInto(sandbox.cwd, { ...setProject(options), ...options?.extra });
			await writeFile(
				join(sandbox.env.HOME ?? "", ".gitconfig"),
				"[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n",
				"utf8",
			);
		});
		const env = { ...sandbox.env, GIT_CONFIG_SYSTEM: "/dev/null", OKFIT_NOW: "2026-10-01T00:00:00Z" };
		return {
			sandbox,
			env,
			run: (args: ReadonlyArray<string>) =>
				runOkfit(args, { cwd: sandbox.cwd, env }).pipe(Effect.provide(TestPlatform)),
		};
	}).pipe(Effect.provide(TestPlatform));

const read = (cwd: string, file: string) => Effect.promise(() => readFile(join(cwd, file), "utf8"));

describe("write commands over a bundle set", () => {
	it.effect("verify refuses a read-only bundle, by id with --bundle and by path, and writes nothing", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario({ sharedAccess: "read" });
			const before = yield* read(sandbox.cwd, "bundles/shared/kit/x.md");
			const byId = yield* run(["verify", "x", "--bundle", "kit"]);
			assert.strictEqual(byId.exitCode, 64, byId.stderr);
			assert.include(byId.stderr, 'Bundle "kit" is read-only');
			const byPath = yield* run(["verify", "bundles/shared/kit/x.md"]);
			assert.strictEqual(byPath.exitCode, 64, byPath.stderr);
			assert.include(byPath.stderr, 'Bundle "kit" is read-only');
			const json = yield* run(["verify", "x", "--bundle", "kit", "--format", "json"]);
			assert.strictEqual(json.exitCode, 64);
			assert.strictEqual(
				(JSON.parse(json.stdout) as { readonly error: { readonly tag: string } }).error.tag,
				"BundleReadOnlyError",
			);
			assert.strictEqual(yield* read(sandbox.cwd, "bundles/shared/kit/x.md"), before);

			// control: the project's own bundle is still writable beside the read-only checkout
			const own = yield* run(["verify", "idea"]);
			assert.strictEqual(own.exitCode, 0, own.stderr);
			assert.include(yield* read(sandbox.cwd, "okf/idea.md"), "human:ada");
		}),
	);

	it.effect("verify writes into the read-write bundle that holds the id", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario();
			const result = yield* run(["verify", "x"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(yield* read(sandbox.cwd, "bundles/shared/kit/x.md"), "human:ada");
			assert.notInclude(yield* read(sandbox.cwd, "okf/idea.md"), "human:ada");
		}),
	);

	it.effect("--bundle must agree with a path argument", () =>
		Effect.gen(function* () {
			const { run } = yield* scenario();
			const disagree = yield* run(["verify", "bundles/shared/kit/x.md", "--bundle", "okf"]);
			assert.strictEqual(disagree.exitCode, 64, disagree.stderr);
			assert.include(disagree.stderr, "--bundle okf disagrees with bundles/shared/kit/x.md, which lies in bundle kit");
			const mvDisagree = yield* run(["mv", "bundles/shared/kit/x.md", "y", "--bundle", "patterns"]);
			assert.strictEqual(mvDisagree.exitCode, 64, mvDisagree.stderr);
		}),
	);

	it.effect("mv moves within the bundle that holds the concept and refuses a read-only one", () =>
		Effect.gen(function* () {
			const open = yield* scenario();
			const moved = yield* open.run(["mv", "x", "moved"]);
			assert.strictEqual(moved.exitCode, 0, moved.stderr);
			assert.include(yield* read(open.sandbox.cwd, "bundles/shared/kit/moved.md"), "type: Note");

			const closed = yield* scenario({ sharedAccess: "read" });
			const refused = yield* closed.run(["mv", "x", "moved", "--bundle", "kit"]);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, 'Bundle "kit" is read-only');
			assert.include(yield* read(closed.sandbox.cwd, "bundles/shared/kit/x.md"), "type: Note");
			// a dry run writes nothing, so it is not refused
			const dry = yield* closed.run(["mv", "x", "moved", "--bundle", "kit", "--dry-run"]);
			assert.strictEqual(dry.exitCode, 0, dry.stderr);
		}),
	);

	it.effect("validate --fix refuses a read-only bundle before it writes", () =>
		Effect.gen(function* () {
			const closed = yield* scenario({ sharedAccess: "read" });
			const before = yield* read(closed.sandbox.cwd, "bundles/shared/kit/index.md");
			const refused = yield* closed.run(["validate", "--bundle", "kit", "--target", "0.3", "--fix"]);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, 'Bundle "kit" is read-only');
			assert.strictEqual(yield* read(closed.sandbox.cwd, "bundles/shared/kit/index.md"), before);
			// control: a read-write bundle is fixed by the same command
			const open = yield* scenario();
			const fixed = yield* open.run(["validate", "--bundle", "kit", "--target", "0.3", "--fix"]);
			assert.notStrictEqual(fixed.exitCode, 64, fixed.stderr);
			assert.include(yield* read(open.sandbox.cwd, "bundles/shared/kit/index.md"), "okf_version");
		}),
	);
});

/** What the refusal routes below need in kit: concepts that need verifying, and one that already carries a verification. */
const KIT = {
	"bundles/shared/kit/okfit.toml": `${OWN_CONFIG}\n[types.Note]\nrequire_verified = true\n`,
	"bundles/shared/kit/y.md": note(),
	"bundles/shared/kit/x.md": note("verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\n"),
};

describe("every write route refuses a read-only bundle and leaves its files as they were", () => {
	const files = ["x.md", "y.md", "index.md"].map((f) => `bundles/shared/kit/${f}`);
	const snapshot = (cwd: string) => Effect.forEach(files, (file) => read(cwd, file));

	/** Runs `args` against a read-only kit, expects the refusal and unchanged files; then the same against a read-write kit. */
	const refusedThenAllowed = (args: ReadonlyArray<string>, changed: string) =>
		Effect.gen(function* () {
			const closed = yield* scenario({ sharedAccess: "read", extra: KIT });
			const before = yield* snapshot(closed.sandbox.cwd);
			const refused = yield* closed.run(args);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, 'Bundle "kit" is read-only');
			assert.deepStrictEqual(yield* snapshot(closed.sandbox.cwd), before, "a refused run changes no file");

			// control: the same command writes when the checkout is read-write
			const open = yield* scenario({ extra: KIT });
			const original = yield* snapshot(open.sandbox.cwd);
			const allowed = yield* open.run(args);
			assert.strictEqual(allowed.exitCode, 0, allowed.stderr);
			assert.notDeepEqual(yield* snapshot(open.sandbox.cwd), original, `${changed} should have changed`);
		});

	it.effect("verify --revoke", () => refusedThenAllowed(["verify", "--revoke", "x", "--bundle", "kit"], "x.md"));
	it.effect("verify --revoke with several ids", () =>
		Effect.gen(function* () {
			// both concepts carry a verification, so the read-write control revokes both
			const extra = {
				...KIT,
				"bundles/shared/kit/y.md": note("verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\n"),
			};
			const closed = yield* scenario({ sharedAccess: "read", extra });
			const before = yield* snapshot(closed.sandbox.cwd);
			const refused = yield* closed.run(["verify", "--revoke", "x", "y", "--bundle", "kit"]);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.deepStrictEqual(yield* snapshot(closed.sandbox.cwd), before);
			const open = yield* scenario({ extra });
			const allowed = yield* open.run(["verify", "--revoke", "x", "y", "--bundle", "kit"]);
			assert.strictEqual(allowed.exitCode, 0, allowed.stderr);
			assert.notInclude(yield* read(open.sandbox.cwd, "bundles/shared/kit/y.md"), "human:ada");
		}),
	);
	it.effect("verify --all", () => refusedThenAllowed(["verify", "--all", "--bundle", "kit"], "y.md"));
	it.effect("verify --type Note", () => refusedThenAllowed(["verify", "--type", "Note", "--bundle", "kit"], "y.md"));
	it.effect("verify with several ids", () => refusedThenAllowed(["verify", "x", "y", "--bundle", "kit"], "y.md"));
	it.effect("verify with several ids that lie in the bundle, found without --bundle", () =>
		Effect.gen(function* () {
			const closed = yield* scenario({ sharedAccess: "read", extra: KIT });
			const before = yield* snapshot(closed.sandbox.cwd);
			const refused = yield* closed.run(["verify", "x", "y"]);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, 'Bundle "kit" is read-only');
			assert.deepStrictEqual(yield* snapshot(closed.sandbox.cwd), before);
		}),
	);
});

describe("target resolution across bundles", () => {
	const dup = { "private/x.md": note() };

	it.effect("verify and mv with an id two bundles hold are a usage error naming both, until --bundle names one", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario({ extra: dup });
			const before = yield* read(sandbox.cwd, "bundles/shared/kit/x.md");
			for (const args of [
				["verify", "x"],
				["mv", "x", "moved"],
			]) {
				const result = yield* run(args);
				assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stderr}`);
				assert.include(result.stderr, "is held by bundles private, kit; name one with --bundle");
			}
			assert.strictEqual(yield* read(sandbox.cwd, "bundles/shared/kit/x.md"), before);
			// control: naming the bundle resolves it
			const named = yield* run(["verify", "x", "--bundle", "private"]);
			assert.strictEqual(named.exitCode, 0, named.stderr);
			assert.include(yield* read(sandbox.cwd, "private/x.md"), "human:ada");
		}),
	);

	it.effect("verify with ids that lie in different bundles is a usage error and writes nothing", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario();
			const result = yield* run(["verify", "idea", "x"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "idea, x lie in different bundles");
			assert.include(result.stderr, "idea: okf");
			assert.include(result.stderr, "x: kit");
			assert.notInclude(yield* read(sandbox.cwd, "okf/idea.md"), "human:ada");
			assert.notInclude(yield* read(sandbox.cwd, "bundles/shared/kit/x.md"), "human:ada");
			// and the same for paths
			const paths = yield* run(["verify", "okf/idea.md", "bundles/shared/kit/x.md"]);
			assert.strictEqual(paths.exitCode, 64);
			assert.include(paths.stderr, "lie in different bundles");
		}),
	);

	it.effect("mv with a destination inside another bundle is refused and moves nothing", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario();
			const before = yield* read(sandbox.cwd, "bundles/shared/kit/x.md");
			const result = yield* run(["mv", "x", "bundles/shared/patterns/x.md"]);
			assert.notStrictEqual(result.exitCode, 0, result.stdout);
			assert.strictEqual(yield* read(sandbox.cwd, "bundles/shared/kit/x.md"), before);
			const landed = yield* Effect.promise(() =>
				readFile(join(sandbox.cwd, "bundles/shared/patterns/x.md"), "utf8").then(
					() => true,
					() => false,
				),
			);
			assert.isFalse(landed, "nothing was written into the other bundle");
			assert.include(result.stderr, "bundle");
		}),
	);
});

describe("mv and the references other bundles hold", () => {
	it.effect("mv rewrites the reference another bundle holds, and validate finds nothing missing", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario();
			const result = yield* run(["mv", "x", "deep/moved", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const json = JSON.parse(result.stdout);
			assert.deepStrictEqual(json.rewritten, [{ bundle: "okf", path: "idea.md", count: 1, drifts: false }]);
			assert.isFalse("left" in json);
			assert.include(yield* read(sandbox.cwd, "okf/idea.md"), "resource: kit:deep/moved.md\n");
			assert.notInclude((yield* run(["validate", "--bundle", "okf"])).stdout, "reference-missing");
		}),
	);

	it.effect("a rewritten concept that a human verified is marked in JSON and named with its bundle in text", () =>
		Effect.gen(function* () {
			const { run } = yield* scenario();
			const verified = yield* run(["verify", "idea"]);
			assert.strictEqual(verified.exitCode, 0, verified.stderr);
			const json = yield* run(["mv", "x", "moved", "--dry-run", "--format", "json"]);
			assert.deepStrictEqual(JSON.parse(json.stdout).rewritten, [
				{ bundle: "okf", path: "idea.md", count: 1, drifts: true },
			]);
			const text = yield* run(["mv", "x", "moved"]);
			assert.strictEqual(text.exitCode, 0, text.stderr);
			assert.include(text.stdout, "  rewrote idea.md in bundle okf (1 reference)\n");
			assert.include(text.stdout, "okf: idea\n");
		}),
	);

	it.effect("mv leaves a read-only bundle's reference and says so", () =>
		Effect.gen(function* () {
			const options = {
				sharedAccess: "read",
				extra: {
					"bundles/shared/kit/okfit.toml": `${OWN_CONFIG}\n[references.app]\nrepo = "acme/app"\npath = "okf"\n`,
					"bundles/shared/kit/x.md": note("", "See [i](app:idea.md).\n"),
				},
			} as const;
			const { sandbox, run } = yield* scenario(options);
			const before = yield* read(sandbox.cwd, "bundles/shared/kit/x.md");
			const args = ["mv", "okf/idea.md", "okf/thought.md"];
			const dry = yield* run([...args, "--dry-run"]);
			assert.strictEqual(dry.exitCode, 0, dry.stderr);
			assert.include(dry.stdout, "  would leave app:idea.md in x.md of bundle kit: the bundle is read-only\n");
			const json = yield* run([...args, "--format", "json"]);
			assert.strictEqual(json.exitCode, 0, json.stderr);
			const envelope = JSON.parse(json.stdout);
			assert.deepStrictEqual(envelope.left, [
				{ bundle: "kit", path: "x.md", reference: "app:idea.md", reason: "read-only" },
			]);
			assert.isFalse("rewritten" in envelope);
			assert.strictEqual(yield* read(sandbox.cwd, "bundles/shared/kit/x.md"), before);

			const again = yield* scenario(options);
			const text = yield* again.run(args);
			assert.strictEqual(text.exitCode, 0, text.stderr);
			assert.include(text.stdout, "  left app:idea.md in x.md of bundle kit: the bundle is read-only\n");
		}),
	);

	it.effect("mv <id> works beside a bundle that cannot be read", () =>
		Effect.gen(function* () {
			const { sandbox, run } = yield* scenario();
			const plan = join(sandbox.cwd, "private/plan.md");
			yield* Effect.acquireRelease(
				Effect.promise(() => chmod(plan, 0o000)),
				() => Effect.promise(() => chmod(plan, 0o644)),
			);
			const result = yield* run(["mv", "x", "moved", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.deepStrictEqual(JSON.parse(result.stdout).left, [{ bundle: "private", reason: "unreadable" }]);
			assert.include(yield* read(sandbox.cwd, "okf/idea.md"), "resource: kit:moved.md\n");
		}).pipe(Effect.scoped),
	);

	it.effect("a bundle that is not mounted gets one note", () =>
		Effect.gen(function* () {
			const { run } = yield* scenario({
				extra: {
					"okfit.local.toml":
						'[bundles.private]\npath = "private"\n\n[bundles.gone]\npath = "gone"\n\n[bundles.team]\npath = "team"\n',
				},
			});
			const expected =
				"note: not mounted here, so any reference to the moved concept in them was not checked: gone, team\n";
			for (const args of [
				["mv", "x", "moved", "--dry-run"],
				["mv", "x", "moved"],
				["mv", "moved", "again", "--format", "json"],
			]) {
				const result = yield* run(args);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.strictEqual(result.stderr, expected, args.join(" "));
				assert.notMatch(result.stdout, /gone|team/);
			}
		}),
	);
});
