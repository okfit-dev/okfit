// `scrubText` and `scrubbedFailureText` take machine paths and token shapes out of text that quotes git. The cases
// are git's own wordings: a path quoted, unquoted and followed by `: `, with a space in it, with Windows separators.

import { assert, describe, it } from "@effect/vitest";
import { GitCommandError } from "@effected/git";
import { scrubText, scrubbedFailureText } from "../src/failureText.js";

/** Built from parts so no scanner mistakes the values for credentials. */
const CLASSIC = `ghp_${"a1B2c3D4e5".repeat(4)}`;
const FINE = `github_pat_${"A1b2C3d4E5".repeat(4)}`;

const scrub = (message: string): string => scrubbedFailureText({ message });

describe("scrubbedFailureText", () => {
	const table: ReadonlyArray<readonly [name: string, message: string, expected: string]> = [
		["a classic token", `fatal: bad credentials ${CLASSIC}`, "fatal: bad credentials <token>"],
		["a fine-grained token", `fatal: bad credentials ${FINE} for o/r`, "fatal: bad credentials <token> for o/r"],
		["a quoted path", "fatal: not a git repository: '/home/ada/proj/.git'", "fatal: not a git repository: '<git-dir>'"],
		[
			"a quoted path with a suffix",
			"fatal: unable to access '/home/ada/proj/.git/config': Permission denied",
			"fatal: unable to access '<git-dir>': Permission denied",
		],
		[
			"a quoted path with a space",
			"fatal: unable to access '/home/ada/my project/.git/config': Permission denied",
			"fatal: unable to access '<git-dir>': Permission denied",
		],
		[
			"an unquoted path with a space, to the end of the line",
			"fatal: bad object in /home/ada/my project/.git/modules/docs",
			"fatal: bad object in <git-dir>",
		],
		[
			"an unquoted path with a space, before git's colon",
			"error: could not lock config file /home/ada/my project/.git/config: File exists",
			"error: could not lock config file <git-dir>: File exists",
		],
		[
			"a Windows path",
			"fatal: bad object in C:\\Users\\ada\\proj\\.git\\modules\\docs",
			"fatal: bad object in <git-dir>",
		],
		[
			"a quoted Windows path with a space",
			"fatal: unable to access 'C:\\Users\\ada\\my project\\.git\\config': Permission denied",
			"fatal: unable to access '<git-dir>': Permission denied",
		],
		[
			"an unquoted Windows path with a space before git's colon",
			"error: could not lock config file C:\\Users\\ada\\my project\\.git\\config: File exists",
			"error: could not lock config file <git-dir>: File exists",
		],
		["a relative path", "fatal: bad object in ../sub/.git/modules/docs", "fatal: bad object in <git-dir>"],
		["a path then a colon", "error: /x/.git/config: File exists", "error: <git-dir>: File exists"],
		["a path then a full stop", "see /x/.git.", "see <git-dir>."],
		["a path with a suffix then a full stop", "see /x/.git/config.", "see <git-dir>."],
		["two paths in a list", "x=/a/.git,/b/.git", "x=<git-dir>,<git-dir>"],
		["two paths with suffixes in a list", "x=/a/.git/config,/b/.git/config", "x=<git-dir>,<git-dir>"],
		["a path in brackets", "(see /x/.git/config)", "(see <git-dir>)"],
		["a token glued to a word character", `tok_${CLASSIC}`, "tok_<token>"],
		["a fine-grained token glued to a word character", `tok_${FINE}`, "tok_<token>"],
		["a token after an equals sign", `x=${CLASSIC}`, "x=<token>"],
	];
	for (const [name, message, expected] of table) {
		it(`scrubs ${name}`, () => {
			assert.strictEqual(scrub(message), expected);
		});
	}

	it("returns text with nothing to scrub as the same string", () => {
		const message = "fatal: pathspec 'okf/x.md' did not match any files";
		assert.strictEqual(scrub(message), message);
	});

	it("keeps .github, .gitignore, .gitmodules and a bare repository's name intact", () => {
		for (const message of [
			"see /x/.github/workflows/ci.yml",
			"see /x/.gitignore",
			"see /x/.gitmodules: bad",
			"see /srv/repo.git/refs",
			"see https://github.com/o/r.git",
			"see .gitattributes and .gitkeep",
		]) {
			assert.strictEqual(scrub(message), message);
		}
	});

	it("prefers over-scrubbing to leaking when an unquoted path with a space follows other absolute paths", () => {
		// `/etc/hosts and /home/ada/my project/.git` cannot be told from one path with spaces: everything from the
		// first absolute path of the run goes, and the prose before it stays.
		assert.strictEqual(
			scrub("see /etc/hosts and /home/ada/my project/.git/config: File exists"),
			"see <git-dir>: File exists",
		);
	});

	it("scrubs the error's own cwd and the caller's paths before it looks for .git", () => {
		const error = new GitCommandError({
			kind: "failed",
			args: ["status"],
			cwd: "/home/ada/proj",
			exitCode: 128,
			stderr: "fatal: in /home/ada/proj and /home/ada/other",
			detail: "fatal: in /home/ada/proj and /home/ada/other",
		});
		const text = scrubbedFailureText(error, [["/home/ada/other", "<other>"]]);
		assert.notInclude(text, "/home/ada");
		assert.include(text, "<checkout>");
		assert.include(text, "<other>");
	});

	it("does not replace the whole text for a cwd that is the root, a dot, empty or very short", () => {
		for (const cwd of ["/", ".", "", "/a", "\\", "//"]) {
			const error = new GitCommandError({
				kind: "failed",
				args: ["status"],
				cwd,
				exitCode: 128,
				stderr: "fatal: not a git repository: /a/b/c",
				detail: "fatal: not a git repository: /a/b/c",
			});
			const text = scrubbedFailureText(error);
			assert.include(text, "fatal: not a git repository: /a/b/c", `cwd ${JSON.stringify(cwd)}`);
			assert.notInclude(text, "<checkout>", `cwd ${JSON.stringify(cwd)}`);
		}
	});
});

describe("scrubText", () => {
	it("skips a path that is the root, a dot, empty or very short, and keeps the rest", () => {
		const text = "fatal: /a/b/c and /home/ada/proj/x";
		for (const path of ["/", ".", "..", "", "/a", "//"]) {
			assert.strictEqual(
				scrubText(text, {
					paths: [
						[path, "<bad>"],
						["/home/ada/proj", "<checkout>"],
					],
				}),
				"fatal: /a/b/c and <checkout>/x",
				`path ${JSON.stringify(path)}`,
			);
		}
	});

	it("scrubs a git directory and a token by shape on every route", () => {
		assert.strictEqual(scrubText(`fatal: ${CLASSIC} in /x/.git/config`), "fatal: <token> in <git-dir>");
	});
});
