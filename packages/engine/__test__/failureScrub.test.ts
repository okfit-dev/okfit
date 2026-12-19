// Every okfit route that prints what git said (the JSON error envelope, `describeFailure` and what the CLI's failure
// report builds on it) scrubs the checkout path, a git directory, a token and a remote's credential, as the mount,
// settle and submit messages do. The mount routes' own tests are in mounts/ and submit/.

import { assert, describe, it } from "@effect/vitest";
import { describeFailure, jsonError } from "@okfit/engine";
import { Data } from "effect";
import { LEAK, assertLeaky, assertScrubbed, leakyGitFailure } from "./utils/gitLeak.js";

class PlainFailure extends Data.TaggedError("PlainFailure")<{ readonly message: string }> {}

describe("describeFailure", () => {
	it("prints a git failure's output without the checkout, the git directory, the token or the credential", () => {
		const error = leakyGitFailure();
		assertLeaky(error);
		const text = describeFailure(error);
		assertScrubbed(text, "describeFailure");
		// The control on the other side: the text still says what failed.
		assert.include(text, "fatal: bad object in <git-dir>");
		assert.include(text, "<checkout>");
		assert.include(text, "<token>");
	});

	it("scrubs the same way when the caller supplies its own text for other errors", () => {
		assertScrubbed(describeFailure(leakyGitFailure(), String), "describeFailure with otherwise");
	});

	it("leaves another error's message as it is, a path in it included", () => {
		const message = `cannot read ${LEAK.checkout}/okfit.toml`;
		assert.strictEqual(describeFailure(new PlainFailure({ message })), message);
		assert.strictEqual(describeFailure(new PlainFailure({ message }), String), String(new PlainFailure({ message })));
	});
});

describe("jsonError", () => {
	it("prints a git failure's output without the checkout, the git directory, the token or the credential", () => {
		const error = leakyGitFailure();
		assertLeaky(error);
		const envelope = jsonError(error, "0.0.0");
		assert.strictEqual(envelope.error.tag, "GitCommandError");
		assertScrubbed(envelope.error.message, "the JSON error envelope");
		assertScrubbed(JSON.stringify(envelope), "the JSON error envelope");
	});
});
