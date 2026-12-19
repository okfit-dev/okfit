import type { AnyCheck, LoadedBundle, OkfitConfig, ProfileApi, ProfileManifest, ProfileRegister } from "@okfit/core";
import { Check, Diagnostic, DiagnosticRange, Facts, Profile } from "@okfit/core";
import type { DocsPreset, ProfileDiagnostic } from "@okfit/profiles";
import { Effect, Path, Result, Schema } from "effect";
import { Digest } from "effect/crypto";

/**
 * A profile whose manifest or code module was refused whole. `profile` names it (the manifest's own name when it
 * decoded, else a label the caller chose), `reason` says which step refused it and `problems` lists what was wrong,
 * one plain line each, in the order found.
 *
 * @public
 */
export class ProfileRejected extends Schema.TaggedError<ProfileRejected>()("ProfileRejected", {
	profile: Schema.String,
	reason: Schema.Literals(["manifest-invalid", "contract-unsupported", "code-failed", "checks-mismatch"]),
	problems: Schema.Array(Schema.String),
}) {
	override get message(): string {
		return `profile "${this.profile}" was refused (${this.reason}): ${this.problems.join("; ")}`;
	}
}

/**
 * LEGACY (Task 5 deletes this interface, `LoadedProfile.legacy` and `ProfileSource.legacy`): what today's
 * `@okfit/profiles` `Profile` carries that the contract does not yet hold. `checks` are installed as they are (their ids
 * are bare, so the matching of a module's checks to the manifest does not apply to them), `check` is the Project rule
 * that still runs as a fact, and `docsPresets` is read by `describe_vocabulary` in its typed form.
 *
 * @public
 */
export interface LegacyParts {
	readonly checks: ReadonlyArray<AnyCheck>;
	readonly check: (bundle: LoadedBundle) => ReadonlyArray<ProfileDiagnostic>;
	readonly docsPresets: ReadonlyArray<DocsPreset>;
}

/**
 * Where a profile came from. Only the built-in list exists so far.
 *
 * @public
 */
export type ProfileOrigin = "builtin";

/**
 * Whether the profile's code ran: `ran` (its module was registered and its checks are installed) or `none` (it has no
 * code, so it declares no checks).
 *
 * @public
 */
export type ProfileCodeState = "ran" | "none";

/**
 * What the loader is given: a profile found, not yet decoded. `manifest` is a parsed manifest document (a TOML value, or
 * a built-in's literal); `register` is the code module's default export, absent for a profile with no code.
 *
 * @public
 */
export interface ProfileSource {
	readonly origin: ProfileOrigin;
	readonly manifest: unknown;
	readonly register?: ProfileRegister | undefined;
	/** LEGACY (Task 5 deletes it): today's `Profile` parts, for a built-in loaded through the adapter. */
	readonly legacy?: LegacyParts | undefined;
}

/**
 * A profile that loaded: its decoded manifest, the definitions it contributes as a partial config, and the checks it
 * adds to the built-in ones. A loaded profile is a constant: the resolver hands out the one value for a name, so two
 * bundles that share a profile hold the same object.
 *
 * @public
 */
export interface LoadedProfile {
	/** The manifest's `[profile] name`: what a report names. */
	readonly name: string;
	readonly origin: ProfileOrigin;
	readonly manifest: ProfileManifest;
	/** The manifest's definition tables (`concepts`, `bundle.non_concepts`, `lint`, `types`, `tags`) as the partial config merged as `DEFAULTS < profile < file`. */
	readonly config: OkfitConfig;
	/** The checks the profile adds, each under the id the engine runs it by. A constant list. */
	readonly checks: ReadonlyArray<AnyCheck>;
	readonly code: ProfileCodeState;
	/** LEGACY (Task 5 deletes it): present for a built-in loaded through the adapter. */
	readonly legacy?: LegacyParts | undefined;
}

/** `[profile] contract` of an undecoded manifest, when it is an integer: read first so an unsupported major is named as such. */
const contractOf = (manifest: unknown): number | undefined => {
	const header = Schema.decodeUnknownResult(Profile.Header)(manifest);
	return Result.isSuccess(header) ? header.success.profile.contract : undefined;
};

/** The profile's name as far as it can be read, for a refusal's label. */
const labelOf = (manifest: unknown): string => {
	const header = Schema.decodeUnknownResult(Profile.Header)(manifest);
	return Result.isSuccess(header) ? header.success.profile.name : "(unnamed)";
};

/** The definition tables of a manifest as a partial `OkfitConfig`, in the order the config literals have always used. */
const configOf = (manifest: ProfileManifest): OkfitConfig => ({
	...(manifest.concepts === undefined ? {} : { concepts: manifest.concepts }),
	...(manifest.bundle === undefined ? {} : { bundle: manifest.bundle }),
	...(manifest.lint === undefined ? {} : { lint: manifest.lint }),
	...(manifest.types === undefined ? {} : { types: manifest.types }),
	...(manifest.tags === undefined ? {} : { tags: manifest.tags }),
	extensions: {},
});

/**
 * The values of the running okfit that a profile's `register` receives. Built from this engine's own copies of
 * `@okfit/core` and `effect`, so an Effect a check builds with them is one the runner can run.
 */
