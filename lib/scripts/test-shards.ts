/**
 * Which CI shard runs which test file, balanced by measured time.
 *
 * @remarks
 * Vitest's own `--shard` splits the files into equal counts by a hash of their path, and a few dozen files take most
 * of the time, so its shards differ by a factor of three. {@link assignShards} gives each file, slowest first, to the
 * shard with the least time so far. `lib/scripts/test-sequencer.ts` wires it into Vitest.
 *
 * A time only balances: a wrong, missing or stale one costs time and never drops or repeats a test, because every
 * file handed in is given to exactly one shard.
 */

/**
 * The seconds of each test file that takes 20 or more, rounded, as measured on CI on 2026-12-23. Repo-relative;
 * `packages/plugin/__test__/testShards.test.ts` fails when one no longer exists. `bundles-add`, `bundles-boundary`,
 * `bundles-failures` and `bundles-mount` are not measured there yet: they share the 366 seconds CI took for the one
 * file they were split from, in proportion to their tests' local times.
 */
export const FILE_SECONDS: Readonly<Record<string, number>> = {
	"packages/cli/__test__/e2e/validate.e2e.test.ts": 279,
	"packages/cli/__test__/e2e/sync.e2e.test.ts": 252,
	"packages/engine/__test__/submit/resolveFailedMove.int.test.ts": 243,
	"packages/cli/__test__/e2e/verify.e2e.test.ts": 220,
	"packages/engine/__test__/settle/runCrash.int.test.ts": 212,
	"packages/engine/__test__/submit/resolveReplacedCommit.int.test.ts": 190,
	"packages/cli/__test__/e2e/pty.e2e.test.ts": 182,
	"packages/engine/__test__/submit/resolveOtherBranch.int.test.ts": 175,
	"packages/engine/__test__/settle/runAdopt.int.test.ts": 168,
	"packages/cli/__test__/e2e/checkout-escape.e2e.test.ts": 167,
	"packages/cli/__test__/e2e/new.e2e.test.ts": 154,
	"packages/cli/__test__/e2e/trust.e2e.test.ts": 143,
	"packages/cli/__test__/e2e/init.e2e.test.ts": 127,
	"packages/engine/__test__/submit/resolveUpdate.int.test.ts": 126,
	"packages/engine/__test__/submit/resolveOlderCommit.int.test.ts": 124,
	"packages/cli/__test__/e2e/validate-set.e2e.test.ts": 122,
	"packages/engine/__test__/submit/resolveUserCommits.int.test.ts": 116,
	"packages/engine/__test__/settle/runRulings.int.test.ts": 115,
	"packages/cli/__test__/e2e/bundles-add.e2e.test.ts": 105,
	"packages/cli/__test__/e2e/bundles-mount.e2e.test.ts": 101,
	"packages/engine/__test__/settle/checkout.int.test.ts": 92,
	"packages/engine/__test__/settle/runStopped.int.test.ts": 87,
	"packages/cli/__test__/e2e/bundles-failures.e2e.test.ts": 84,
	"packages/cli/__test__/e2e/query.e2e.test.ts": 80,
	"packages/engine/__test__/settle/run.int.test.ts": 80,
	"packages/engine/__test__/settle/runOrphan.int.test.ts": 77,
	"packages/cli/__test__/e2e/bundles-boundary.e2e.test.ts": 76,
	"packages/cli/__test__/e2e/local-hostile-keys.e2e.test.ts": 75,
	"packages/engine/__test__/settle/runTrust.int.test.ts": 70,
	"packages/engine/__test__/submit/settleStep.int.test.ts": 69,
	"packages/cli/__test__/e2e/read-set.e2e.test.ts": 66,
	"packages/cli/__test__/e2e/no-bundles.e2e.test.ts": 59,
	"packages/engine/__test__/submit/run.int.test.ts": 59,
	"packages/cli/__test__/e2e/set-scenario.e2e.test.ts": 53,
	"packages/engine/__test__/mounts/plumbingUntrusted.int.test.ts": 51,
	"packages/engine/__test__/settle/rebuildShape.int.test.ts": 51,
	"packages/engine/__test__/settle/runRejections.int.test.ts": 51,
	"packages/cli/__test__/e2e/single-bundle-output.e2e.test.ts": 50,
	"packages/cli/__test__/e2e/write-set.e2e.test.ts": 49,
	"packages/cli/__test__/e2e/verify-set.e2e.test.ts": 48,
	"packages/cli/__test__/e2e/telemetry.e2e.test.ts": 44,
	"packages/engine/__test__/mounts/plumbingGuards.int.test.ts": 43,
	"packages/cli/__test__/e2e/sync-set.e2e.test.ts": 42,
	"packages/engine/__test__/settle/rebuildGuards.int.test.ts": 42,
	"packages/cli/__test__/e2e/bundles-settle.e2e.test.ts": 41,
	"packages/cli/__test__/e2e/set-findings.e2e.test.ts": 41,
	"packages/engine/__test__/submit/boundary.int.test.ts": 41,
	"packages/engine/__test__/submit/leftoverTrees.int.test.ts": 39,
	"packages/mcp/__test__/e2e/telemetry.e2e.test.ts": 38,
	"packages/engine/__test__/settle/runDrop.int.test.ts": 37,
	"packages/cli/__test__/e2e/context.e2e.test.ts": 34,
	"packages/engine/__test__/mounts/plumbing.int.test.ts": 34,
	"packages/lsp/__test__/e2e/telemetry.e2e.test.ts": 34,
	"packages/cli/__test__/e2e/mv.e2e.test.ts": 31,
	"packages/engine/__test__/submit/runUntrusted.int.test.ts": 29,
	"packages/engine/__test__/settle/runLeftoverTree.int.test.ts": 26,
	"packages/engine/__test__/mounts/plumbingLeftover.int.test.ts": 25,
	"packages/engine/__test__/settle/rebuildUntrusted.int.test.ts": 25,
	"packages/engine/__test__/submit/reuse.int.test.ts": 22,
	"packages/cli/__test__/e2e/profile-path.e2e.test.ts": 21,
	"packages/cli/__test__/e2e/stale.e2e.test.ts": 21,
	"packages/engine/__test__/settle/rebuild.int.test.ts": 21,
	"packages/cli/__test__/e2e/lint.e2e.test.ts": 20,
	"plugin/__test__/guard/trust-hostile.test.ts": 20,
};

