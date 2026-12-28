import { assert, describe, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { LintTable, PROFILE_MAY_DEFAULT } from "../src/LintTable.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Profile } from "../src/Profile.js";

// A profile is third-party data: it may default the severity of its own codes and of the core codes about a bundle's
// content, never of a core code that guards trust, provenance, confinement or the config. The project's own config
// can still set any code. Core declares which codes a profile may default, beside the table of the codes themselves.

const manifestWith = (lint: Record<string, string>) => ({ profile: { name: "recipes", contract: 1 }, lint });

const problemsOf = (input: unknown): ReadonlyArray<string> => {
	const result = Profile.decodeManifest(input);
	return Result.isFailure(result) ? result.failure.map(({ path, message }) => `${path.join(".")}: ${message}`) : [];
};

describe("which core codes a profile may default", () => {
	it("classifies every key of the [lint] table, and no key that is not one", () => {
		const keys = Object.keys(LintTable.fields);
		for (const key of keys) {
			assert.isTrue(
				Object.hasOwn(PROFILE_MAY_DEFAULT, key),
				`classify this code: "${key}" is a core [lint] key that PROFILE_MAY_DEFAULT (LintTable.ts) does not say a profile may or may not default`,
			);
			assert.strictEqual(typeof PROFILE_MAY_DEFAULT[key as keyof typeof PROFILE_MAY_DEFAULT], "boolean", key);
		}
		assert.deepStrictEqual(Object.keys(PROFILE_MAY_DEFAULT).toSorted(), keys.toSorted());
	});

	it("never lets a profile default a trust, provenance, confinement or config code", () => {
		for (const key of [
			"verified_drift",
			"resource_changed",
			"verified_before_change",
			"require_verified_unmet",
			"generated_at_drift",
			"generated_at_future",
			"generated_missing",
			"family_invalid",
			"stale",
			"symlink_escape",
			"walk_unreadable",
			"read_changed",
			"config_local_tracked",
			"private_concept_named",
			"checkout_unsettled",
			"config_unknown_key",
			"config_okf_version_stale",
			"config_misplaced_key",
			"bundle_config_invalid",
			"profile_unloadable",
			"profile_contract_unsupported",
			"profile_code_skipped",
			"plugin_unloadable",
			"plugin_contract_unsupported",
			"plugin_not_loaded",
			"plugin_definition_clash",
			"non_concept_unlisted",
			"actor_email",
			"scaffold_invalid",
			"override_unmatched",
			"path_hidden_character",
			"suppression_unused",
			"suppression_invalid",
			"secret_detected",
			"markdown_rules_unloadable",
			"markdown_rules_skipped",
		] as const) {
			assert.isFalse(PROFILE_MAY_DEFAULT[key], key);
		}
	});

	it("refuses a manifest that defaults a denied core code, naming the code", () => {
		for (const [key, code] of [
			["verified_drift", "verified-drift"],
			["symlink_escape", "symlink-escape"],
			["config_local_tracked", "config-local-tracked"],
			["private_concept_named", "private-concept-named"],
			["checkout_unsettled", "checkout-unsettled"],
			["scaffold_invalid", "scaffold-invalid"],
		] as const) {
			const problems = problemsOf(manifestWith({ [key]: "off" }));
			assert.lengthOf(problems, 1, key);
			assert.include(problems[0], `lint.${key}`);
			assert.include(problems[0], code);
		}
	});

	it("loads a manifest that defaults a code about a bundle's content", () => {
		assert.deepStrictEqual(problemsOf(manifestWith({ broken_links: "off", status_missing: "warn" })), []);
	});

	it("lets a profile default every shape code: they are about a body's structure", () => {
		const keys = Object.keys(LintTable.fields).filter((key) => key.startsWith("shape_"));
		assert.lengthOf(keys, 7);
		for (const key of keys) assert.isTrue(PROFILE_MAY_DEFAULT[key as keyof typeof PROFILE_MAY_DEFAULT], key);
		assert.deepStrictEqual(problemsOf(manifestWith(Object.fromEntries(keys.map((key) => [key, "off"])))), []);
	});

	it.effect("leaves the project's own config free to set any code, a denied one included", () =>
		Effect.gen(function* () {
			const config = yield* Schema.decodeUnknownEffect(OkfitConfig)({ lint: { verified_drift: "off" } });
			assert.strictEqual(OkfitConfig.severityFor(config, "verified-drift"), "off");
		}),
	);
});

describe("a profile's overrides", () => {
	const overriding = (override: Record<string, unknown>) => ({
		profile: { name: "recipes", contract: 1 },
		overrides: { all: { files: ["**"], ...override } },
	});

	it("are held to the same list as its [lint]: every denied key is refused, naming the code", () => {
		for (const [key, allowed] of Object.entries(PROFILE_MAY_DEFAULT)) {
			const problems = problemsOf(overriding({ lint: { [key]: "off" } }));
			if (allowed) assert.deepStrictEqual(problems, [], key);
			else {
				assert.lengthOf(problems, 1, key);
				assert.include(problems[0], `overrides.all.lint.${key}`);
				assert.include(problems[0], `"${key.replaceAll("_", "-")}"`);
				assert.include(problems[0], `[overrides.all.lint] ${key}`);
			}
		}
	});

	it("may set content codes", () => {
		assert.deepStrictEqual(problemsOf(overriding({ lint: { broken_links: "off", status_missing: "warn" } })), []);
	});

	it("may select by kind alone", () => {
		const input = {
			profile: { name: "recipes", contract: 1 },
			overrides: { logs: { kinds: ["log"], lint: { broken_links: "off" } } },
		};
		assert.deepStrictEqual(problemsOf(input), []);
	});

	it("must select something, since no other layer of the profile completes them", () => {
		const problems = problemsOf({
			profile: { name: "recipes", contract: 1 },
			overrides: { all: { lint: { broken_links: "off" } } },
		});
		assert.lengthOf(problems, 1);
		assert.include(problems[0], "overrides.all: ");
	});
});