const api: ProfileApi = {
	contract: Profile.CONTRACT.current,
	Check,
	Facts,
	Diagnostic,
	DiagnosticRange,
	Effect,
	Path: Path.Path,
	Digest: Digest.Digest,
};

/** One line of a problem list: where, then what. */
const lineOf = (problem: { readonly path: ReadonlyArray<string | number>; readonly message: string }): string =>
	problem.path.length === 0 ? problem.message : `${problem.path.join(".")}: ${problem.message}`;

/**
 * Matches the checks a module registered to the manifest's declarations: the same ids (qualified with the profile's
 * name), and for each the same codes (a legacy code bare, any other declared code qualified), scope, kind and requires.
 * Every difference is a problem; an empty list is a match.
 */
const mismatches = (manifest: ProfileManifest, checks: ReadonlyArray<AnyCheck>): ReadonlyArray<string> => {
	const problems: Array<string> = [];
	const name = manifest.profile.name;
	const declared = new Map<string, NonNullable<ProfileManifest["checks"]>[string]>(
		Object.entries(manifest.checks ?? {}).map(([local, declaration]) => [Profile.qualify(name, local), declaration]),
	);
	const seen = new Set<string>();
	for (const check of checks) {
		if (seen.has(check.id)) {
			problems.push(`check "${check.id}" is registered twice`);
			continue;
		}
		seen.add(check.id);
		const declaration = declared.get(check.id);
		if (declaration === undefined) {
			problems.push(`check "${check.id}" is registered by the module but not declared in [checks]`);
			continue;
		}
		const codes = Profile.resolveCodes(manifest, declaration.codes);
		if (codes.length !== check.codes.length || codes.some((code, at) => check.codes[at] !== code)) {
			problems.push(`check "${check.id}" emits [${check.codes.join(", ")}] but declares [${codes.join(", ")}]`);
		}
		if (check.scope !== declaration.scope) {
			problems.push(`check "${check.id}" has scope "${check.scope}" but declares "${declaration.scope}"`);
		}
		if (check.kind !== declaration.kind) {
			problems.push(`check "${check.id}" is ${check.kind} but declares ${declaration.kind}`);
		}
		const requires = [...(check.requires ?? [])].toSorted();
		const declaredRequires = [...(declaration.requires ?? [])].toSorted();
		if (requires.length !== declaredRequires.length || requires.some((state, at) => declaredRequires[at] !== state)) {
			problems.push(
				`check "${check.id}" requires [${requires.join(", ")}] but declares [${declaredRequires.join(", ")}]`,
			);
		}
	}
	for (const id of declared.keys()) {
		if (!seen.has(id)) problems.push(`check "${id}" is declared in [checks] but the module did not register it`);
	}
	return problems;
};

/**
 * The one way a profile loads: decode the manifest (an unsupported `contract` is named as such before the rest of the
 * manifest is judged), then, when the profile has code, call its `register(api)` and match the checks it returns to the
 * manifest. Any difference refuses the profile whole with {@link ProfileRejected}.
 *
 * A source with `legacy` parts installs those checks as they are, and does not call `register`.
 *
 * @public
 */
export const loadProfile = (source: ProfileSource): Effect.Effect<LoadedProfile, ProfileRejected> =>
	Effect.gen(function* () {
		const contract = contractOf(source.manifest);
		if (contract !== undefined && !Profile.supports(contract)) {
			const [lowest, highest] = Profile.CONTRACT.supported;
			return yield* new ProfileRejected({
				profile: labelOf(source.manifest),
				reason: "contract-unsupported",
				problems: [
					`the profile was written for contract ${contract}; this okfit supports ${
						lowest === highest ? `${lowest}` : `${lowest} to ${highest}`
					}`,
				],
			});
		}
		const decoded = Profile.decodeManifest(source.manifest);
		if (Result.isFailure(decoded)) {
			return yield* new ProfileRejected({
				profile: labelOf(source.manifest),
				reason: "manifest-invalid",
				problems: decoded.failure.map(lineOf),
			});
		}
		const manifest = decoded.success;
		const name = manifest.profile.name;
		const declares = Object.keys(manifest.checks ?? {}).length > 0;
		const { legacy, register } = source;
		let checks: ReadonlyArray<AnyCheck> = [];
		let code: ProfileCodeState = "none";
		if (legacy !== undefined) {
			checks = legacy.checks;
			code = checks.length > 0 ? "ran" : "none";
		} else if (register !== undefined) {
			const registered = yield* Effect.try({
				try: () => register(api),
				catch: (cause) =>
					new ProfileRejected({
						profile: name,
						reason: "code-failed",
						problems: [`register threw: ${cause instanceof Error ? cause.message : String(cause)}`],
					}),
			});
			const problems = mismatches(manifest, registered.checks);
			if (problems.length > 0) {
				return yield* new ProfileRejected({ profile: name, reason: "checks-mismatch", problems });
			}
			checks = registered.checks;
			code = "ran";
		} else if (declares) {
			return yield* new ProfileRejected({
				profile: name,
				reason: "checks-mismatch",
				problems: ["the manifest declares [checks] but the profile has no code module"],
			});
		}
		return {
			name,
			origin: source.origin,
			manifest,
			config: configOf(manifest),
			checks,
			code,
			...(legacy === undefined ? {} : { legacy }),
		};
	});