/** The seconds a file that is not in {@link FILE_SECONDS} counts for: about the mean of the rest. */
export const DEFAULT_SECONDS = 1;

/** One thing Vitest runs: a file, under a project and a pool. */
export interface ShardFile {
	readonly project: string;
	/** Repo-relative, with forward slashes. */
	readonly path: string;
	readonly pool: string;
}

/** The seconds `path` counts for. */
export const secondsOf = (path: string, table: Readonly<Record<string, number>> = FILE_SECONDS): number =>
	(Object.hasOwn(table, path) ? table[path] : undefined) ?? DEFAULT_SECONDS;

/** By UTF-16 code unit, which, unlike `localeCompare`, is the same on every machine. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `files` split into `count` shards, each shard slowest first.
 *
 * @remarks
 * Files of equal time are taken by path, project and pool, and shards of equal load by the lowest index, so the
 * result depends on the set of files and not on the order it came in.
 */
export const assignShards = <A>(
	files: ReadonlyArray<A>,
	count: number,
	identify: (file: A) => ShardFile,
	table: Readonly<Record<string, number>> = FILE_SECONDS,
): Array<Array<A>> => {
	const shards = Array.from({ length: count }, () => ({ seconds: 0, files: [] as Array<A> }));
	const ordered = files
		.map((file) => {
			const each = identify(file);
			return { file, ...each, seconds: secondsOf(each.path, table) };
		})
		.sort(
			(a, b) =>
				b.seconds - a.seconds || compare(a.path, b.path) || compare(a.project, b.project) || compare(a.pool, b.pool),
		);
	for (const { file, seconds } of ordered) {
		const least = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best));
		least.seconds += seconds;
		least.files.push(file);
	}
	return shards.map((shard) => shard.files);
};
