// unsettledMessage: what the `unsettled` refusal says about an entry the settle step left in the record.
import { assert, describe, it } from "@effect/vitest";
import { unsettledMessage } from "../../src/submit/settleStep.js";
import { entryOf } from "../utils/settleWorld.js";

const entry = entryOf("fix-a", "a".repeat(40), ["alpha/idea.md"], 1);

describe("unsettledMessage", () => {
	it("a failed step is named by its operation, never by its message", () => {
		const text = unsettledMessage(
			"kb",
			[{ entry, standing: "merged" }],
			[
				{
					_tag: "Settled",
					checkout: "kb",
					outcomes: [{ _tag: "Failed", topic: "fix-a", operation: "checkout", message: "error: a file git named" }],
					behind: 0,
					pinDrift: false,
					onFollowed: false,
					conflicted: [],
					saved: [],
					unapplied: [],
					leftover: [],
					overwrittenGenerated: [],
				},
			],
		);
		assert.strictEqual(
			text,
			"the pull request #1 of fix-a is merged but still in flight: settle could not land it (checkout); run okfit bundles settle kb to see why, then submit again",
		);
	});
});
