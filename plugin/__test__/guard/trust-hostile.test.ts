import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_ASSIGNING_WORD, trustDenyReason, trustFinding } from "../../src/guard/trust.js";
import { ensureHookBundles } from "./build-bundle.js";

// Hostile input: a regexp that backtracks quadratically cannot be interrupted by the guard's deadline (it is only
// checked between segments), and a hook that outlasts its 10 s timeout lets the host run the call unchecked. So each
// shape of a ~200 KB word has to be decided fast, by its elapsed time, with a generous margin.

const SIZE = 200_000;
/** Far under the hook's 10 s timeout, far over what linear work takes on a loaded machine. */
const BUDGET_MS = 1500;

const shapes: ReadonlyArray<readonly [string, string]> = [
	["export of a run of dollars", `export ${"$".repeat(SIZE)}`],
	["env of repeated dollar-names", `env ${"$a".repeat(SIZE / 2)}x`],
	["export of a long quoted word of dollars", `export "${"$".repeat(SIZE)}"`],
	["export of a long single-quoted word of backticks", `export '${"`".repeat(SIZE)}'`],
	["export of a run of equals signs", `export ${"=".repeat(SIZE)}`],
	["export of a name and a run of equals signs", `export a${"=".repeat(SIZE)}`],
	["declare of dollar-equals pairs", `declare -x ${"$=".repeat(SIZE / 2)}`],
	["env of backtick-equals pairs", `env ${"`=".repeat(SIZE / 2)}`],
	["a quoted run of dollars after env flags", `env -i -u X "${"$".repeat(SIZE)}"`],
	["env -S with a long string", `env -S '${"a ".repeat(SIZE / 2)}'`],
	["many quoted spellings of the variable", `export ${"''".repeat(SIZE / 2)}`],
];

/** Shapes the guard may allow on their own, but must still read in linear time when a trust follows. */
const plainShapes: ReadonlyArray<readonly [string, string]> = [
	["a quoted export with many flags", `"export ${"-a ".repeat(SIZE / 3)}x"`],
	["a quoted export with many spaces", `"export${" ".repeat(SIZE)}-a x"`],
	["a long quoted word", `echo "${"a".repeat(SIZE)}"`],
	["a long word of dollars and equals", `cat ${"$=".repeat(SIZE / 2)}`],
	["an unterminated quote and many flags", `okfit "${"export -x ".repeat(SIZE / 10)}`],
	["many unterminated quotes", "'".repeat(SIZE)],
	["many backticks", "`".repeat(SIZE)],
	["many okfit words", "okfit ".repeat(SIZE / 6)],
	["many okfit words and a read-only flag", `${"okfit ".repeat(SIZE / 6)}trust --list`],
	["many okfit words behind a runner", `pnpm exec ${"okfit ".repeat(SIZE / 6)}`],
	["many okfit words in a shell's string", `sh -c '${"okfit ".repeat(SIZE / 6)}validate'`],
	["many okfit words in an interpreter's code", `node -e '${"okfit ".repeat(SIZE / 6)}validate'`],
	["many okfit words in an unterminated quote", `okfit "${"okfit ".repeat(SIZE / 6)}`],
	["a heredoc of assignments written to a file", `cat <<EOF >> rc\n${"export A=1\n".repeat(SIZE / 11)}EOF`],
	["ssh with a long command line", `ssh host '${"a ".repeat(SIZE / 2)}'`],
	["a git alias with a long command", `git -c alias.x='!${"a ".repeat(SIZE / 2)}' x`],
	["a trap with a long body", `trap '${"a ".repeat(SIZE / 2)}' EXIT`],
	["many repeats of the variable's name", `node -e '${"OKFIT_TRUSTED_ROOTS ".repeat(SIZE / 20)}'`],
	["many repeats of the package path", `node ${"node_modules/okfit/".repeat(SIZE / 19)}x.js`],
];

describe("trustFinding on hostile input", () => {
	describe("in process", () => {
		for (const [name, command] of plainShapes) {
			it(`reads ${name} in well under a second and still finds the trust after it`, () => {
				const started = performance.now();
				const finding = trustFinding(`${command}; okfit trust --yes`);
				expect(performance.now() - started).toBeLessThan(BUDGET_MS);
				expect(finding).toBe("trust");
			});
		}

		for (const [name, command] of shapes) {
			for (const tail of ["", "; okfit trust --yes"]) {
				it(`decides ${name}${tail === "" ? "" : " with a trust after it"} in well under a second`, () => {
					const started = performance.now();
					const finding = trustFinding(command + tail);
					const elapsed = performance.now() - started;
					expect(elapsed).toBeLessThan(BUDGET_MS);
					// A command the guard cannot clear is refused, never skipped.
					expect(finding).toBeDefined();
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
			expect(trustFinding(`echo ${"a".repeat(SIZE)}`)).toBeUndefined();
			expect(trustFinding(`git commit -m "${"a".repeat(SIZE)}"`)).toBeUndefined();
			expect(trustFinding(`cat ${"$".repeat(SIZE)}`)).toBeUndefined();
			expect(trustFinding(`grep ${"=".repeat(SIZE)} file`)).toBeUndefined();
		});

		it("still finds a trust in a command with a long plain word", () => {
			expect(trustFinding(`echo ${"a".repeat(SIZE)}; okfit trust --yes`)).toBe("trust");
		});
	});

	describe("through the built guard.mjs as a process", () => {
		const bundle = fileURLToPath(new URL("../../hooks/pre-tool-use/guard.mjs", import.meta.url));

		beforeAll(() => {
			ensureHookBundles();
		}, 120_000);

		const run = (command: string) => {
			const started = performance.now();
			const result = spawnSync("node", [bundle], {
				input: JSON.stringify({ tool: "Bash", command, cwd: "/", project_dir: "/" }),
				encoding: "utf8",
				timeout: 8000,
				killSignal: "SIGKILL",
				env: { PATH: process.env.PATH ?? "", OKFIT_CLI_CMD: "false" },
			});
			return { result, elapsed: performance.now() - started };
		};

		for (const [name, command] of [...shapes, ...plainShapes]) {
			it(`denies ${name} within the hook's timeout`, () => {
				const { result, elapsed } = run(`${command}; okfit trust --yes`);
				// A killed process has no status: that is the hook outlasting its timeout.
				expect(result.error).toBeUndefined();
				expect(result.status).toBe(0);
				expect(elapsed).toBeLessThan(5000);
				const verdict = JSON.parse(result.stdout) as { decision: string; reason: string };
				expect(verdict.decision).toBe("deny");
			}, 20_000);
		}
	});
});
