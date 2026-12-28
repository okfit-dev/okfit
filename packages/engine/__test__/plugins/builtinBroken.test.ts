import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, PluginDefinition } from "@okfit/core";
import { okfitPlugin } from "@okfit/profiles/builtin";
import { Effect } from "effect";
import { loadPlugin } from "../../src/plugins/load.js";

// The built-in plugin goes through the same loader a third party's does. Its own definition is the baseline here:
// unchanged it loads, and with one field broken each is refused. A loader that stopped looking at a field would let that
// row through.

type Checks = NonNullable<PluginDefinition["checks"]>;
const { checks = () => [], ...data } = okfitPlugin;
const PROFILE = ["profiles", "software-project"] as const;

const cp = String.fromCodePoint;
const ESC = cp(0x1b);
const RLO = cp(0x202e);

/** A deep copy of the definition with `value` set at `path`; the shipped literal is never touched. */
const edited = (path: ReadonlyArray<string | number>, value: unknown): unknown => {
	const copy: unknown = structuredClone(data);
	let at = copy as Record<string | number, unknown>;
	for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
	at[path[path.length - 1] as string | number] = value;
	return { ...(copy as object), checks };
};

const PRESET_SURFACE = [...PROFILE, "docs_presets", 0, "surfaces", 0] as const;

/** The definition with `edit` applied to what its `checks` gives. */
const checking = (edit: (checks: ReadonlyArray<AnyCheck>) => unknown): unknown => ({
	...data,
	checks: ((okfit) => edit(checks(okfit))) as Checks,
});

const patched = (patch: Record<string, unknown>) =>
	checking((given) => given.map((check, index) => (index === 0 ? { ...check, ...patch } : check)));

interface Row {
	readonly label: string;
	readonly definition: unknown;
	readonly code?: "plugin-contract-unsupported";
}

const rows: ReadonlyArray<Row> = [
	{
		label: "a trust code defaulted off in [lint]",
		definition: edited([...PROFILE, "lint", "verified_drift"], "off"),
	},
	{
		label: "a confinement code defaulted off in [lint]",
		definition: edited([...PROFILE, "lint", "symlink_escape"], "off"),
	},
	...(
		[
			["a layout directory that climbs", "../x"],
			["an absolute layout directory", "/abs"],
			["a layout directory with a right-to-left override", `a${RLO}b`],
			["a layout directory with a newline", "a\nb"],
			["a layout directory with a drive", "C:\\x"],
			["a layout directory with a NUL", `a${cp(0)}b`],
		] as const
	).map(([label, directory]) => ({
		label,
		definition: edited([...PROFILE, "layout", "directories", 0, "directory"], directory),
	})),
	...(
		[
			["a preset file that climbs", "../x.md"],
			["an absolute preset file", "/etc/x"],
			["a preset file with an escape character", `a${ESC}.md`],
		] as const
	).map(([label, file]) => ({
		label,
		definition: edited([...PRESET_SURFACE, "file"], file),
	})),
	{
		label: "a preset frontmatter key with an escape character",
		definition: edited([...PRESET_SURFACE, "frontmatter"], { [`k${ESC}`]: "v" }),
	},
	{
		label: "a preset frontmatter value with a newline",
		definition: edited([...PRESET_SURFACE, "frontmatter"], { k: "a\nb" }),
	},
	{
		label: "a preset body with an escape character",
		definition: edited([...PRESET_SURFACE, "body"], `# T${ESC}[31m\n`),
	},
	{
		label: "a preset body with a right-to-left override",
		definition: edited([...PRESET_SURFACE, "body"], `# T${RLO}\n`),
	},
	{
		label: "a code named after a core code",
		definition: edited(["codes", "broken-links"], { description: "x", default: "error" }),
	},
	{
		label: "a contract this okfit does not load",
		definition: edited(["contract"], 2),
		code: "plugin-contract-unsupported",
	},
	{ label: "a check with status planned", definition: patched({ status: "planned" }) },
	{ label: "a check with source core.lint", definition: patched({ source: "core.lint" }) },
	{ label: "a check with a code the plugin does not declare", definition: patched({ codes: ["okfit/nope"] }) },
	{ label: "a check in the namespace of the profile", definition: patched({ id: "software-project/project" }) },
	{
		label: "checks that throw",
		definition: checking(() => {
			throw new Error("boom");
		}),
	},
	{ label: "checks that give nothing", definition: checking(() => undefined) },
];

const load = (definition: unknown) => loadPlugin({ origin: "builtin", definition });

describe("the built-in plugin's own definition through the loader", { timeout: 60_000 }, () => {
	it.effect(
		"control: it loads unchanged, with a preset body of several lines, and with its codes in another order",
		() =>
			Effect.gen(function* () {
				for (const definition of [
					okfitPlugin,
					edited([...PRESET_SURFACE, "body"], "# T\n\nmore\n"),
					edited(["codes"], Object.fromEntries(Object.entries(data.codes ?? {}).reverse())),
				]) {
					const loaded = yield* load(definition);
					assert.strictEqual(loaded.name, "okfit");
					assert.lengthOf(loaded.checks, 2);
				}
			}),
	);

	it.effect("is refused under any other origin: the name is okfit's own", () =>
		Effect.gen(function* () {
			const refused = yield* Effect.flip(loadPlugin({ origin: "path", name: "okfit", definition: okfitPlugin }));
			assert.include(refused.problems.join("\n"), '"okfit" is reserved');
		}),
	);

	for (const row of rows) {
		it.effect(`${row.label} is refused`, () =>
			Effect.gen(function* () {
				const refused = yield* Effect.flip(load(row.definition));
				assert.strictEqual(refused.code, row.code ?? "plugin-unloadable", refused.message);
				assert.isAbove(refused.problems.length, 0);
			}),
		);
	}
});
