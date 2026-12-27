import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Effect, PlatformError } from "effect";
import type { ApplyGeneratedStampsFound } from "../src/index.js";
import { copyFixtureProject, copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";
import { scratchGitEnv } from "./utils/hostileCheckout.js";
import { treeDigest } from "./utils/treeDigest.js";

const CREATED = "2026-03-01T00:00:00Z";
const EDITED = "2026-04-01T00:00:00Z";

// Live: a stamp is never later than the clock, and the test clock starts in 1970.

/** The attestation of {@link VERIFIED}, which no call may change by one byte. */
const ATTESTED =
	"verified:\n  - by: human:ann   # signed by hand\n    at: 2026-03-02T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:ann\n    at: 2026-03-02T00:00:00Z\n    content: 0123456789abcdef\n";
const GENERATED = `generated:\n  by: human:bob\n  at: ${CREATED}\n`;
const concept = (title: string, extra: string, body = "Body.") =>
	`---\ntype: Metric\ntitle: ${title}\ndescription: d\n${extra}---\n\n# ${title}\n\n${body}\n`;

const read = (file: string) => readFileSync(file, "utf8");
const edit = (file: string, text = "Edited.") => writeFileSync(file, read(file).replace("Body.", text));

const commit = (cwd: string, at: string) => {
	const env = {
		...process.env,
		GIT_AUTHOR_NAME: "T",
		GIT_AUTHOR_EMAIL: "t@example.com",
		GIT_COMMITTER_NAME: "T",
		GIT_COMMITTER_EMAIL: "t@example.com",
		GIT_AUTHOR_DATE: at,
		GIT_COMMITTER_DATE: at,
	};
	if (!existsSync(`${cwd}/.git`)) execFileSync("git", ["init", "-q"], { cwd, env });
	execFileSync("git", ["add", "-A"], { cwd, env });
	execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "c"], { cwd, env });
};

const opened = (wrapFileSystem?: (fs: FileSystem.FileSystem) => FileSystem.FileSystem) =>
	Effect.gen(function* () {
		yield* scratchGitEnv;
		const root = yield* copyFixtureProject("project");
		const at = (id: string) => `${root}/bundle/${id}.md`;
		writeFileSync(at("metrics/one"), concept("One", GENERATED));
		writeFileSync(at("metrics/two"), concept("Two", GENERATED));
		writeFileSync(at("metrics/verified"), concept("Verified", `${GENERATED}${ATTESTED}`));
		writeFileSync(at("metrics/bare"), concept("Bare", ""));
		commit(root, CREATED);
		const harness = yield* makeHarness(root, wrapFileSystem === undefined ? {} : { wrapFileSystem });
		yield* harness.initialize;
		const call = (args: Record<string, unknown>) => harness.callTool("apply_generated_stamps", args);
		const stamp = (args: Record<string, unknown>) =>
			Effect.map(call(args), (result) => {
				assert.notOk(result.isError, result.content[0]?.text);
				return result.structuredContent as ApplyGeneratedStampsFound;
			});
		/** The files that report `generated-at-drift` now. */
		const drifting = Effect.map(harness.callTool("validate_bundle", {}), (result) =>
			(result.structuredContent as { diagnostics: ReadonlyArray<{ code: string; file: string }> }).diagnostics
				.filter(({ code }) => code === "generated-at-drift")
				.map(({ file }) => file),
		);
		return { root, at, harness, call, stamp, drifting };
	});

