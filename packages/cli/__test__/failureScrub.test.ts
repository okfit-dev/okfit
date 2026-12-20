// The CLI's failure fallback (the line a git failure is reported as on stderr, and the message the batch envelopes
// carry) prints none of the checkout path, a git directory, a token or a remote's credential.

import { assert, describe, it } from "@effect/vitest";
import { failureMessage } from "../src/internal/report-failure.js";
import { renderTyped } from "./utils/failureDetails.js";
import { assertLeaky, assertScrubbed, leakyGitFailure } from "./utils/gitLeak.js";

describe("a git failure the CLI reports", () => {
	it("prints no leak through the failure report the program ends with", () => {
		const error = leakyGitFailure();
		assertLeaky(error);
		const lines = renderTyped(error);
		assert.isAbove(lines.length, 0);
		assertScrubbed(lines.join("\n"), "the failure report");
	});

	it("prints no leak through the message a batch envelope carries", () => {
		const message = failureMessage(leakyGitFailure());
		assert.include(message, "fatal");
		assertScrubbed(message, "failureMessage");
	});
});
