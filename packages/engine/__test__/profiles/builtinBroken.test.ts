import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, ProfileManifest, ProfileRegister } from "@okfit/core";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import { Effect, Option } from "effect";
import { loadProfile } from "../../src/profiles/load.js";

// The built-in `software-project` goes through the same loader a third party's profile does. Its own documents (the
// manifest and the code module) are the baseline here: unchanged they load, and with one field broken each is refused,
// for the reason the row names. A loader that stopped looking at a field would let that row through.

const [shipped] = BUILTIN_PROFILES;
const builtin = Option.getOrThrow(Option.fromNullishOr(shipped));
const register: ProfileRegister = Option.getOrThrow(Option.fromNullishOr(builtin.register));
const manifest: ProfileManifest = builtin.manifest;

const cp = String.fromCodePoint;
const ESC = cp(0x1b);
const RLO = cp(0x202e);

/** A deep copy of the manifest with `value` set at `path`; the shipped literal is never touched. */
const edited = (path: ReadonlyArray<string | number>, value: unknown): unknown => {
	const copy: unknown = structuredClone(manifest);
	let at = copy as Record<string | number, unknown>;
	for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
	at[path[path.length - 1] as string | number] = value;
	return copy;
};

const PRESET_SURFACE = ["docs_presets", 0, "surfaces", 0] as const;

/** The module with `edit` applied to what `register` returns. */
const registering =
	(edit: (checks: ReadonlyArray<AnyCheck>) => ReadonlyArray<unknown>): ProfileRegister =>
	(api) => ({ checks: edit(register(api).checks) as ReadonlyArray<AnyCheck> });

const refusal = (source: Parameters<typeof loadProfile>[0]) =>
	Effect.map(Effect.flip(loadProfile(source)), (rejected) => ({
		reason: rejected.reason,
		problems: rejected.problems.join("\n"),
	}));

interface Row {
	readonly label: string;
	readonly manifest: unknown;
	readonly register?: ProfileRegister;
	readonly reason: "manifest-invalid" | "contract-unsupported" | "code-failed" | "checks-mismatch";
}

const rows: ReadonlyArray<Row> = [
	{
		label: "a trust code defaulted off in [lint]",
		manifest: edited(["lint", "verified_drift"], "off"),
		reason: "manifest-invalid",
	},
	{
		label: "a confinement code defaulted off in [lint]",
		manifest: edited(["lint", "symlink_escape"], "off"),
		reason: "manifest-invalid",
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
		manifest: edited(["layout", "directories", 0, "directory"], directory),
		reason: "manifest-invalid" as const,
	})),
	...(
		[
			["a preset file that climbs", "../x.md"],
			["an absolute preset file", "/etc/x"],
			["a preset file with an escape character", `a${ESC}.md`],
		] as const
	).map(([label, file]) => ({
		label,
		manifest: edited([...PRESET_SURFACE, "file"], file),
		reason: "manifest-invalid" as const,
	})),
	{
		label: "a preset frontmatter key with an escape character",
		manifest: edited([...PRESET_SURFACE, "frontmatter"], { [`k${ESC}`]: "v" }),
		reason: "manifest-invalid",
	},
	{
		label: "a preset frontmatter value with a newline",
		manifest: edited([...PRESET_SURFACE, "frontmatter"], { k: "a\nb" }),
		reason: "manifest-invalid",
	},
	{
		label: "a preset body with an escape character",
		manifest: edited([...PRESET_SURFACE, "body"], `# T${ESC}[31m\n`),
		reason: "manifest-invalid",
	},
	{
		label: "a preset body with a right-to-left override",
		manifest: edited([...PRESET_SURFACE, "body"], `# T${RLO}\n`),
		reason: "manifest-invalid",
	},
	{
		label: "a code named after a core code",
		manifest: edited(["codes", "broken-links"], { description: "x", default: "error" }),
		reason: "manifest-invalid",
	},
	{
		label: "a contract this okfit does not load",
		manifest: edited(["profile", "contract"], 2),
		reason: "contract-unsupported",
	},
	{
		label: "a check the module did not register",
		manifest: edited(["checks", "extra"], { codes: ["publication-drift"], scope: "bundle", kind: "memoized" }),
		reason: "checks-mismatch",
	},
	{
		label: "a module check with status planned",
		manifest,
		register: registering((checks) =>
			checks.map((check, index) => (index === 0 ? { ...check, status: "planned" } : check)),
		),
		reason: "checks-mismatch",
	},
	{
		label: "a module check with source core.lint",
		manifest,
		register: registering((checks) =>
			checks.map((check, index) => (index === 0 ? { ...check, source: "core.lint" } : check)),
		),
		reason: "checks-mismatch",
	},
	{
		label: "a module check with a code the manifest does not declare for it",
		manifest,
		register: registering((checks) =>
			checks.map((check, index) => (index === 0 ? { ...check, codes: [...check.codes, "broken-links"] } : check)),
		),
		reason: "checks-mismatch",
	},
	{
		label: "a module that registers a check the manifest does not declare",
		manifest,
		register: registering((checks) => [...checks, { ...(checks[0] as AnyCheck), id: "software-project/extra" }]),
		reason: "checks-mismatch",
	},
	{
		label: "a module whose register throws",
		manifest,
		register: () => {
			throw new Error("boom");
		},
		reason: "code-failed",
	},
	{
		label: "a module whose register returns nothing",
		manifest,
		register: (() => undefined) as unknown as ProfileRegister,
		reason: "code-failed",
	},
];

describe("the built-in profile's own documents through the loader", { timeout: 60_000 }, () => {
	it.effect("control: the unchanged manifest and module load", () =>
		Effect.gen(function* () {
			const loaded = yield* loadProfile({ origin: "builtin", manifest, register });
			assert.strictEqual(loaded.name, "software-project");
			assert.strictEqual(loaded.code, "ran");
			assert.deepStrictEqual(
				loaded.checks.map((check) => check.id),
				["software-project/project", "software-project/publications"],
			);
		}),
	);

	it.effect("control: a preset body with a newline, and the codes in another order, still load", () =>
		Effect.gen(function* () {
			const newline = edited([...PRESET_SURFACE, "body"], "# T\n\nmore\n");
			const reordered = edited(["codes"], Object.fromEntries(Object.entries(manifest.codes ?? {}).reverse()));
			for (const document of [newline, reordered]) {
				const loaded = yield* loadProfile({ origin: "builtin", manifest: document, register });
				assert.strictEqual(loaded.name, "software-project");
			}
		}),
	);

	for (const row of rows) {
		it.effect(`${row.label} is refused as ${row.reason}`, () =>
			Effect.gen(function* () {
				const refused = yield* refusal({
					origin: "builtin",
					manifest: row.manifest,
					register: row.register ?? register,
				} as Parameters<typeof loadProfile>[0]);
				assert.strictEqual(refused.reason, row.reason, refused.problems);
				assert.isAbove(refused.problems.length, 0);
			}),
		);
	}
});
