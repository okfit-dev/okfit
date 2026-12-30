// The message a refused repository config reaches the user with: the keys, never their values, and for an include
// okfit cannot follow, the one remediation that works.
import { assert, describe, it } from "@effect/vitest";
import { RepositoryConfigRefusedError } from "../../src/provenance/RepositoryGit.js";

const INCLUDE_HINT = "move the include's target outside the work tree, or remove the include";

describe("RepositoryConfigRefusedError", () => {
	it("an include key carries the remediation hint", () => {
		const error = RepositoryConfigRefusedError.make({ directory: "/repo", keys: ["include.path"] });
		assert.strictEqual(
			error.message,
			`the git config of the repository at /repo sets include.path, which okfit will not run git under; ${INCLUDE_HINT}`,
		);
	});

	it("a conditional include carries it too, whatever the key's case", () => {
		const error = RepositoryConfigRefusedError.make({ directory: "/repo", keys: ["includeIf.gitdir:/w/.path"] });
		assert.include(error.message, INCLUDE_HINT);
	});

	it("an include refused beside other keys keeps the general remedy and adds the include hint", () => {
		const error = RepositoryConfigRefusedError.make({ directory: "/repo", keys: ["core.sshcommand", "include.path"] });
		assert.strictEqual(
			error.message,
			`the git config of the repository at /repo sets core.sshcommand, include.path, which okfit will not run git under; remove or move those keys to run okfit there; for an include, ${INCLUDE_HINT}`,
		);
	});

	it("any other key keeps the generic hint and no include hint", () => {
		const error = RepositoryConfigRefusedError.make({ directory: "/repo", keys: ["core.sshcommand"] });
		assert.notInclude(error.message, INCLUDE_HINT);
		assert.include(error.message, "remove or move those keys to run okfit there");
	});
});
