import { Diagnostic, DiagnosticRange } from "@okfit/core";
import { Schema } from "effect";
import type { MigrationFinding } from "../../src/migrate/findings.js";
import type { JsonBundle } from "../../src/render/json.js";
import { JsonEnvelope, json } from "../../src/render/json.js";
import { collect } from "../../src/render/sort.js";

/**
 * The input of the stored single-bundle envelope (`fixtures/json/single-bundle-envelope.json`): every diagnostic source,
 * a range, a `fix`, a `target` and the `fixes` block, so a change to any existing key shows in the comparison.
 */
export const singleBundleEnvelope = (
	extra: {
		/** Stamped on every diagnostic, as a run over a bundle set does. */
		readonly bundle?: string;
		readonly bundles?: ReadonlyArray<JsonBundle>;
		readonly configSources?: ReadonlyArray<{ readonly path: string; readonly tier: string }>;
	} = {},
): Record<string, unknown> => {
	const range = DiagnosticRange.make({ offset: 12, length: 4, line: 2, character: 3 });
	const conformance = [
		Diagnostic.make({ file: "a.md", code: "type-missing", severity: "error", message: "missing type", range }),
	];
	const lint = [
		Diagnostic.make({ file: "", code: "config-unknown-key", severity: "warning", message: "unknown key" }),
		Diagnostic.make({ file: "b.md", code: "broken-links", severity: "info", message: "broken link" }),
	];
	const profile = [
		Diagnostic.make({ file: "", code: "software-project/project-missing", severity: "error", message: "no project" }),
	];
	const migration: ReadonlyArray<MigrationFinding> = [
		{
			file: "index.md",
			code: "okf-version-older",
			severity: "info",
			message: "older version",
			fix: "okf-version",
		},
	];
	const envelope = json({
		okfitVersion: "0.1.0",
		producer: "okfit",
		okfVersion: "0.3",
		root: "/repo/okf",
		profile: "software-project",
		exitCode: 2,
		concepts: 4,
		target: "0.3",
		fixes: {
			applied: [{ path: "index.md", fixes: ["okf-version"] }],
			refused: [],
			drifts: ["a"],
			dry_run: false,
		},
		diagnostics: collect(conformance, lint, profile, migration, extra.bundle),
		...(extra.bundles === undefined ? {} : { bundles: extra.bundles }),
		...(extra.configSources === undefined ? {} : { configSources: extra.configSources }),
	});
	return JSON.parse(JSON.stringify(Schema.encodeSync(JsonEnvelope)(envelope)));
};
