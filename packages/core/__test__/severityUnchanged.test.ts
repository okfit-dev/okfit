import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Effect, Schema } from "effect";
import type { LintCode } from "../src/Diagnostic.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import type { ProfileCode } from "../src/ProfileCode.js";
import { FROZEN_LEVELS, oracleSeverity } from "./utils/severityOracle.js";

// An existing valid config resolves to exactly the severities it had before families and overrides (lane E3). The oracle is
// a frozen copy of the old rule, so this file must pass unedited before and after that lane.

const LEVELS = ["off", "info", "warn", "error"] as const;
const CORE = Object.keys(FROZEN_LEVELS).map((key) => key.replaceAll("_", "-") as LintCode);
const DECLARED = { "missing-photo": { default: "warn" }, "slow-render": { default: "off" } } as const;
const OWNED = [
	"recipes/missing-photo",
	"recipes/slow-render",
	"recipes/undeclared",
	"software-project/publication-drift",
] as const;

const decode = Schema.decodeUnknownEffect(OkfitConfig);
const repository = readFileSync(new URL("../../../.config/okfit.toml", import.meta.url), "utf8");

/** Raw documents an okfit before this lane decodes with no error, each alone. */
const CONFIGS: Readonly<Record<string, string>> = {
	empty: "",
	repository,
	"no types": '[lint]\nunknown_type = "error"\n',
	types: '[types.Note]\n[lint]\nunknown_type = "warn"\nstale = "off"\n',
	"a profile's table": '[lint.recipes]\nmissing_photo = "error"\nslow_render = "info"\n',
	"a profile's table with a key named default":
		'[lint.recipes]\ndefault = "off"\n[lint.software-project]\ndefault = "off"\n',
	"another profile's table": '[lint.cooking]\nmissing_photo = "off"\ndefault = "off"\n',
	"a table named markdown": '[lint.markdown]\nline_length = "warn"\n[lint]\nbroken_links = "error"\n',
	"a stray key": '[lint]\nbrokn_links = "off"\nbroken_links = "info"\n',
};

const agrees = (config: OkfitConfig, where: string) => {
	for (const code of CORE)
		assert.strictEqual(OkfitConfig.severityFor(config, code), oracleSeverity(config, code), `${where}: ${code}`);
	for (const code of OWNED) {
		assert.strictEqual(
			OkfitConfig.severityFor(config, code as ProfileCode),
			oracleSeverity(config, code),
			`${where}: ${code}`,
		);
		assert.strictEqual(
			OkfitConfig.severityFor(config, code as ProfileCode, DECLARED),
			oracleSeverity(config, code, DECLARED),
			`${where}: ${code}, declared`,
		);
	}
};

describe("an existing config keeps its severities", () => {
	for (const [name, text] of Object.entries(CONFIGS)) {
		it.effect(`${name}: alone, over the defaults and under a local layer`, () =>
			Effect.gen(function* () {
				const alone = yield* decode(yield* Toml.parse(text));
				const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, alone);
				agrees(alone, "alone");
				agrees(merged, "over the defaults");
				agrees(
					OkfitConfig.merge(
						merged,
						yield* decode({ lint: { broken_links: "off", recipes: { missing_photo: "info" } } }),
					),
					"local",
				);
			}),
		);
	}

	it("each core key at each level moves its own code and no other", () => {
		for (const key of Object.keys(FROZEN_LEVELS))
			for (const level of LEVELS)
				agrees(
					{ ...OkfitConfig.DEFAULTS, types: { Note: {} }, lint: { ...OkfitConfig.DEFAULTS.lint, [key]: level } },
					`${key} = ${level}`,
				);
	});

	it("a key of [lint.markdown] sets its code, as it does today", () => {
		const config: OkfitConfig = { ...OkfitConfig.DEFAULTS, lint: { markdown: { line_length: "warn" } } };
		assert.strictEqual(OkfitConfig.severityFor(config, "markdown/line-length" as ProfileCode), "warning");
	});

	it("holds sixty-three codes", () => assert.lengthOf(CORE, 63));
});