describe("apply_generated_stamps", { timeout: 60_000 }, () => {
	it.live("stamps an edited concept as sync does, a dry run writes nothing, and a second call changes nothing", () =>
		Effect.gen(function* () {
			const { at, root, stamp, drifting } = yield* opened();
			yield* stamp({ ids: ["metrics/one", "metrics/two"] });
			commit(root, CREATED);
			edit(at("metrics/one"));
			edit(at("metrics/two"));
			commit(root, EDITED);
			assert.includeMembers([...(yield* drifting)], ["metrics/one.md", "metrics/two.md"]);
			const before = yield* treeDigest(`${root}/bundle`);

			const plan = yield* stamp({ ids: ["metrics/one"], dry_run: true });
			assert.isTrue(plan.ok && plan.dry_run);
			assert.deepStrictEqual(plan.applied, [
				{ id: "metrics/one", path: "metrics/one.md", generated_at: "2026-04-01T00:00:00Z" },
			]);
			assert.strictEqual(yield* treeDigest(`${root}/bundle`), before);

			const done = yield* stamp({ ids: ["/metrics/one.md"] });
			assert.deepStrictEqual([done.applied, done.refused, done.dry_run], [plan.applied, [], false]);
			assert.include(read(at("metrics/one")), `generated:\n  by: human:bob\n  at: ${EDITED}\n`);
			// Only the named concept: the other still drifts.
			const left = yield* drifting;
			assert.notInclude(left, "metrics/one.md");
			assert.include(left, "metrics/two.md");

			const stamped = yield* treeDigest(`${root}/bundle`);
			const again = yield* stamp({ ids: ["metrics/one"] });
			assert.deepStrictEqual([again.applied, again.unchanged, again.refused], [[], ["metrics/one"], []]);
			assert.strictEqual(yield* treeDigest(`${root}/bundle`), stamped);
		}).pipe(Effect.scoped),
	);

	it.live("lists a verified concept it changed, and leaves verified and the config byte for byte as they were", () =>
		Effect.gen(function* () {
			const { at, root, stamp } = yield* opened();
			edit(at("metrics/verified"));
			edit(at("metrics/one"));
			commit(root, EDITED);
			const config = read(`${root}/.config/okfit.toml`);
			for (const dry_run of [true, false]) {
				const done = yield* stamp({ ids: ["metrics/verified", "metrics/one"], dry_run });
				assert.lengthOf(done.applied, 2);
				assert.deepStrictEqual(done.drifts, ["metrics/verified"]);
			}
			const text = read(at("metrics/verified"));
			assert.include(text, `at: ${EDITED}`);
			for (const part of ATTESTED.split("x-okfit-integrity:\n")) assert.include(text, part);
			assert.strictEqual(read(`${root}/.config/okfit.toml`), config);
		}).pipe(Effect.scoped),
	);

	it.live("creates the block for a concept without one from actors.agent, and refuses it as data with no agent", () =>
		Effect.gen(function* () {
			const { at, root, stamp } = yield* opened();
			const config = `${root}/.config/okfit.toml`;
			const withAgent = read(config);
			const bare = read(at("metrics/bare"));
			writeFileSync(config, withAgent.replace('agent = "okfit/claude-code"', ""));
			const refused = yield* stamp({ ids: ["metrics/bare"] });
			assert.deepStrictEqual(
				[refused.applied, refused.refused.map(({ id, code }) => [id, code])],
				[[], [["metrics/bare", "generated-missing"]]],
			);
			assert.strictEqual(read(at("metrics/bare")), bare);
			writeFileSync(config, withAgent);
			assert.lengthOf((yield* stamp({ ids: ["metrics/bare"] })).applied, 1);
		}).pipe(Effect.scoped),
	);

	it.live("refuses an uncommitted concept and a link as data, and stamps the others", () =>
		Effect.gen(function* () {
			const { at, root, stamp } = yield* opened();
			symlinkSync("one.md", at("metrics/link"));
			edit(at("metrics/two"));
			const dirty = read(at("metrics/two"));
			const done = yield* stamp({ ids: ["metrics/two", "metrics/link", "metrics/one"] });
			assert.deepStrictEqual(
				done.applied.map(({ id }) => id),
				["metrics/one"],
			);
			const refused = new Map(done.refused.map(({ id, code, reason }) => [id, { code, reason }]));
			assert.strictEqual(refused.get("metrics/two")?.code, "dirty");
			assert.include(refused.get("metrics/two")?.reason, "commit the change, then call apply_generated_stamps again");
			assert.isTrue(refused.has("metrics/link"));
			assert.strictEqual(read(at("metrics/two")), dirty);
			assert.isTrue(existsSync(`${root}/bundle/metrics/link.md`));
		}).pipe(Effect.scoped),
	);

	it.live("an unknown id is refused as data and nothing is written, whatever the other ids are", () =>
		Effect.gen(function* () {
			const { call, root } = yield* opened();
			const before = yield* treeDigest(`${root}/bundle`);
			for (const [id, reason] of [
				["metrics/nope", "not-a-concept"],
				["", "empty-id"],
			]) {
				const result = yield* call({ ids: ["metrics/one", id] });
				assert.notOk(result.isError, result.content[0]?.text);
				const { ok, error } = result.structuredContent as { ok: boolean; error: { _tag: string; reason: string } };
				assert.deepStrictEqual([ok, error._tag, error.reason], [false, "QueryConceptNotFoundError", reason]);
			}
			assert.strictEqual(yield* treeDigest(`${root}/bundle`), before);
		}).pipe(Effect.scoped),
	);

	it.live("a write that fails is an error that names the files already written", () =>
		Effect.gen(function* () {
			const { call } = yield* opened((fs) => ({
				...fs,
				rename: (from, to) =>
					String(to).endsWith("metrics/two.md")
						? Effect.fail(
								PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "rename" }),
							)
						: fs.rename(from, to),
			}));
			const result = yield* call({ ids: ["metrics/one", "metrics/two"] });
			assert.isTrue(result.isError);
			assert.include(result.content[0]?.text, "could not write metrics/two.md");
			assert.include(result.content[0]?.text, "already written: metrics/one.md");
		}).pipe(Effect.scoped),
	);

	it.live("a read-only bundle is refused as data and left as it was; a dry run plans it", () =>
		Effect.gen(function* () {
			yield* scratchGitEnv;
			const root = yield* copyMountedSetProject();
			const checkout = `${root}/mounts/knowledge`;
			writeFileSync(`${checkout}/infra/decisions/stamped.md`, concept("Stamped", GENERATED));
			commit(checkout, CREATED);
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const before = yield* treeDigest(checkout);
			const args = { bundle: "infra", ids: ["decisions/stamped"] };
			const write = yield* harness.callTool("apply_generated_stamps", args);
			assert.notOk(write.isError, write.content[0]?.text);
			const { ok, error } = write.structuredContent as {
				ok: boolean;
				error: { _tag: string; bundle: string; message: string; remediation: { hint: string } };
			};
			assert.deepStrictEqual([ok, error._tag, error.bundle], [false, "BundleReadOnly", "infra"]);
			assert.include(error.message, "is read-only");
			assert.include(error.remediation.hint, "Call apply_generated_stamps with dry_run: true");
			const dry = (yield* harness.callTool("apply_generated_stamps", { ...args, dry_run: true }))
				.structuredContent as ApplyGeneratedStampsFound;
			assert.deepStrictEqual(
				dry.applied.map(({ id }) => id),
				["decisions/stamped"],
			);
			assert.strictEqual(yield* treeDigest(checkout), before);
		}).pipe(Effect.scoped),
	);
});
