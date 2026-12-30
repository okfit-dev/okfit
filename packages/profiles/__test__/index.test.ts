import { assert, describe, it } from "@effect/vitest";
import * as Barrel from "../src/index.js";

// The value exports, exactly (types travel with same-named values and add nothing to `Object.keys`). Provenance, trust and
// the git code are the engine's.
const VALUES = ["PROFILE_FIELD_NAMES", "ProfileKeys", "PUBLICATION_TYPE", "Publications", "SURFACE_TYPE"] as const;

describe("@okfit/profiles", () => {
	it("exports exactly the names okfit's plugin shares", () => {
		assert.deepStrictEqual(Object.keys(Barrel).sort(), [...VALUES].sort());
	});
});
