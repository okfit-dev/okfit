import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type {
	AnyCheck,
	Diagnostic,
	LoadedBundle,
	OkfitConfig,
	PluginApi,
	PluginDefinition,
	ProfileDefinition,
} from "@okfit/core";
import {
	Check,
	DiagnosticFix,
	DiagnosticRange,
	Diagnostic as DiagnosticValue,
	Plugin,
	ProfileFacts,
} from "@okfit/core";
import { DateTime, Effect, Path } from "effect";
import { Digest } from "effect/crypto";
import { okfitPlugin } from "../../src/okfit/plugin.js";

/** The values a plugin's `checks` receives, as the engine builds them: this package's own copies. */
export const api: PluginApi = {
	contract: Plugin.CONTRACT.current,
	Check,
	Facts: ProfileFacts,
	Diagnostic: DiagnosticValue,
	DiagnosticRange,
	DiagnosticFix,
	Effect,
	Path: Path.Path,
	Digest: Digest.Digest,
};

/** The plugin's checks by their qualified id. */
export const checks: Readonly<Record<string, AnyCheck>> = Object.fromEntries(
	(okfitPlugin.checks?.(api) ?? []).map((check) => [check.id, check]),
);

/** The profile's tables with the types, tags and styles of its plugin, as the partial config a merge takes (`DEFAULTS < profile < file`). */
export const configOf = ({ types, tags, styles }: PluginDefinition, profile: ProfileDefinition): OkfitConfig => ({
	...(profile.concepts === undefined ? {} : { concepts: profile.concepts }),
	...(profile.bundle === undefined ? {} : { bundle: profile.bundle }),
	...(profile.lint === undefined ? {} : { lint: profile.lint }),
	...(profile.markdown === undefined ? {} : { markdown: profile.markdown }),
	...(profile.overrides === undefined ? {} : { overrides: profile.overrides }),
	...(types === undefined ? {} : { types }),
	...(tags === undefined ? {} : { tags }),
	...(styles === undefined ? {} : { styles }),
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
export const projectFindings = (bundle: LoadedBundle) => runCheck("okfit/project", bundle);

const NAME = "software-project";
const profile: ProfileDefinition = okfitPlugin.profiles?.[NAME] ?? {};

/** The profile, as the tests that read its content want it. */
export const softwareProject = {
	name: NAME,
	config: configOf(okfitPlugin, profile),
	layout: profile.layout ?? { directories: [] },
	docsPresets: profile.docs_presets ?? [],
	check: projectFindings,
};
