import { assert, describe, it } from "@effect/vitest";
import { OKF_SPEC_VERSION } from "@okfit/core";
import { Effect } from "effect";
import * as Barrel from "../src/index.js";

// Contract §4's value exports, exactly (types travel with same-named values
// and add nothing to Object.keys at runtime).
const VALUES = [
	"BodyCommitted",
	"BodyProvenance",
	"BodyUncommitted",
	"Canonical",
	"ConceptOutsideRepositoryError",
	"ContentUnhashableError",
	"ActorConfigInvalidError",
	"AgentActorUnconfiguredError",
	"Derivation",
	"HumanActorNotAllowedError",
	"HumanActorUnresolvedError",
	"GitHistory",
	"GitHistoryError",
	"RepositoryConfigRefusedError",
	"RepositoryTrust",
	"asConsumerRepository",
	"asDeclaredCheckout",
	"inBundleRepository",
	"refusedRepositoryKeys",
	"PathHistoryEntry",
	"PROFILE_FIELD_NAMES",
	"ProfileKeys",
	"Provenance",
	"PUBLICATION_TYPE",
	"Publications",
	"SURFACE_TYPE",
	"DriftReason",
	"Trust",
] as const;

describe("@okfit/profiles", () => {
	it.effect("resolves @okfit/core through the workspace", () =>
		Effect.sync(() => {
			assert.strictEqual(OKF_SPEC_VERSION, "0.3");
		}),
	);

	it.effect("exports exactly the contract's value surface (contract section 4)", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(Object.keys(Barrel).sort(), [...VALUES].sort());
		}),
	);
});
