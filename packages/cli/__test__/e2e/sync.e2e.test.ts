/**
 * @module-tag e2e
 */

import { lstatSync, readlinkSync, symlinkSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Derivation } from "@okfit/profiles";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox, removeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import type { TestServices } from "./utils/platform.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo, stage, stagedContents, stagedStatus } from "./utils/repo.js";
import { withoutSetKeys } from "./utils/set.js";

const withServices = <A, E>(effect: Effect.Effect<A, E, TestServices>): Promise<A> =>
	Effect.runPromise(effect.pipe(Effect.provide(TestPlatform)));

/** `okfit sync`'s own digest, computed the identical way, so an expectation never hand-rolls a hash. */
const digestOf = (contents: string): Promise<string> => withServices(Derivation.bodyDigest(contents));

const baseEnv = (env: Readonly<Record<string, string>>): Record<string, string> => ({
	...env,
	PATH: process.env.PATH ?? "",
	NO_COLOR: "1",
	// S-17/Global Constraints: `repo.ts`'s `initRepo` sets identity IN-REPO,
	// never HOME=; these two isolate every spawned git call from whatever
	// global/system config the host machine happens to carry.
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
});

const INIT_AUTHORED_AT = "2026-09-01T00:00:00+00:00";

/** A sandbox that is a real git repository, scaffolded by a real `okfit init`, with the scaffold itself committed. */
const seeded = async (): Promise<{
	readonly sandbox: Sandbox;
	readonly cwd: string;
	readonly env: Record<string, string>;
}> => {
	const sandbox = await makeSandbox("okfit-sync-");
	const env = baseEnv(sandbox.env);
	await initRepo(sandbox.cwd, env);
	const init = await withServices(
		runOkfit(["init"], { cwd: sandbox.cwd, env: { ...env, OKFIT_NOW: "2026-09-01T00:00:00.000Z" } }),
	);
	assert.strictEqual(init.exitCode, 0);
	await commit(sandbox.cwd, { message: "okfit init", authoredAt: INIT_AUTHORED_AT }, env);
	return { sandbox, cwd: sandbox.cwd, env };
};

/** One `Decision` with a `generated.by` but no `at` -- FW fixture (a)'s shape, `locateGenerated`'s `insertAfterLastKey` path. */
const decisionWithGeneratedBy = (title: string, description: string): string =>
	[
		"---",
		"type: Decision",
		`title: ${title}`,
		`description: ${description}`,
		"generated:",
		"  by: human:ada",
		"status: draft",
		"---",
		"",
		`# ${title}`,
		"",
	].join("\n");

/** FW fixture (b)'s shape: a stale plain-scalar `at` that a replace must overwrite. */
const decisionWithPlainAt = (title: string, description: string, at: string): string =>
	[
		"---",
		"type: Decision",
		`title: ${title}`,
		`description: ${description}`,
		"generated:",
		"  by: human:ada",
		`  at: ${at}`,
		"status: draft",
		"---",
		"",
		`# ${title}`,
		"",
	].join("\n");

/** FW fixture (c)'s shape: a single-quoted `at` whose quote style a replace must preserve. */
const decisionWithQuotedAt = (title: string, description: string, at: string): string =>
	[
		"---",
		"type: Decision",
		`title: ${title}`,
		`description: ${description}`,
		"generated:",
		"  by: human:ada",
		`  at: '${at}'`,
		"status: draft",
		"---",
		"",
		`# ${title}`,
		"",
	].join("\n");

/** FW fixture (f)'s shape: a flow mapping, unsupported for write-back. */
const decisionWithFlowGenerated = (title: string, description: string): string =>
	[
		"---",
		"type: Decision",
		`title: ${title}`,
		`description: ${description}`,
		"generated: { by: human:ada }",
		"status: draft",
		"---",
		"",
		`# ${title}`,
		"",
	].join("\n");

const decisionPath = (cwd: string, name: string): string => join(cwd, "okf", "decisions", `${name}.md`);
const readDecision = (cwd: string, name: string): Promise<string> => readFile(decisionPath(cwd, name), "utf8");
const readIndex = (cwd: string, relative: string): Promise<string> => readFile(join(cwd, "okf", relative), "utf8");
const readLog = (cwd: string): Promise<string> => readFile(join(cwd, "okf", "log.md"), "utf8");

const writeAndCommitDecision = async (
	cwd: string,
	env: Record<string, string>,
	name: string,
	contents: string,
	authoredAt: string,
	message: string,
): Promise<string> => {
	await writeFile(decisionPath(cwd, name), contents, "utf8");
	return commit(cwd, { message, authoredAt }, env);
};

interface SyncModeEnvelope {
	readonly selected: boolean;
	readonly written: ReadonlyArray<string>;
	readonly unchanged: ReadonlyArray<string>;
	readonly migrated: ReadonlyArray<string>;
	readonly skipped: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
}

interface SyncEnvelope {
	readonly schema: number;
	readonly okfit_version: string;
	readonly engine_version: string;
	readonly distribution: { readonly name: string; readonly version: string } | null;
	readonly root: string;
	readonly dry_run: boolean;
	readonly exit_code: number;
	readonly generated: SyncModeEnvelope;
	readonly index: SyncModeEnvelope;
	readonly log: SyncModeEnvelope;
}

const parseEnvelope = (stdout: string): SyncEnvelope => JSON.parse(stdout) as SyncEnvelope;

