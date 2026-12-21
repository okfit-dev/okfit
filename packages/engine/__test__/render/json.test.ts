import { assert, describe, it } from "@effect/vitest";
import { DiagnosticRange } from "@okfit/core";
import { Effect, Schema } from "effect";
import { JsonDiagnostic, JsonEnvelope, json, jsonError } from "../../src/render/json.js";
import type { RenderedDiagnostic } from "../../src/render/sort.js";
import { ENGINE_VERSION } from "../../src/version.js";

const conformance: RenderedDiagnostic = {
	source: "core.conformance",
	file: "a.md",
	code: "type-missing",
	severity: "error",
	message: "missing type",
	range: DiagnosticRange.make({ offset: 0, length: 1, line: 0, character: 0 }),
};
const lintNoRange: RenderedDiagnostic = {
	source: "core.lint",
	file: "",
	code: "config-unknown-key",
	severity: "warning",
	message: "unknown key",
};

describe("json", () => {
	it("a report with a source this okfit does not know still decodes", () => {
		const finding = { source: "from-a-later-okfit", file: "a.md", code: "x", severity: "error", message: "m" };
		assert.strictEqual(Schema.decodeUnknownSync(JsonDiagnostic)(finding).source, "from-a-later-okfit");
		assert.throws(() => Schema.decodeUnknownSync(JsonDiagnostic)({ ...finding, source: 3 }));
	});

	it.effect("builds a fully specified envelope, deepStrictEqual, diagnostics in K-17 sort order", () =>
		Effect.sync(() => {
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: "software-project",
				exitCode: 2,
				concepts: 4,
				diagnostics: [conformance, lintNoRange],
			});
			assert.deepStrictEqual(built, {
				schema: 1,
				okfit_version: "0.1.0",
				engine_version: ENGINE_VERSION,
				producer: "okfit",
				distribution: null,
				okf_version: "0.2",
				root: "/repo/okf",
				profile: "software-project",
				exit_code: 2,
				summary: {
					conformance_errors: 1,
					lint_errors: 0,
					lint_warnings: 1,
					lint_info: 0,
					profile_errors: 0,
					migration_findings: 0,
					concepts: 4,
				},
				// K-17: file "" leads, so lintNoRange (file "") sorts before conformance (file "a.md").
				diagnostics: [
					{
						source: "core.lint",
						file: "",
						code: "config-unknown-key",
						severity: "warning",
						message: "unknown key",
					},
					{
						source: "core.conformance",
						file: "a.md",
						code: "type-missing",
						severity: "error",
						message: "missing type",
						range: conformance.range!,
					},
				],
			});
		}),
	);

	it.effect("a diagnostic with no range has no range key at all in the built envelope", () =>
		Effect.sync(() => {
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 0,
				concepts: 1,
				diagnostics: [lintNoRange],
			});
			assert.isFalse(Object.hasOwn(built.diagnostics[0] ?? {}, "range"));
		}),
	);

	it.effect("a diagnostic with a range keeps it zero-based, untouched", () =>
		Effect.sync(() => {
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 2,
				concepts: 1,
				diagnostics: [conformance],
			});
			assert.strictEqual(built.diagnostics[0]?.range?.offset, 0);
			assert.strictEqual(built.diagnostics[0]?.range?.line, 0);
		}),
	);

	it.effect("Schema.encodeSync(JsonEnvelope) round-trips through Schema.decodeUnknownSync", () =>
		Effect.sync(() => {
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 1,
				concepts: 2,
				diagnostics: [lintNoRange, conformance],
			});
			const wire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(built)));
			assert.deepStrictEqual(Schema.decodeUnknownSync(JsonEnvelope)(wire), built);
		}),
	);

	it.effect("carries engine_version === ENGINE_VERSION and distribution: null by default", () =>
		Effect.sync(() => {
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 0,
				concepts: 0,
				diagnostics: [],
			});
			assert.strictEqual(built.engine_version, ENGINE_VERSION);
			assert.isNull(built.distribution);
		}),
	);

	it.effect("echoes a given distribution unchanged", () =>
		Effect.sync(() => {
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 0,
				concepts: 0,
				diagnostics: [],
				distribution: { name: "@okfit/plugin", version: "0.3.7" },
			});
			assert.deepStrictEqual(built.distribution, { name: "@okfit/plugin", version: "0.3.7" });
		}),
	);
});

