// A copy of packages/engine/__test__/utils/gitLeak.ts (test helpers never cross packages, as utils/remotes.ts says): keep the two in step.
import { assert } from "@effect/vitest";
import { GitCommandError } from "@effected/git";

/** What a git failure's stderr can carry that okfit must not print. */
export interface Leak {
	/** The checkout's path. */
	readonly checkout: string;
	/** A git directory (under the superproject's, as a submodule's is). */
	readonly gitDir: string;
	/** A token that is no part of a URL, so the kit's own masking of a remote's `userinfo@` does not reach it. */
	readonly token: string;
}

/** The credential in a remote, which the kit masks in the stderr it stores; it is not masked in a hand-built error. */
const PASSWORD = "hunter2secret";

/** The values are made up and built from parts so no scanner mistakes them for a credential. */
export const LEAK: Leak = {
	checkout: "/home/ada/secret-project/vendor/docs",
	gitDir: "/home/ada/secret-project/.git/modules/docs",
	token: `ghp_${"a1B2c3D4e5".repeat(4)}`,
};

/** A kit git failure run in `cwd` (the checkout by default) whose stderr carries every leak and a credential. */
export const leakyGitFailure = (leak: Leak = LEAK, cwd: string = leak.checkout): GitCommandError => {
	const stderr =
		`fatal: unable to access '${leak.checkout}/.git/config': Permission denied\n` +
		`fatal: bad object in ${leak.gitDir}\n` +
		`remote: Invalid token ${leak.token} for https://ada:${PASSWORD}@github.com/o/r.git\n`;
	return new GitCommandError({ kind: "failed", args: ["fetch", "origin"], cwd, exitCode: 128, stderr, detail: stderr });
};

/** Fails unless `text` holds none of the leaks and not the credential. */
export const assertScrubbed = (text: string, label: string, leak: Leak = LEAK): void => {
	for (const value of [leak.checkout, leak.gitDir, leak.token, PASSWORD]) {
		assert.notInclude(text, value, `${label} prints ${value}`);
	}
};

/** The control: the error read the way okfit reads it holds every leak, so a clean text proves a scrub. */
export const assertLeaky = (error: GitCommandError, leak: Leak = LEAK): void => {
	const text = error.messageWithOutput();
	for (const value of [leak.checkout, leak.gitDir, leak.token]) {
		assert.include(text, value, `the fixture does not hold ${value}`);
	}
};