describe("okfit sync (e2e)", () => {
	it("runs all three modes in fixed order and reports what each wrote", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "One decision, freshly committed, generated.at unset."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);

			const run = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.strictEqual(envelope.schema, 1);
			assert.match(String(envelope.okfit_version), /^\d+\.\d+\.\d+/);
			// `root` goes through `displayRoot`, which renders a path relative to
			// cwd whenever the target is under it (verified against
			// `render/human.ts#displayRoot` and every existing validate.e2e.test.ts
			// case) -- discrepancy from the task brief's own draft, which expected
			// the absolute path here (see task report).
			assert.strictEqual(envelope.root, "okf");
			assert.strictEqual(envelope.dry_run, false);
			assert.strictEqual(envelope.exit_code, 0);

			// generated: the new decision's `at` is inserted; project.md has no
			// `generated` block at all (init's own scaffold) so it is skipped,
			// never substituted with `now`.
			assert.strictEqual(envelope.generated.selected, true);
			assert.deepStrictEqual(envelope.generated.written, ["decisions/example"]);
			assert.deepStrictEqual(envelope.generated.unchanged, []);
			assert.deepStrictEqual(envelope.generated.skipped, [{ id: "project", reason: "generated-missing" }]);

			// index: only decisions/index.md changes (its first entry); root
			// index.md's own rendered bytes are untouched (S-20 -- the four
			// still-empty directories are never iterated at all).
			assert.strictEqual(envelope.index.selected, true);
			assert.deepStrictEqual(envelope.index.written, ["decisions/index.md"]);
			assert.deepStrictEqual(envelope.index.unchanged, ["index.md"]);

			// log: one new Added item, dated after the init commit's own logged
			// date, opens a brand-new newest-first group.
			assert.strictEqual(envelope.log.selected, true);
			assert.deepStrictEqual(envelope.log.written, ["log.md"]);

			assert.strictEqual(
				await readIndex(cwd, "decisions/index.md"),
				"# Decision\n\n* [Example decision](example.md) - One decision, freshly committed, generated.at unset.\n",
			);
			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-02\n\n* Added Example decision\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n* Added cwd\n",
			);
			assert.isTrue(
				(await readDecision(cwd, "example")).includes("generated:\n  by: human:ada\n  at: 2026-09-02T00:00:00Z\n"),
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--only generated runs the generated mode alone; index and log stay unselected with empty lists", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises --only generated alone."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);
			const before = { index: await readIndex(cwd, "decisions/index.md"), log: await readLog(cwd) };

			const run = await withServices(runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.strictEqual(envelope.generated.selected, true);
			assert.deepStrictEqual(envelope.generated.written, ["decisions/example"]);
			assert.deepStrictEqual(envelope.index, {
				selected: false,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [],
			});
			assert.deepStrictEqual(envelope.log, { selected: false, written: [], unchanged: [], migrated: [], skipped: [] });

			assert.strictEqual(await readIndex(cwd, "decisions/index.md"), before.index);
			assert.strictEqual(await readLog(cwd), before.log);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--only index runs the index mode alone", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises --only index alone."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);

			const run = await withServices(runOkfit(["sync", "--only", "index", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.deepStrictEqual(envelope.generated, {
				selected: false,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [],
			});
			assert.strictEqual(envelope.index.selected, true);
			assert.deepStrictEqual(envelope.index.written, ["decisions/index.md"]);
			assert.deepStrictEqual(envelope.log, { selected: false, written: [], unchanged: [], migrated: [], skipped: [] });

			// generated.at is left exactly as committed: still `by` only.
			assert.isTrue((await readDecision(cwd, "example")).includes("generated:\n  by: human:ada\nstatus: draft\n"));
			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n",
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--yes is accepted and behaves like a plain sync on a non-interactive run", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises --yes."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);

			const run = await withServices(runOkfit(["sync", "--yes", "--agent", "--only", "index"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			assert.include(run.stdout, "wrote 1, migrated 0, unchanged");
			assert.notInclude(run.stdout, "Write 1 file(s)?");
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--only log runs the log mode alone", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises --only log alone."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);

			const run = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.deepStrictEqual(envelope.generated, {
				selected: false,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [],
			});
			assert.deepStrictEqual(envelope.index, {
				selected: false,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [],
			});
			assert.strictEqual(envelope.log.selected, true);
			assert.deepStrictEqual(envelope.log.written, ["log.md"]);

			assert.strictEqual(await readIndex(cwd, "decisions/index.md"), "# Decisions\n");
			assert.isTrue((await readDecision(cwd, "example")).includes("generated:\n  by: human:ada\nstatus: draft\n"));
			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-02\n\n* Added Example decision\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n* Added cwd\n",
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--only generated --only index runs two modes, log unselected", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises two repeated --only flags."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);

			const run = await withServices(
				runOkfit(["sync", "--only", "generated", "--only", "index", "--format", "json"], { cwd, env }),
			);
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.strictEqual(envelope.generated.selected, true);
			assert.deepStrictEqual(envelope.generated.written, ["decisions/example"]);
			assert.strictEqual(envelope.index.selected, true);
			assert.deepStrictEqual(envelope.index.written, ["decisions/index.md"]);
			assert.deepStrictEqual(envelope.log, { selected: false, written: [], unchanged: [], migrated: [], skipped: [] });

			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n",
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--dry-run computes every result and writes nothing, byte-identical before and after", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises --dry-run."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);
			const before = {
				example: await readDecision(cwd, "example"),
				index: await readIndex(cwd, "decisions/index.md"),
				log: await readLog(cwd),
			};

			const run = await withServices(runOkfit(["sync", "--dry-run", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.strictEqual(envelope.dry_run, true);
			assert.deepStrictEqual(envelope.generated.written, ["decisions/example"]);
			assert.deepStrictEqual(envelope.index.written, ["decisions/index.md"]);
			assert.deepStrictEqual(envelope.log.written, ["log.md"]);

			assert.strictEqual(await readDecision(cwd, "example"), before.example);
			assert.strictEqual(await readIndex(cwd, "decisions/index.md"), before.index);
			assert.strictEqual(await readLog(cwd), before.log);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("a dirty concept body is skipped with reason dirty; generated.at is left untouched", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithGeneratedBy("Dirty decision", "Committed, then dirtied before sync runs.");
			await writeAndCommitDecision(cwd, env, "dirty", contents, "2026-09-02T00:00:00+00:00", "add dirty decision");
			// Dirty detection (`Derivation.body`) compares only the text AFTER the
			// frontmatter's closing `---`; editing `description` alone (as the
			// task brief's own draft did here) never registers as dirty. Editing
			// the BODY is what this case actually needs to exercise -- discrepancy
			// from the brief (see task report).
			const dirtied = contents.replace("# Dirty decision\n", "# Dirty decision\n\nEdited after commit, before sync.\n");
			await writeFile(decisionPath(cwd, "dirty"), dirtied, "utf8");

			const run = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.isTrue(
				envelope.generated.skipped.some((entry) => entry.id === "decisions/dirty" && entry.reason === "dirty"),
			);
			assert.isFalse(envelope.generated.written.includes("decisions/dirty"));
			assert.strictEqual(await readDecision(cwd, "dirty"), dirtied);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("an untracked concept body is skipped with reason untracked", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithGeneratedBy("Untracked decision", "Never staged or committed.");
			await writeFile(decisionPath(cwd, "untracked"), contents, "utf8");

			const run = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.isTrue(
				envelope.generated.skipped.some((entry) => entry.id === "decisions/untracked" && entry.reason === "untracked"),
			);
			assert.strictEqual(await readDecision(cwd, "untracked"), contents);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("a concept with no generated block is skipped with reason generated-missing", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const run = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.deepStrictEqual(envelope.generated.written, []);
			assert.deepStrictEqual(envelope.generated.unchanged, []);
			assert.deepStrictEqual(envelope.generated.skipped, [{ id: "project", reason: "generated-missing" }]);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("creates the generated block from actors.agent when a committed concept has none (#73)", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const configPath = join(cwd, ".config", "okfit.toml");
			const config = await readFile(configPath, "utf8");
			await writeFile(configPath, `${config}\n[actors]\nagent = "okfit/claude-code"\n`, "utf8");
			await commit(cwd, { message: "configure agent", authoredAt: "2026-09-02T00:00:00+00:00" }, env);

			const run = await withServices(runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);
			assert.deepStrictEqual(envelope.generated.written, ["project"]);
			assert.deepStrictEqual(envelope.generated.skipped, []);

			const project = await readFile(join(cwd, "okf", "project.md"), "utf8");
			const digest = await digestOf(project);
			assert.match(
				project,
				/\ngenerated:\n {2}by: okfit\/claude-code\n {2}at: 2026-09-01T00:00:00Z\nx-okfit-integrity:\n {2}generated:\n {4}body: [\da-f]{16}\n---\n/,
			);
			assert.ok(project.includes(`    body: ${digest}\n`));
			assert.notInclude(project, "body_sha256");
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("a concept whose generated is a flow mapping is skipped with reason generated-unsupported", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithFlowGenerated(
				"Flow decision",
				"generated is a flow mapping; unsupported for write-back.",
			);
			await writeAndCommitDecision(cwd, env, "flow", contents, "2026-09-02T00:00:00+00:00", "add flow decision");

			const run = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);

			assert.isTrue(
				envelope.generated.skipped.some(
					(entry) => entry.id === "decisions/flow" && entry.reason === "generated-unsupported",
				),
			);
			assert.strictEqual(await readDecision(cwd, "flow"), contents);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("inserts at after by when generated has no at key", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithGeneratedBy("Insert decision", "Exercises the insertAfterLastKey path directly.");
			await writeAndCommitDecision(cwd, env, "insert", contents, "2026-09-02T00:00:00+00:00", "add insert decision");

			const run = await withServices(runOkfit(["sync", "--only", "generated"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);

			const digest = await digestOf(contents);
			assert.strictEqual(
				await readDecision(cwd, "insert"),
				stampIntegrity(
					contents.replace(
						"generated:\n  by: human:ada\n",
						"generated:\n  by: human:ada\n  at: 2026-09-02T00:00:00Z\n",
					),
					digest,
				),
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("replaces a plain-scalar at that differs from the derived instant, and reports unchanged once it matches", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithPlainAt(
				"Plain at decision",
				"generated.at is stale and must be replaced.",
				"2020-01-01T00:00:00Z",
			);
			await writeAndCommitDecision(cwd, env, "plain", contents, "2026-09-03T00:00:00+00:00", "add plain-at decision");

			const first = await withServices(runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd, env }));
			assert.strictEqual(first.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(first.stdout).generated.written, ["decisions/plain"]);
			const digest = await digestOf(contents);
			assert.strictEqual(
				await readDecision(cwd, "plain"),
				stampIntegrity(contents.replace("  at: 2020-01-01T00:00:00Z\n", "  at: 2026-09-03T00:00:00Z\n"), digest),
			);

			const second = await withServices(runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd, env }));
			assert.strictEqual(second.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(second.stdout).generated.written, []);
			assert.deepStrictEqual(parseEnvelope(second.stdout).generated.unchanged, ["decisions/plain"]);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("migrates a legacy body_sha256 without touching generated.at, then reports unchanged", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithPlainAt("Legacy decision", "Carries a legacy digest.", "2026-09-05T00:00:00Z");
			const digest = await digestOf(contents);
			const legacy = contents.replace(
				"  at: 2026-09-05T00:00:00Z\n",
				`  at: 2026-09-05T00:00:00Z\n  body_sha256: ${digest}${"0".repeat(48)}\n`,
			);
			await writeAndCommitDecision(cwd, env, "legacy", legacy, "2026-09-05T00:00:00+00:00", "add legacy decision");

			const first = await withServices(runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd, env }));
			assert.strictEqual(first.exitCode, 0);
			const firstEnvelope = parseEnvelope(first.stdout);
			assert.deepStrictEqual(firstEnvelope.generated.migrated, ["decisions/legacy"]);
			assert.deepStrictEqual(firstEnvelope.generated.written, []);
			assert.strictEqual(await readDecision(cwd, "legacy"), stampIntegrity(contents, digest));

			const second = await withServices(runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd, env }));
			const secondEnvelope = parseEnvelope(second.stdout);
			assert.deepStrictEqual(secondEnvelope.generated.migrated, []);
			assert.deepStrictEqual(secondEnvelope.generated.unchanged, ["decisions/legacy"]);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("preserves a quoted at's quote style on replace", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const contents = decisionWithQuotedAt(
				"Quoted at decision",
				"generated.at is single-quoted; the replacement keeps the quote.",
				"2020-01-01T00:00:00Z",
			);
			await writeAndCommitDecision(cwd, env, "quoted", contents, "2026-09-04T00:00:00+00:00", "add quoted-at decision");

			const run = await withServices(runOkfit(["sync", "--only", "generated"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);

			const digest = await digestOf(contents);
			assert.strictEqual(
				await readDecision(cwd, "quoted"),
				stampIntegrity(contents.replace("  at: '2020-01-01T00:00:00Z'\n", "  at: '2026-09-04T00:00:00Z'\n"), digest),
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("index mode writes a directory's index.md only when the rendered bytes differ from disk", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "Exercises the write-only-on-diff property."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);

			const first = await withServices(runOkfit(["sync", "--only", "index", "--format", "json"], { cwd, env }));
			assert.strictEqual(first.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(first.stdout).index.written, ["decisions/index.md"]);

			const second = await withServices(runOkfit(["sync", "--only", "index", "--format", "json"], { cwd, env }));
			assert.strictEqual(second.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(second.stdout).index.written, []);
			// The root index.md is re-confirmed unchanged on every run (its own
			// bytes never changed), not merely the directory whose contents
			// actually differed -- discrepancy from the task brief's own draft,
			// which omitted "index.md" here (see task report).
			assert.deepStrictEqual(parseEnvelope(second.stdout).index.unchanged, ["index.md", "decisions/index.md"]);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("log mode adds one Added item for a newly committed concept and one Updated item for a later body change, newest first", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			// The "Updated" half of this case needs the BODY (post-frontmatter
			// text) to actually change between commits: `Derivation.generatedAt`'s
			// dirty/change detection (`Derivation.body`) compares only that text,
			// never the frontmatter `description` field the task brief's own
			// draft revised here (see task report).
			const original = decisionWithGeneratedBy("Example decision", "First committed body.").replace(
				"# Example decision\n",
				"# Example decision\n\nOriginal body text.\n",
			);
			await writeAndCommitDecision(cwd, env, "example", original, "2026-09-02T00:00:00+00:00", "add example decision");

			const first = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.strictEqual(first.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(first.stdout).log.written, ["log.md"]);
			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-02\n\n* Added Example decision\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n* Added cwd\n",
			);

			const revised = original.replace("Original body text.", "Revised body text, same title.");
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				revised,
				"2026-09-03T00:00:00+00:00",
				"revise example decision body",
			);

			const second = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.strictEqual(second.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(second.stdout).log.written, ["log.md"]);
			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-03\n\n* Updated Example decision\n\n## 2026-09-02\n\n* Added Example decision\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n* Added cwd\n",
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("log mode leaves an existing group's hand-written prose byte-identical when merging a new item for a different date", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "First committed body."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);
			const first = await withServices(runOkfit(["sync", "--only", "log"], { cwd, env }));
			assert.strictEqual(first.exitCode, 0);

			// A hand-written line under the 2026-09-02 group, added directly to
			// log.md (a reserved file, never dirty-checked as a concept).
			const withHandwrittenNote = (await readLog(cwd)).replace(
				"* Added Example decision\n",
				"* Added Example decision\n* A note someone wrote by hand\n",
			);
			await writeFile(join(cwd, "okf", "log.md"), withHandwrittenNote, "utf8");

			await writeAndCommitDecision(
				cwd,
				env,
				"second",
				decisionWithGeneratedBy("Second decision", "Committed on a later date."),
				"2026-09-03T00:00:00+00:00",
				"add second decision",
			);

			const second = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.strictEqual(second.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(second.stdout).log.written, ["log.md"]);

			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-03\n\n* Added Second decision\n\n## 2026-09-02\n\n* Added Example decision\n* A note someone wrote by hand\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n* Added cwd\n",
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("log mode appends into the day okfit init already wrote when the concept lands the same day (#18)", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"same-day",
				decisionWithGeneratedBy("Same Day", "Lands on init's day."),
				"2026-09-01T12:00:00+00:00",
				"add same-day",
			);
			const run = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(run.stdout).log.written, ["log.md"]);
			const log = await readLog(cwd);
			assert.match(log, /## 2026-09-01\n[\s\S]*\* Added Same Day\n/);
			// Idempotent: a second run names nothing new.
			const again = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.deepStrictEqual(parseEnvelope(again.stdout).log.unchanged, ["log.md"]);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--since widens the log window to an older date; a malformed value exits 64", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			// Settle the init-day cwd item first (#18's same-day append: the very
			// first `sync --only log` on any seeded fixture always has something to
			// add for `project.md`'s own day) so the narrow run below is a clean
			// baseline of "nothing new since the newest logged date" -- discrepancy
			// from the task brief's own draft, which asserted `unchanged` on the
			// very first log-mode run (see task report).
			const settle = await withServices(runOkfit(["sync", "--only", "log"], { cwd, env }));
			assert.strictEqual(settle.exitCode, 0);

			await writeAndCommitDecision(
				cwd,
				env,
				"older",
				decisionWithGeneratedBy("Older", "Predates the log."),
				"2026-08-15T00:00:00+00:00",
				"add older",
			);
			const narrow = await withServices(runOkfit(["sync", "--only", "log", "--format", "json"], { cwd, env }));
			assert.deepStrictEqual(parseEnvelope(narrow.stdout).log.unchanged, ["log.md"]);

			const wide = await withServices(
				runOkfit(["sync", "--only", "log", "--since", "2026-08-01", "--format", "json"], { cwd, env }),
			);
			assert.strictEqual(wide.exitCode, 0);
			assert.deepStrictEqual(parseEnvelope(wide.stdout).log.written, ["log.md"]);
			assert.match(await readLog(cwd), /## 2026-08-15\n\n\* Added Older\n/);

			const bad = await withServices(runOkfit(["sync", "--since", "yesterday"], { cwd, env }));
			assert.strictEqual(bad.exitCode, 64);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("refuses an impossible --since calendar date, exit 64, and keeps a real one (#513)", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			// A shape-only check let these through, and log mode then compares them as strings: 2026-13-45 sorts
			// after every 2026 day and 2026-02-30 reads as 2026-03-01, with no error.
			for (const since of ["2026-13-45", "2026-02-30", "2026-00-10", "2026-04-31"]) {
				const run = await withServices(runOkfit(["sync", "--since", since, "--dry-run"], { cwd, env }));
				assert.strictEqual(run.exitCode, 64, `${since}: ${run.stderr}`);
				assert.include(run.stderr, `Invalid value for flag --since: "${since}"`);
				assert.include(run.stderr, "Expected a calendar date (YYYY-MM-DD)");
			}
			// control: a real calendar date, a leap day included, still runs
			for (const since of ["2026-08-01", "2024-02-29"]) {
				const run = await withServices(runOkfit(["sync", "--since", since, "--dry-run"], { cwd, env }));
				assert.strictEqual(run.exitCode, 0, `${since}: ${run.stderr}`);
			}
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("exits 3 outside a git repository", async () => {
		const sandbox = await makeSandbox("okfit-sync-nogit-");
		try {
			const env = baseEnv(sandbox.env);
			const init = await withServices(
				runOkfit(["init"], { cwd: sandbox.cwd, env: { ...env, OKFIT_NOW: "2026-09-01T00:00:00.000Z" } }),
			);
			assert.strictEqual(init.exitCode, 0);
			// No `initRepo` call: `sandbox.cwd` has no `.git` at all.

			const run = await withServices(runOkfit(["sync"], { cwd: sandbox.cwd, env }));
			assert.strictEqual(run.exitCode, 3);
			assert.isTrue(run.stderr.includes("error: NotARepositoryError: not a git repository:"));
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("exits 64 on an unknown --only mode", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const run = await withServices(runOkfit(["sync", "--only", "bogus"], { cwd, env }));
			// bin-version.e2e.test.ts's own "an unknown flag exits 64" precedent
			// asserts only the exit code -- neither the exact ShowHelp wording
			// nor its stderr shape is pinned anywhere else in this codebase.
			assert.strictEqual(run.exitCode, 64);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--format json prints the SyncEnvelope with three per-mode blocks", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			// Zero new commits since `okfit init`, and init now writes the same
			// `# Log` title sync would (issue #30); generated/index still drift
			// nothing, but log mode now finds the init commit's own `project.md`
			// (title "cwd") unnamed in its same-day group (issue #18) and adds it.
			const run = await withServices(runOkfit(["sync", "--dry-run", "--format", "json"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0);
			const { okfit_version: reportedVersion, engine_version: engineVersion, ...envelope } = parseEnvelope(run.stdout);
			assert.match(String(reportedVersion), /^\d+\.\d+\.\d+/);
			assert.match(String(engineVersion), /^\d+\.\d+\.\d+/);

			assert.deepStrictEqual(withoutSetKeys(envelope), {
				schema: 1,
				distribution: null,
				root: "okf",
				dry_run: true,
				exit_code: 0,
				generated: {
					selected: true,
					written: [],
					unchanged: [],
					migrated: [],
					skipped: [{ id: "project", reason: "generated-missing" }],
				},
				index: { selected: true, written: [], unchanged: ["index.md"], migrated: [], skipped: [] },
				log: { selected: true, written: ["log.md"], unchanged: [], migrated: [], skipped: [] },
			});

			// --dry-run: the file on disk is untouched, still the init scaffold.
			assert.strictEqual(
				await readLog(cwd),
				"# Log\n\n## 2026-09-01\n\n* Initialized the bundle with the software-project profile\n",
			);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--staged stamps a staged new concept with OKFIT_NOW and carries its own log entry in the same commit (#140, #295)", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeFile(decisionPath(cwd, "staged"), decisionWithGeneratedBy("Staged", "Stamped pre-commit."), "utf8");
			await stage(cwd, ["okf/decisions/staged.md"], env);

			const run = await withServices(
				runOkfit(["sync", "--staged", "--format", "json"], {
					cwd,
					env: { ...env, OKFIT_NOW: "2026-09-16T10:00:00.500Z" },
				}),
			);
			assert.strictEqual(run.exitCode, 0);
			const envelope = parseEnvelope(run.stdout);
			assert.deepStrictEqual(envelope.generated.written, ["decisions/staged"]);
			assert.deepStrictEqual(envelope.log.written, ["log.md"]);
			const text = await readDecision(cwd, "staged");
			assert.match(
				text,
				/\n {2}at: 2026-09-16T10:00:00Z\nstatus: draft\nx-okfit-integrity:\n {2}generated:\n {4}body: [0-9a-f]{16}\n/,
			);

			// Prove `--staged` re-added the stamp itself, BEFORE `commit()` runs
			// its own unconditional `git add -A` -- otherwise this test would
			// pass even if `sync --staged`'s re-add step were deleted (#140
			// finding 1). "A " (staged-added, no unstaged changes) is what a
			// re-add produces; a missing re-add would leave "AM" (staged, then
			// modified on disk) once the handler rewrote the file.
			assert.strictEqual(await stagedStatus(cwd, "okf/decisions/staged.md", env), "A ");
			assert.strictEqual(await stagedContents(cwd, "okf/decisions/staged.md", env), text);
			const log = await readFile(join(cwd, "okf", "log.md"), "utf8");
			assert.include(log, "## 2026-09-16\n\n* Added Staged\n");
			assert.strictEqual(await stagedContents(cwd, "okf/log.md", env), log);

			await commit(cwd, { message: "add staged", authoredAt: "2026-09-16T10:00:05+00:00" }, env);
			// One commit, and a later plain sync finds nothing to restamp or log.
			const after = await withServices(runOkfit(["sync", "--dry-run", "--format", "json"], { cwd, env }));
			const afterEnvelope = parseEnvelope(after.stdout);
			assert.ok(afterEnvelope.generated.unchanged.includes("decisions/staged"));
			assert.deepStrictEqual(afterEnvelope.log.written, []);

			// `--only log` narrows `--staged` rather than being a usage error.
			const narrowed = await withServices(
				runOkfit(["sync", "--staged", "--only", "log", "--format", "json"], { cwd, env }),
			);
			assert.strictEqual(narrowed.exitCode, 0);
			assert.strictEqual(parseEnvelope(narrowed.stdout).generated.selected, false);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--staged renders index.md from the git index: an untracked concept is left out (#142)", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeFile(decisionPath(cwd, "draft"), decisionWithGeneratedBy("Untracked draft", "Never added."), "utf8");
			await writeFile(decisionPath(cwd, "staged"), decisionWithGeneratedBy("Staged one", "Going in."), "utf8");
			await stage(cwd, ["okf/decisions/staged.md"], env);

			const run = await withServices(
				runOkfit(["sync", "--staged", "--only", "index", "--format", "json"], {
					cwd,
					env: { ...env, OKFIT_NOW: "2026-09-16T10:00:00.500Z" },
				}),
			);
			assert.strictEqual(run.exitCode, 0);
			const decisionsIndex = await stagedContents(cwd, "okf/decisions/index.md", env);
			assert.include(decisionsIndex, "Staged one");
			assert.notInclude(decisionsIndex, "Untracked draft");

			// The on-disk index is the staged one, so a second staged dry run has nothing to write.
			const again = await withServices(
				runOkfit(["sync", "--staged", "--only", "index", "--dry-run", "--format", "json"], {
					cwd,
					env: { ...env, OKFIT_NOW: "2026-09-16T10:00:00.500Z" },
				}),
			);
			assert.deepStrictEqual(parseEnvelope(again.stdout).index.written, []);
		} finally {
			await removeSandbox(sandbox);
		}
	});
});

const SURFACE = [
	"---",
	"type: Surface",
	"title: Docs",
	"description: The docs site.",
	"x-okfit-kind: site",
	"x-okfit-audience: users",
	"resource: ../README.md",
	"---",
	"",
	"# Docs",
	"",
].join("\n");
const SOURCE = ["---", "type: Module", "title: X", "description: Module X.", "---", "", "# X", "", "Body.", ""].join(
	"\n",
);
const PUBLICATION = [
	"---",
	"type: Publication",
	"title: PR",
	"description: The page.",
	"resource: ../README.md",
	"x-okfit-surface: ../surfaces/docs.md",
	"x-okfit-renders:",
	"  - path: ../modules/x.md",
	"---",
	"",
	"Notes.",
	"",
].join("\n");

const seededPublication = async () => {
	const ctx = await seeded();
	const okf = join(ctx.cwd, "okf");
	await mkdir(join(okf, "surfaces"), { recursive: true });
	await mkdir(join(okf, "publications"), { recursive: true });
	await mkdir(join(okf, "modules"), { recursive: true });
	await writeFile(join(ctx.cwd, "README.md"), "# page\n", "utf8");
	await writeFile(join(okf, "surfaces", "docs.md"), SURFACE, "utf8");
	await writeFile(join(okf, "modules", "x.md"), SOURCE, "utf8");
	await writeFile(join(okf, "publications", "pr.md"), PUBLICATION, "utf8");
	return { ...ctx, pubPath: join(okf, "publications", "pr.md") };
};

const driftCount = async (cwd: string, env: Record<string, string>): Promise<number> => {
	const run = await withServices(runOkfit(["validate", "--format", "json"], { cwd, env }));
	const envelope = JSON.parse(run.stdout) as { readonly diagnostics: ReadonlyArray<{ readonly code: string }> };
	return envelope.diagnostics.filter((d) => d.code === "software-project/publication-drift").length;
};

/** Append the canonical `x-okfit-integrity.generated.body` block as the last frontmatter key. */
const stampIntegrity = (text: string, digest: string): string =>
	text.replace("\n---\n", `\nx-okfit-integrity:\n  generated:\n    body: ${digest}\n---\n`);

describe("okfit sync an unreadable index.md (#512)", () => {
	it("leaves an unclosed root index.md untouched and says why", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			const unclosed = '---\nokf_version: "0.3"\ntitle: x\n\n# Project\n';
			await writeFile(join(cwd, "okf", "index.md"), unclosed, "utf8");
			await commit(cwd, { message: "unclosed index", authoredAt: "2026-09-02T00:00:00+00:00" }, env);
			const run = await withServices(runOkfit(["sync"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.include(run.stdout, "skipped index.md: could not be read");
			assert.strictEqual(await readIndex(cwd, "index.md"), unclosed);
		} finally {
			await removeSandbox(sandbox);
		}
	});
});

describe("okfit sync line endings (#505)", () => {
	const toCrlf = async (path: string): Promise<void> => {
		const text = await readFile(path, "utf8");
		await writeFile(path, text.replace(/\r?\n/g, "\r\n"), "utf8");
	};
	const bareLf = /(?<!\r)\n/;

	it("a CRLF index.md and log.md stay CRLF through okfit sync", async () => {
		const { sandbox, cwd, env } = await seeded();
		try {
			await writeAndCommitDecision(
				cwd,
				env,
				"example",
				decisionWithGeneratedBy("Example decision", "The first decision."),
				"2026-09-02T00:00:00+00:00",
				"add example decision",
			);
			const first = await withServices(runOkfit(["sync"], { cwd, env }));
			assert.strictEqual(first.exitCode, 0, first.stderr);
			await commit(cwd, { message: "sync", authoredAt: "2026-09-02T01:00:00+00:00" }, env);

			const crlfFiles = ["index.md", "decisions/index.md", "log.md"];
			for (const name of crlfFiles) await toCrlf(join(cwd, "okf", name));
			await commit(cwd, { message: "crlf", authoredAt: "2026-09-02T02:00:00+00:00" }, env);

			// Endings alone are not a change.
			const untouched = await withServices(runOkfit(["sync"], { cwd, env }));
			assert.strictEqual(untouched.exitCode, 0, untouched.stderr);
			for (const name of crlfFiles) assert.isFalse(bareLf.test(await readIndex(cwd, name)), name);

			await writeAndCommitDecision(
				cwd,
				env,
				"second",
				decisionWithGeneratedBy("Second decision", "The second decision."),
				"2026-09-03T00:00:00+00:00",
				"add second decision",
			);
			const run = await withServices(runOkfit(["sync"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0, run.stderr);
			for (const name of crlfFiles) assert.isFalse(bareLf.test(await readIndex(cwd, name)), `${name} has a bare LF`);
			assert.include(await readLog(cwd), "* Added Second decision\r\n");
			assert.include(await readIndex(cwd, "decisions/index.md"), "[Second decision](second.md)");

			const again = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
			const envelope = parseEnvelope(again.stdout);
			assert.deepStrictEqual(envelope.index.written, []);
			assert.deepStrictEqual(envelope.log.written, []);
		} finally {
			await removeSandbox(sandbox);
		}
	});
});

/**
 * A dangling link whose text leads back to itself (`missing` is absent), at a concept path. A walk that followed the text to
 * find where the link leads once never returned, so the command never exited. The load drops the link, so `sync` returns
 * without it: it is no concept, listed nowhere, and the link is left as it was.
 */
describe("okfit sync over a dangling link whose text leads back to itself", () => {
	for (const [name, text] of [
		["alias", "missing/../alias"],
		["grow", "missing/../grow/x"],
	] as const) {
		it(`returns for ${name} -> ${text}: exit 0, the link is no concept and is left alone`, async () => {
			const { sandbox, cwd, env } = await seeded();
			try {
				await writeFile(decisionPath(cwd, "a"), decisionWithGeneratedBy("A", "A decision."), "utf8");
				const linkPath = decisionPath(cwd, name);
				symlinkSync(text, linkPath);
				const run = await withServices(runOkfit(["sync", "--format", "json"], { cwd, env }));
				assert.strictEqual(run.exitCode, 0, run.stderr);
				const envelope = JSON.parse(run.stdout) as { bundles: Array<{ concepts: number }> };
				assert.deepStrictEqual(
					envelope.bundles.map((entry) => entry.concepts),
					[2],
				);
				assert.notInclude(run.stdout, `decisions/${name}`);
				assert.isTrue(lstatSync(linkPath).isSymbolicLink());
				assert.strictEqual(readlinkSync(linkPath), text);
			} finally {
				await removeSandbox(sandbox);
			}
		}, 60_000);
	}
});

describe("okfit sync --publication", () => {
	it("restamps one Publication, after which validate reports no drift", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			assert.strictEqual(await driftCount(cwd, env), 1);
			const run = await withServices(runOkfit(["sync", "--publication", "publications/pr"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.match(await readFile(pubPath, "utf8"), / body: [0-9a-f]{16}/);
			assert.strictEqual(await driftCount(cwd, env), 0);
			const json = await withServices(
				runOkfit(["sync", "--publication", "publications/pr", "--format", "json"], { cwd, env }),
			);
			assert.strictEqual(json.exitCode, 0);
			const parsed = JSON.parse(json.stdout) as {
				readonly publication: { readonly id: string; readonly written: boolean };
			};
			assert.strictEqual(parsed.publication.id, "publications/pr");
			assert.strictEqual(parsed.publication.written, false);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("exits 64 for a Publication that is a link, in the bundle or out of it, and writes nothing (#534)", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const outside = join(cwd, "outside-pub.md");
			await writeFile(outside, PUBLICATION, "utf8");
			symlinkSync("pr.md", join(cwd, "okf", "publications", "alias.md"));
			symlinkSync(outside, join(cwd, "okf", "publications", "out.md"));
			const alias = await withServices(runOkfit(["sync", "--publication", "publications/alias"], { cwd, env }));
			assert.strictEqual(alias.exitCode, 64, alias.stderr);
			assert.match(alias.stderr, /"publications\/alias" is, or sits under, a symbolic link, so okfit never writes/);
			const out = await withServices(runOkfit(["sync", "--publication", "publications/out"], { cwd, env }));
			assert.strictEqual(out.exitCode, 64, out.stderr);
			assert.match(out.stderr, /"publications\/out" is, or sits under, a symbolic link that leaves the bundle/);
			assert.strictEqual(await readFile(outside, "utf8"), PUBLICATION);
			assert.strictEqual(await readFile(pubPath, "utf8"), PUBLICATION);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("exits 64 for a malformed renders list (UnsupportedFrontmatterError), writing nothing", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const malformed = PUBLICATION.replace(
				"x-okfit-renders:\n  - path: ../modules/x.md",
				"x-okfit-renders: not-a-list",
			);
			assert.notStrictEqual(malformed, PUBLICATION);
			await writeFile(pubPath, malformed, "utf8");
			const run = await withServices(runOkfit(["sync", "--publication", "publications/pr"], { cwd, env }));
			assert.strictEqual(run.exitCode, 64, run.stderr);
			assert.match(run.stderr, /x-okfit-renders/);
			assert.strictEqual(await readFile(pubPath, "utf8"), malformed);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("reports written: true in JSON and the human restamp lines, dry run and real", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const dryJson = await withServices(
				runOkfit(["sync", "--publication", "publications/pr", "--dry-run", "--format", "json"], { cwd, env }),
			);
			assert.strictEqual(dryJson.exitCode, 0, dryJson.stderr);
			const dry = JSON.parse(dryJson.stdout) as {
				readonly dry_run: boolean;
				readonly publication: { readonly written: boolean };
			};
			assert.strictEqual(dry.dry_run, true);
			assert.strictEqual(dry.publication.written, true);
			assert.strictEqual(await readFile(pubPath, "utf8"), PUBLICATION);

			const dryHuman = await withServices(
				runOkfit(["sync", "--publication", "publications/pr", "--dry-run"], { cwd, env }),
			);
			assert.match(dryHuman.stdout, /would restamp publications\/pr \(dry run, nothing written\)/);

			const real = await withServices(runOkfit(["sync", "--publication", "publications/pr"], { cwd, env }));
			assert.strictEqual(real.exitCode, 0, real.stderr);
			assert.match(real.stdout, /restamped publications\/pr/);
			assert.notMatch(real.stdout, /would restamp/);

			const again = await withServices(runOkfit(["sync", "--publication", "publications/pr"], { cwd, env }));
			assert.match(again.stdout, /unchanged publications\/pr/);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("--dry-run writes nothing", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const run = await withServices(runOkfit(["sync", "--publication", "publications/pr", "--dry-run"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.strictEqual(await readFile(pubPath, "utf8"), PUBLICATION);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("exits 64 for a non-Publication, an unknown id, and flag conflicts, writing nothing", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const notPub = await withServices(runOkfit(["sync", "--publication", "modules/x"], { cwd, env }));
			assert.strictEqual(notPub.exitCode, 64);
			assert.match(notPub.stderr, /okfit query list --type Publication/);
			const missing = await withServices(runOkfit(["sync", "--publication", "publications/missing"], { cwd, env }));
			assert.strictEqual(missing.exitCode, 64);
			assert.match(missing.stderr, /okfit query list --type Publication/);
			for (const extra of [["--only", "index"], ["--staged"], ["--since", "2026-09-01"]]) {
				const run = await withServices(runOkfit(["sync", "--publication", "publications/pr", ...extra], { cwd, env }));
				assert.strictEqual(run.exitCode, 64, `${extra.join(" ")}: ${run.stderr}`);
			}
			assert.strictEqual(await readFile(pubPath, "utf8"), PUBLICATION);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("plain sync never restamps a stale Publication", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const run = await withServices(runOkfit(["sync"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.strictEqual(await readFile(pubPath, "utf8"), PUBLICATION);
			assert.strictEqual(await driftCount(cwd, env), 1);
		} finally {
			await removeSandbox(sandbox);
		}
	});

	it("plain sync leaves a committed Publication's renders digests byte-identical while drift persists", async () => {
		const { sandbox, cwd, env, pubPath } = await seededPublication();
		try {
			const configPath = join(cwd, ".config", "okfit.toml");
			const config = await readFile(configPath, "utf8");
			await writeFile(configPath, `${config}\n[actors]\nagent = "okfit/claude-code"\n`, "utf8");
			await withServices(runOkfit(["sync", "--publication", "publications/pr"], { cwd, env }));
			await commit(cwd, { message: "add publication", authoredAt: "2026-09-02T00:00:00+00:00" }, env);
			// Only the `x-okfit-renders:` block: the Publication's own `x-okfit-integrity.generated.body` is also `    body:`.
			const rendersOf = (text: string) => {
				const lines = text.split("\n");
				const start = lines.indexOf("x-okfit-renders:");
				const tail = lines.slice(start + 1);
				const length = tail.findIndex((l) => !l.startsWith(" "));
				return [lines[start], ...tail.slice(0, length === -1 ? tail.length : length)];
			};
			const stamped = rendersOf(await readFile(pubPath, "utf8"));
			assert.isTrue(stamped.some((l) => l.includes("body:")));

			// A source change (drift) and a Publication body edit, both committed.
			await writeFile(join(cwd, "okf", "modules", "x.md"), SOURCE.replace("Body.", "Changed body."), "utf8");
			const before = await readFile(pubPath, "utf8");
			await writeFile(pubPath, before.replace("Notes.", "Edited notes."), "utf8");
			await commit(cwd, { message: "change source", authoredAt: "2026-09-03T00:00:00+00:00" }, env);
			assert.strictEqual(await driftCount(cwd, env), 1);

			const run = await withServices(runOkfit(["sync"], { cwd, env }));
			assert.strictEqual(run.exitCode, 0, run.stderr);
			const after = await readFile(pubPath, "utf8");
			assert.deepStrictEqual(rendersOf(after), stamped);
			assert.include(after, "Edited notes.");
			assert.strictEqual(await driftCount(cwd, env), 1);
		} finally {
			await removeSandbox(sandbox);
		}
	});
	it("sync reports a held future stamp as skipped on the run that holds it, and re-stamps a stamp that holds nothing (#509)", async () => {
		const heldText = (body: string, digest: string, verifiedAt: string): string =>
			[
				"---",
				"type: Decision",
				"title: Held",
				"description: A future stamp.",
				"generated:",
				"  by: human:ada",
				"  at: 2030-01-01T00:00:00Z",
				"verified:",
				"  - by: human:ada",
				`    at: ${verifiedAt}`,
				"status: draft",
				"x-okfit-integrity:",
				"  generated:",
				`    body: ${digest}`,
				"---",
				"",
				body,
				"",
			].join("\n");
		const arrange = async (verifiedAt: string) => {
			const seed = await seeded();
			const initial = heldText("# Held", "0000000000000000", verifiedAt);
			const digest = await digestOf(initial);
			await writeAndCommitDecision(
				seed.cwd,
				seed.env,
				"held",
				heldText("# Held", digest, verifiedAt),
				"2026-09-02T00:00:00+00:00",
				"add held",
			);
			await writeAndCommitDecision(
				seed.cwd,
				seed.env,
				"held",
				heldText("# Held, changed", digest, verifiedAt),
				"2026-09-05T00:00:00+00:00",
				"change held",
			);
			return seed;
		};
		const env = (base: Record<string, string>) => ({ ...base, OKFIT_NOW: "2026-09-10T00:00:00Z" });

		const held = await arrange("2029-06-01T00:00:00Z");
		try {
			const run = await withServices(
				runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd: held.cwd, env: env(held.env) }),
			);
			assert.strictEqual(run.exitCode, 0, run.stderr);
			const generated = parseEnvelope(run.stdout).generated as unknown as {
				readonly written: ReadonlyArray<string>;
				readonly skipped: ReadonlyArray<Record<string, unknown>>;
			};
			assert.include(generated.written, "decisions/held");
			assert.deepStrictEqual(
				generated.skipped.filter((entry) => entry.id === "decisions/held"),
				[
					{
						id: "decisions/held",
						reason: "verified-after-now",
						generated_at: "2030-01-01T00:00:00Z",
						verified_at: "2029-06-01T00:00:00Z",
					},
				],
			);
		} finally {
			await removeSandbox(held.sandbox);
		}

		const humanHeld = await arrange("2029-06-01T00:00:00Z");
		try {
			const run = await withServices(
				runOkfit(["sync", "--only", "generated"], { cwd: humanHeld.cwd, env: env(humanHeld.env) }),
			);
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.include(run.stdout, "  wrote decisions/held");
			assert.include(
				run.stdout,
				"  skipped decisions/held: generated.at 2030-01-01T00:00:00Z is later than now, but re-stamping it",
			);
		} finally {
			await removeSandbox(humanHeld.sandbox);
		}

		// Control: the verification is before now, so nothing is held and the stamp moves to now.
		const control = await arrange("2026-09-07T00:00:00Z");
		try {
			const run = await withServices(
				runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd: control.cwd, env: env(control.env) }),
			);
			assert.strictEqual(run.exitCode, 0, run.stderr);
			const generated = parseEnvelope(run.stdout).generated;
			assert.include(generated.written, "decisions/held");
			assert.deepStrictEqual(
				generated.skipped.filter((entry) => entry.id === "decisions/held"),
				[],
			);
			assert.include(await readDecision(control.cwd, "held"), "  at: 2026-09-10T00:00:00Z\n");
		} finally {
			await removeSandbox(control.sandbox);
		}
	});
	it("sync warns once on stderr when stamps are ahead of the clock, and keeps acting (#509)", async () => {
		const futureText = (title: string, body: string, digest: string): string =>
			[
				"---",
				"type: Decision",
				`title: ${title}`,
				`description: ${title}.`,
				"generated:",
				"  by: human:ada",
				"  at: 2030-01-01T00:00:00Z",
				"status: draft",
				"x-okfit-integrity:",
				"  generated:",
				`    body: ${digest}`,
				"---",
				"",
				body,
				"",
			].join("\n");
		const arrange = async () => {
			const seed = await seeded();
			for (const name of ["one", "two"]) {
				const digest = await digestOf(futureText(name, `# ${name}`, "0000000000000000"));
				await writeAndCommitDecision(
					seed.cwd,
					seed.env,
					name,
					futureText(name, `# ${name}`, digest),
					"2026-09-02T00:00:00+00:00",
					`add ${name}`,
				);
			}
			return seed;
		};
		const env = (base: Record<string, string>) => ({ ...base, OKFIT_NOW: "2026-09-10T00:00:00Z" });
		const expected =
			"warning: 2 concept(s) carry a generated.at or commit date more than 5 minutes later than now (2026-09-10T00:00:00Z; the latest is 2030-01-01T00:00:00Z), so this machine's clock may be behind; when sync writes such a concept it re-stamps it to now, or lists it as skipped when re-stamping would make a verification count";

		const human = await arrange();
		try {
			const run = await withServices(
				runOkfit(["sync", "--only", "generated"], { cwd: human.cwd, env: env(human.env) }),
			);
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.deepStrictEqual(
				run.stderr.split("\n").filter((line) => line.startsWith("warning:")),
				[expected],
			);
			assert.include(run.stdout, "  wrote decisions/one");
			assert.include(run.stdout, "  wrote decisions/two");
			assert.include(await readDecision(human.cwd, "one"), "  at: 2026-09-10T00:00:00Z\n");
			assert.include(await readDecision(human.cwd, "two"), "  at: 2026-09-10T00:00:00Z\n");
			// Control: the stamps are repaired, so a second run is quiet.
			const again = await withServices(
				runOkfit(["sync", "--only", "generated"], { cwd: human.cwd, env: env(human.env) }),
			);
			assert.strictEqual(again.exitCode, 0, again.stderr);
			assert.notInclude(again.stderr, "warning:");
		} finally {
			await removeSandbox(human.sandbox);
		}

		const json = await arrange();
		try {
			const run = await withServices(
				runOkfit(["sync", "--only", "generated", "--format", "json"], { cwd: json.cwd, env: env(json.env) }),
			);
			assert.strictEqual(run.exitCode, 0, run.stderr);
			assert.strictEqual(run.stderr, "");
			const envelope = parseEnvelope(run.stdout) as unknown as {
				readonly clock_behind: {
					readonly now: string;
					readonly latest: string;
					readonly concepts: ReadonlyArray<string>;
				};
			};
			assert.deepStrictEqual(envelope.clock_behind, {
				now: "2026-09-10T00:00:00Z",
				latest: "2030-01-01T00:00:00Z",
				concepts: ["decisions/one", "decisions/two"],
			});
		} finally {
			await removeSandbox(json.sandbox);
		}
	});
});
