import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { AnyCheck, Diagnostic, LoadedBundle, OkfitConfig, ProfileApi, ProfileManifest } from "@okfit/core";
import {
	Check,
	DiagnosticFix,
	DiagnosticRange,
	Diagnostic as DiagnosticValue,
	Profile,
	ProfileFacts,
} from "@okfit/core";
import { DateTime, Effect, Path } from "effect";
import { Digest } from "effect/crypto";
import { manifest } from "../../src/software-project/manifest.js";
import register from "../../src/software-project/register.js";

/** The values a profile's `register` receives, as the engine builds them: this package's own copies. */
export const api: ProfileApi = {
	contract: Profile.CONTRACT.current,
	Check,
	Facts: ProfileFacts,
	Diagnostic: DiagnosticValue,
	DiagnosticRange,
	DiagnosticFix,
	Effect,
	Path: Path.Path,
	Digest: Digest.Digest,
};

/** The registered checks by their qualified id. */
export const checks: Readonly<Record<string, AnyCheck>> = Object.fromEntries(
	register(api).checks.map((check) => [check.id, check]),
);

/** The manifest's definition tables as the partial config a merge takes (`DEFAULTS < profile < file`). */
export const configOf = (source: ProfileManifest): OkfitConfig => ({
	...(source.concepts === undefined ? {} : { concepts: source.concepts }),
	...(source.bundle === undefined ? {} : { bundle: source.bundle }),
	...(source.lint === undefined ? {} : { lint: source.lint }),
	...(source.markdown === undefined ? {} : { markdown: source.markdown }),
	...(source.overrides === undefined ? {} : { overrides: source.overrides }),
	...(source.types === undefined ? {} : { types: source.types }),
	...(source.tags === undefined ? {} : { tags: source.tags }),
	...(source.styles === undefined ? {} : { styles: source.styles }),
	extensions: {},
});

/** Runs a registered check over a bundle, with no code `off`: its raw findings. */
export const runCheck = (id: string, bundle: LoadedBundle, off?: ReadonlySet<string>) => {
	const check = checks[id];
	if (check === undefined) throw new Error(`no check "${id}"`);
	return check
		.run({
			root: bundle.root,
			file: undefined,
			values: { bundle },
			now: DateTime.makeUnsafe(0),
			...(off === undefined ? {} : { off }),
		})
		.pipe(Effect.provide(NodeCrypto.layerDigest)) as Effect.Effect<ReadonlyArray<Diagnostic>>;
};

/** The one-Project rule over a bundle: what the profile's `project` check says. */
export const projectFindings = (bundle: LoadedBundle) => runCheck("software-project/project", bundle);

/** The profile, as the tests that read its content want it. */
export const softwareProject = {
	name: manifest.profile.name,
	manifest,
	config: configOf(manifest),
	layout: manifest.layout ?? { directories: [] },
	docsPresets: manifest.docs_presets ?? [],
	check: projectFindings,
};
