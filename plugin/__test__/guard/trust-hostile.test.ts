import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_ASSIGNING_WORD, trustDenyReason, trustFinding } from "../../src/guard/trust.js";
import { ensureHookBundles } from "./build-bundle.js";

// Hostile input: a regexp that backtracks quadratically cannot be interrupted by the guard's deadline (it is only
// checked between segments), and a hook that outlasts its 10 s timeout lets the host run the call unchecked. So each
// shape of a long word has to be read in linear time. That is asserted by growth, never by a fixed wall-clock bound: the
// same shape at four times the size must take no more than a small multiple of the time (linear work takes four times as
// long, quadratic work sixteen), so a slow machine moves both sizes together. The time is the thread's own CPU time, so
// waiting for a core on a busy machine is not counted. Load can still slow one size alone (a shared cache, a slower core),
// so a ratio over the bound is measured again before it fails: noise goes away, while the growth of the old backtracking
// regexp and the old per-word slice does not.

/** The smaller of the two sizes of a shape; the larger is four times it (~160 KB, the size that once held the hook past its timeout). */
const SMALL = 40_000;
const FACTOR = 4;
const LARGE = SMALL * FACTOR;
/** Linear work grows by `FACTOR`, quadratic work by `FACTOR` squared (16): the bound sits between, far from both. */
const GROWTH_BOUND = 10;
/** A run this short is dominated by the clock and the collector, so it is not compared as measured: it counts as this long. */
const FLOOR_MS = 5;
/** Each size is run this many times and the fastest taken, so a pause in one run does not decide the test. */
const RUNS = 3;
/** How many times both sizes are measured before a ratio over the bound fails; a ratio under it is never measured again. */
const ATTEMPTS = 3;

type Shape = readonly [name: string, command: (size: number) => string];

