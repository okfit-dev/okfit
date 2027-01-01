import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { contextTypesEnvelope, describeProfile } from "@okfit/engine";
import { Option } from "effect";
import { humanContextTypes } from "../../src/render/context.js";

const config: OkfitConfig = {
	extensions: {},
	types: {
		Module: {
			description: "A unit of code.",
			guidance: "One per package.\nName it for the package.",
			required: ["resource"],
			fields: {
				resource: { description: "Where the code lives.", kind: "path" },
				layer: { description: "Free text." },
				form: { description: "What sort of unit.", values: { site: "A site.", package: "An npm package." } },
			},
		},
		Note: { require_verified: true },
	},
};

const linesOf = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
	humanContextTypes(
		contextTypesEnvelope({
			bundleRoot: "/repo/okf",
			configPath: null,
			config,
			profileDescription: describeProfile({ config, profile: Option.none(), profileProse: new Set<string>() }),
			names,
		}),
	);

describe("humanContextTypes", () => {
	it("prints a type's guidance on one line and each field with its description and values", () => {
		assert.deepStrictEqual(linesOf(["Module"]).slice(0, 9), [
			"Module  A unit of code.",
			"    guidance: One per package. Name it for the package.",
			"    required: resource",
			"    fields:",
			"      form  What sort of unit.",
			"        site  A site.",
			"        package  An npm package.",
			"      layer  Free text.",
			"      resource (path)  Where the code lives.",
		]);
	});

	it("leaves out what a type does not declare, and puts an empty line between two types", () => {
		const lines = linesOf(["Note", "Module"]);
		const second = lines.indexOf("");
		assert.strictEqual(lines[0], "Module  A unit of code.");
		assert.strictEqual(lines[second + 1], "Note");
		assert.strictEqual(lines[second + 2], "    verified: required");
		assert.isFalse(
			lines.slice(second).some((line) => /guidance:|fields:|required: /.test(line.replace("verified: required", ""))),
		);
	});
});
