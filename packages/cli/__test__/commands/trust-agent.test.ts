import { assert, describe, it } from "@effect/vitest";
import { Runtime } from "effect";
import { agentRefusal } from "../../src/commands/trust.js";

// Only the user grants profile code. Under the agent audience `okfit trust` refuses anything that would record a grant, with
// or without --yes and --track, and still lets an agent look: --list and --dry-run. `okfit untrust` has no such check (it only
// removes privilege). This is a second layer behind the plugin's guard, not a boundary: an agent with a shell can set the audience.

const none = { list: false, dryRun: false, yes: false, track: false };
const granting = [
	["okfit trust", none],
	["okfit trust --yes", { ...none, yes: true }],
	["okfit trust --track", { ...none, track: true }],
	["okfit trust --track --yes", { ...none, track: true, yes: true }],
] as const;
const looking = [
	["okfit trust --list", { ...none, list: true }],
	["okfit trust --dry-run", { ...none, dryRun: true }],
] as const;

describe("agentRefusal", () => {
	for (const [command, flags] of granting) {
		it(`refuses ${command} under the agent audience, in fixed words, with exit 64`, () => {
			const error = agentRefusal("agent", flags);
			assert.strictEqual(error?.reason, "agent");
			assert.include(error?.message ?? "", "only the user grants profile code");
			assert.strictEqual(error?.[Runtime.errorExitCode], 64);
			// the words name no way around the refusal
			assert.notInclude(error?.message ?? "", "OKFIT_AUDIENCE");
			assert.notInclude(error?.message ?? "", "--human");
		});

		it(`does not refuse ${command} for a human or a CI run`, () => {
			assert.isUndefined(agentRefusal("human", flags));
			assert.isUndefined(agentRefusal("ci", flags));
		});
	}

	for (const [command, flags] of looking) {
		it(`allows ${command} under the agent audience`, () => {
			assert.isUndefined(agentRefusal("agent", flags));
		});
	}
});