describe("jsonError", () => {
	it.effect("tag is the error's _tag when it has one", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(
				jsonError({ _tag: "ConfigPathNotFoundError", message: "config path not found: x" }, "0.1.0"),
				{
					schema: 1,
					okfit_version: "0.1.0",
					engine_version: ENGINE_VERSION,
					distribution: null,
					exit_code: 3,
					error: { tag: "ConfigPathNotFoundError", message: "config path not found: x" },
				},
			);
		}),
	);

	it.effect("echoes a given distribution unchanged", () =>
		Effect.sync(() => {
			const built = jsonError(new Error("boom"), "0.1.0", { name: "@okfit/plugin", version: "0.3.7" });
			assert.deepStrictEqual(built.distribution, { name: "@okfit/plugin", version: "0.3.7" });
		}),
	);

	it.effect("tag falls back to the constructor name when there is no _tag", () =>
		Effect.sync(() => {
			const result = jsonError(new Error("boom"), "0.1.0");
			assert.strictEqual(result.error.tag, "Error");
			assert.strictEqual(result.error.message, "boom");
		}),
	);

	it.effect("falls back to String(error) for a message-less, tag-less value", () =>
		Effect.sync(() => {
			const result = jsonError("plain string failure", "0.1.0");
			assert.strictEqual(result.error.tag, "UnknownError");
			assert.strictEqual(result.error.message, "plain string failure");
		}),
	);

	it.effect("reports okf_version: null for a bundle that declares none, and the envelope still decodes", () =>
		Effect.sync(() => {
			const base = {
				okfitVersion: "0.1.0",
				producer: "okfit",
				root: "/repo/okf",
				profile: null,
				exitCode: 0,
				concepts: 0,
				diagnostics: [],
			} as const;
			const none = json({ ...base, okfVersion: null });
			assert.strictEqual(none.okf_version, null);
			const wire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(none)));
			assert.deepStrictEqual(Schema.decodeUnknownSync(JsonEnvelope)(wire), none);
			// control: a declared version is carried through unchanged
			assert.strictEqual(json({ ...base, okfVersion: "0.3" }).okf_version, "0.3");
		}),
	);

	it.effect("encodes a migrate entry with its fix, counts it in migration_findings, and carries the target", () =>
		Effect.sync(() => {
			const migrate: RenderedDiagnostic = {
				source: "migrate",
				file: "index.md",
				code: "okf-version-older",
				severity: "warning",
				message: 'okf_version "0.2" is older than 0.3',
				fix: "okf-version",
			};
			const built = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 0,
				concepts: 1,
				target: "0.3",
				diagnostics: [migrate, lintNoRange],
			});
			assert.strictEqual(built.target, "0.3");
			assert.strictEqual(built.summary.migration_findings, 1);
			assert.strictEqual(built.summary.lint_warnings, 1);
			assert.deepStrictEqual(
				built.diagnostics.find((d) => d.source === "migrate"),
				{
					source: "migrate",
					file: "index.md",
					code: "okf-version-older",
					severity: "warning",
					message: 'okf_version "0.2" is older than 0.3',
					fix: "okf-version",
				},
			);
			const wire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(built)));
			assert.deepStrictEqual(Schema.decodeUnknownSync(JsonEnvelope)(wire), built);
			// control: without a target there is no `target` key, and the count is 0
			const plain = json({
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: null,
				root: "/repo/okf",
				profile: null,
				exitCode: 0,
				concepts: 0,
				diagnostics: [lintNoRange],
			});
			assert.isFalse(Object.hasOwn(plain, "target"));
			assert.strictEqual(plain.summary.migration_findings, 0);
			assert.isFalse(Object.hasOwn(plain.diagnostics[0] ?? {}, "fix"));
		}),
	);

	it.effect("carries fixes only when given, and they round-trip through the schema", () =>
		Effect.sync(() => {
			const base = {
				okfitVersion: "0.1.0",
				producer: "okfit",
				okfVersion: "0.2",
				root: "/repo/okf",
				profile: null,
				exitCode: 0 as const,
				concepts: 1,
				target: "0.3",
				diagnostics: [lintNoRange],
			};
			const fixes = {
				applied: [{ path: "index.md", fixes: ["okf-version" as const] }],
				refused: [{ file: "index.md", code: "okf-version-older" as const, reason: "edit it by hand" }],
				drifts: ["metrics/revenue"],
				dry_run: true,
			};
			const built = json({ ...base, fixes });
			assert.deepStrictEqual(built.fixes, fixes);
			const wire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(built)));
			assert.deepStrictEqual(Schema.decodeUnknownSync(JsonEnvelope)(wire), built);
			// control: no fixes input, no `fixes` key
			assert.isFalse(Object.hasOwn(json(base), "fixes"));
			// a run over several bundles also names what each did, and round-trips with `by_bundle` intact
			const perBundle = {
				...fixes,
				by_bundle: [{ bundle: "kit", ...fixes }],
			};
			const several = json({ ...base, fixes: perBundle });
			const severalWire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(several)));
			assert.deepStrictEqual(Schema.decodeUnknownSync(JsonEnvelope)(severalWire), several);
			assert.deepStrictEqual((severalWire as { fixes: { by_bundle: unknown } }).fixes.by_bundle, perBundle.by_bundle);
			// a run over one bundle has no `by_bundle` on the wire
			assert.isFalse(Object.hasOwn((wire as { fixes: object }).fixes, "by_bundle"));

			// a bundle whose write failed, and one skipped as read-only, are entries too; the items of the concatenated
			// keys name their bundle
			const empty = { applied: [], refused: [], drifts: [], dry_run: false };
			const withFailures = {
				applied: [{ bundle: "kit", path: "index.md", fixes: ["okf-version" as const] }],
				refused: [{ bundle: "kit", file: "a.md", code: "root-relative-path" as const, reason: "x" }],
				drifts: [],
				dry_run: false,
				by_bundle: [
					{ bundle: "kit", ...empty, failed: { message: "disk full", exit_code: 3, written: ["sub1/x.md"] } },
					{ bundle: "patterns", ...empty, skipped: "read-only" as const },
				],
			};
			const failedBuilt = json({ ...base, fixes: withFailures });
			const failedWire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(failedBuilt)));
			assert.deepStrictEqual(Schema.decodeUnknownSync(JsonEnvelope)(failedWire), failedBuilt);
			assert.deepStrictEqual((failedWire as { fixes: { by_bundle: unknown } }).fixes.by_bundle, withFailures.by_bundle);
			// control: an unknown skip reason is not an entry
			assert.throws(() =>
				Schema.decodeUnknownSync(JsonEnvelope)({
					...(failedWire as object),
					fixes: { ...empty, by_bundle: [{ bundle: "kit", ...empty, skipped: "elsewhere" }] },
				}),
			);
		}),
	);
});