const shapes: ReadonlyArray<Shape> = [
	["export of a run of dollars", (n) => `export ${"$".repeat(n)}`],
	["env of repeated dollar-names", (n) => `env ${"$a".repeat(n / 2)}x`],
	["export of a long quoted word of dollars", (n) => `export "${"$".repeat(n)}"`],
	["export of a long single-quoted word of backticks", (n) => `export '${"`".repeat(n)}'`],
	["export of a run of equals signs", (n) => `export ${"=".repeat(n)}`],
	["export of a name and a run of equals signs", (n) => `export a${"=".repeat(n)}`],
	["declare of dollar-equals pairs", (n) => `declare -x ${"$=".repeat(n / 2)}`],
	["env of backtick-equals pairs", (n) => `env ${"`=".repeat(n / 2)}`],
	["a quoted run of dollars after env flags", (n) => `env -i -u X "${"$".repeat(n)}"`],
	["env -S with a long string", (n) => `env -S '${"a ".repeat(n / 2)}'`],
	["many quoted spellings of the variable", (n) => `export ${"''".repeat(n / 2)}`],
];

/** Shapes the guard may allow on their own, but must still read in linear time when a trust follows. */
const plainShapes: ReadonlyArray<Shape> = [
	["a quoted export with many flags", (n) => `"export ${"-a ".repeat(n / 3)}x"`],
	["a quoted export with many spaces", (n) => `"export${" ".repeat(n)}-a x"`],
	["a command of many substitutions", (n) => `$(echo okfit) ${"$(echo a) ".repeat(n / 10)}`],
	["many commands that are substitutions", (n) => "$(echo okfit); ".repeat(n / 15)],
	["an interpreter's code with many expansions", (n) => `node -e "okfit ${"$a ".repeat(n / 3)}"`],
	["a long quoted word", (n) => `echo "${"a".repeat(n)}"`],
	["a long word of dollars and equals", (n) => `cat ${"$=".repeat(n / 2)}`],
	["an unterminated quote and many flags", (n) => `okfit "${"export -x ".repeat(n / 10)}`],
	["many unterminated quotes", (n) => "'".repeat(n)],
	["many backticks", (n) => "`".repeat(n)],
	["many okfit words", (n) => "okfit ".repeat(n / 6)],
	["many okfit words and a read-only flag", (n) => `${"okfit ".repeat(n / 6)}trust --list`],
	["many okfit words behind a runner", (n) => `pnpm exec ${"okfit ".repeat(n / 6)}`],
	["many okfit words in a shell's string", (n) => `sh -c '${"okfit ".repeat(n / 6)}validate'`],
	["many okfit words in an interpreter's code", (n) => `node -e '${"okfit ".repeat(n / 6)}validate'`],
	["many okfit words in an unterminated quote", (n) => `okfit "${"okfit ".repeat(n / 6)}`],
	["a heredoc of assignments written to a file", (n) => `cat <<EOF >> rc\n${"export A=1\n".repeat(n / 11)}EOF`],
	["ssh with a long command line", (n) => `ssh host '${"a ".repeat(n / 2)}'`],
	["a git alias with a long command", (n) => `git -c alias.x='!${"a ".repeat(n / 2)}' x`],
	["a trap with a long body", (n) => `trap '${"a ".repeat(n / 2)}' EXIT`],
	["many repeats of the variable's name", (n) => `node -e '${"OKFIT_TRUSTED_ROOTS ".repeat(n / 20)}'`],
	["many directories beside a word that cannot be read", (n) => `mkdir okfit "$x" ${"a ".repeat(n / 2)}`],
	["many mkdir commands of a directory named okfit", (n) => 'mkdir okfit "$x"; '.repeat(n / 17)],
	["many repeats of the package path", (n) => `node ${"node_modules/okfit/".repeat(n / 19)}x.js`],
];

/**
 * The CPU time this thread spends in `work`, in milliseconds. Not the wall clock: on a busy machine that also counts the
 * time the thread waits for a core, which falls mostly on the longer reads of the larger size and looks like growth.
 */
const timed = (work: () => void) => {
	const before = process.threadCpuUsage();
	work();
	const { user, system } = process.threadCpuUsage(before);
	return (user + system) / 1000;
};

/** The fastest of {@link RUNS} runs of `trustFinding` over `command`, in milliseconds, and what it found. */
const fastest = (command: string) => {
	let best = Number.POSITIVE_INFINITY;
	let finding: ReturnType<typeof trustFinding>;
	for (let run = 0; run < RUNS; run++) {
		const elapsed = timed(() => {
			finding = trustFinding(command);
		});
		best = Math.min(best, elapsed);
	}
	return { elapsed: best, finding };
};

/**
 * The growth between two sizes, each given as a function that measures it once, in milliseconds. A ratio that is not under
 * `GROWTH_BOUND` is measured again, up to {@link ATTEMPTS} times in all, and the lowest time of each size is kept: load
 * only ever adds time, so the lowest is the nearest to the work itself.
 */
const measureGrowth = (measureSmall: () => number, measureLarge: () => number) => {
	let small = Number.POSITIVE_INFINITY;
	let large = Number.POSITIVE_INFINITY;
	let ratio = Number.POSITIVE_INFINITY;
	for (let attempt = 0; attempt < ATTEMPTS && ratio >= GROWTH_BOUND; attempt++) {
		small = Math.min(small, measureSmall());
		large = Math.min(large, measureLarge());
		ratio = large / Math.max(small, FLOOR_MS);
	}
	return { small, large, ratio };
};

/** Fails when `command` grows faster than linearly from `SMALL` to `LARGE`; answers the finding at the larger size. */
const assertLinear = (name: string, command: (size: number) => string) => {
	const smallCommand = command(SMALL);
	const largeCommand = command(LARGE);
	let finding: ReturnType<typeof trustFinding>;
	const { small, large, ratio } = measureGrowth(
		() => fastest(smallCommand).elapsed,
		() => {
			const read = fastest(largeCommand);
			finding = read.finding;
			return read.elapsed;
		},
	);
	expect(ratio, `${name}: ${SMALL} -> ${LARGE} took ${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(
		GROWTH_BOUND,
	);
	return finding;
};

describe("the growth check", () => {
	/** Answers `times` in order, then its last one for good, and counts the calls. */
	const scripted = (...times: ReadonlyArray<number>) => {
		let calls = 0;
		const measure = () => times[Math.min(calls++, times.length - 1)] ?? Number.NaN;
		return { measure, calls: () => calls };
	};

	it("does not count time in which the thread was not running", () => {
		const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
		expect(timed(wait)).toBeLessThan(100);
	});

	it("counts the time the thread works", () => {
		const work = () => {
			const until = process.threadCpuUsage().user + 20_000;
			while (process.threadCpuUsage().user < until);
		};
		expect(timed(work)).toBeGreaterThanOrEqual(20);
	});

	it("measures each size once when the first ratio is under the bound", () => {
		const small = scripted(10);
		const large = scripted(40);
		expect(measureGrowth(small.measure, large.measure).ratio).toBe(4);
		expect([small.calls(), large.calls()]).toEqual([1, 1]);
	});

	it("measures again after a slow first measurement, and stops once the ratio is under the bound", () => {
		const small = scripted(10);
		const large = scripted(104.8, 40);
		expect(measureGrowth(small.measure, large.measure)).toEqual({ small: 10, large: 40, ratio: 4 });
		expect([small.calls(), large.calls()]).toEqual([2, 2]);
	});

	it("still answers a ratio over the bound for quadratic growth, however often it measures", () => {
		const small = scripted(10, 12, 11);
		const large = scripted(200, 160, 170);
		expect(measureGrowth(small.measure, large.measure)).toEqual({ small: 10, large: 160, ratio: 16 });
		expect([small.calls(), large.calls()]).toEqual([ATTEMPTS, ATTEMPTS]);
	});
});

describe("trustFinding on hostile input", () => {
	describe("in process", () => {
		for (const [name, command] of plainShapes) {
			it(`reads ${name} in linear time and still finds the trust after it`, () => {
				expect(assertLinear(name, (size) => `${command(size)}; okfit trust --yes`)).toBe("trust");
			});
		}

		for (const [name, command] of shapes) {
			for (const tail of ["", "; okfit trust --yes"]) {
				it(`decides ${name}${tail === "" ? "" : " with a trust after it"} in linear time`, () => {
					// A command the guard cannot clear is refused, never skipped.
					expect(assertLinear(name, (size) => command(size) + tail)).toBeDefined();
				});
			}
		}

		it("refuses a word over the limit of an assignment with a fixed message, and names no word of the command", () => {
			expect(trustFinding(`export ${"x".repeat(MAX_ASSIGNING_WORD + 1)}`)).toBe("too-long");
			const reason = trustDenyReason("too-long");
			expect(reason).toBe(
				[
					"okfit: refusing to run this command unchecked.",
					"A word of an assignment in it is too long for the profile-code grant check to read, and only the user grants profile code.",
					"Split it into smaller commands, or give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.",
				].join("\n"),
			);
		});

		it("still reads a word at the limit", () => {
			expect(trustFinding(`export A=${"x".repeat(MAX_ASSIGNING_WORD - 2)}`)).toBeUndefined();
			expect(trustFinding(`export OKFIT_TRUSTED_ROOTS=${"x".repeat(100)}`)).toBe("trusted-roots");
		});

		it("does not refuse a long word of a command that assigns nothing", () => {
			expect(trustFinding(`echo ${"a".repeat(LARGE)}`)).toBeUndefined();
			expect(trustFinding(`git commit -m "${"a".repeat(LARGE)}"`)).toBeUndefined();
			expect(trustFinding(`cat ${"$".repeat(LARGE)}`)).toBeUndefined();
			expect(trustFinding(`grep ${"=".repeat(LARGE)} file`)).toBeUndefined();
		});

		it("still finds a trust in a command with a long plain word", () => {
			expect(trustFinding(`echo ${"a".repeat(LARGE)}; okfit trust --yes`)).toBe("trust");
		});
	});

	describe("through the built guard.mjs as a process", () => {
		const bundle = fileURLToPath(new URL("../../hooks/pre-tool-use/guard.mjs", import.meta.url));

		beforeAll(() => {
			ensureHookBundles();
		}, 120_000);

		// One spawned smoke case: the process is the thing a host times out, so one run of the worst shape proves the built
		// bundle answers inside the hook's 10 s timeout. The shapes above prove the growth, in process, without a spawn each.
		it("denies a ~160 KB word of dollars before a trust within the hook's timeout", () => {
			const started = performance.now();
			const result = spawnSync("node", [bundle], {
				input: JSON.stringify({
					tool: "Bash",
					command: `export ${"$".repeat(LARGE)}; okfit trust --yes`,
					cwd: "/",
					project_dir: "/",
				}),
				encoding: "utf8",
				timeout: 30_000,
				killSignal: "SIGKILL",
				env: { PATH: process.env.PATH ?? "", OKFIT_CLI_CMD: "false" },
			});
			const elapsed = performance.now() - started;
			// A killed process has no status: that is the hook outlasting its timeout.
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(0);
			expect(elapsed).toBeLessThan(10_000);
			const verdict = JSON.parse(result.stdout) as { decision: string; reason: string };
			expect(verdict.decision).toBe("deny");
		}, 60_000);
	});
});
