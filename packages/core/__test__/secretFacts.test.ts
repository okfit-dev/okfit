import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Check, Facts, LintCode, OkfitConfig, PROFILE_MAY_DEFAULT, SecretFacts, Suppressions } from "../src/index.js";

describe("secret-detected", () => {
	it("is a lint code of core, an error by default, that no profile may set", () => {
		assert.include(LintCode.literals, "secret-detected");
		assert.strictEqual(OkfitConfig.lintCodeInfo("secret-detected").default, "error");
		assert.isNotEmpty(OkfitConfig.lintCodeInfo("secret-detected").description);
		assert.isFalse(PROFILE_MAY_DEFAULT.secret_detected);
	});

	it.effect("has its level set in [lint] and in an override", () =>
		Effect.gen(function* () {
			const config = yield* Schema.decodeUnknownEffect(OkfitConfig)({
				...OkfitConfig.DEFAULTS,
				lifecycle: {},
				lint: { secret_detected: "warn" },
				overrides: { drafts: { files: ["drafts/**"], lint: { secret_detected: "off" } } },
			});
			assert.strictEqual(OkfitConfig.severityFor(config, "secret-detected"), "warning");
			assert.strictEqual(
				OkfitConfig.severityFor(config, "secret-detected", undefined, { path: "drafts/a.md", kind: "concept" }),
				"off",
			);
		}),
	);

	it("is a finding no comment can cover", () => {
		assert.isFalse(Suppressions.canCover("secret-detected"));
		// control: an ordinary lint can be covered
		assert.isTrue(Suppressions.canCover("broken-links"));
	});
});

describe("SecretFacts", () => {
	it.effect("is what a check that requires `secrets` asks", () =>
		Effect.gen(function* () {
			const check = Check.make({
				id: "asks",
				codes: ["secret-detected"],
				source: "core.lint",
				scope: "document",
				status: "implemented",
				kind: "memoized",
				requires: ["secrets"],
				reads: { document: Facts.Document },
				run: () =>
					Effect.gen(function* () {
						const secrets = yield* SecretFacts;
						const answer = yield* secrets.scan("a.md", "text");
						return answer._tag === "Scanned" ? [] : [];
					}),
			});
			assert.deepStrictEqual(check.requires, ["secrets"]);
		}),
	);
});
