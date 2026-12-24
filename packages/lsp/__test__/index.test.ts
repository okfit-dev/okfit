import { assert, describe, it } from "@effect/vitest";
import * as Barrel from "../src/index.js";

describe("@okfit/lsp barrel", () => {
	it("exports what an embedder and a client need, and nothing the server keeps to itself", () => {
		assert.deepStrictEqual(Object.keys(Barrel).sort(), [
			"BUNDLES_REQUEST",
			"BUNDLE_CHANGED_NOTIFICATION",
			"CONCEPTS_REQUEST",
			"LSP_VERSION",
			"LspError",
			"LspTransport",
			"OKFIT_CODE_ACTION_KINDS",
			"OKFIT_COMMANDS",
			"makeReferenceTransport",
			"serve",
		]);
	});
});
