import type { AnyCheck, LoadedBundle, OkfitConfig, ProfileApi, ProfileManifest, ProfileRegister } from "@okfit/core";
import { Check, Diagnostic, DiagnosticRange, Facts, Profile } from "@okfit/core";
import type { DocsPreset, ProfileDiagnostic } from "@okfit/profiles";
import { Effect, Path, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { plainLine } from "../render/plainLine.js";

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
	/** The bare legacy codes other profiles of the same set already lend, each with the profile that lends it. */
	readonly lentBy?: ReadonlyMap<string, string> | undefined;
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

/**
 * The `[profile]` table of an undecoded manifest, as far as it reads: its `contract` is read first so an unsupported
 * major is named as such, and its name labels a refusal. Decoded once per load.
 */
const headerOf = (manifest: unknown): { readonly contract: number | undefined; readonly label: string } => {
	const header = Schema.decodeUnknownResult(Profile.Header)(manifest);
	return Result.isSuccess(header)
		? { contract: header.success.profile.contract, label: header.success.profile.name }
		: { contract: undefined, label: "(unnamed)" };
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

/** Whether two lists name the same set of values: order and repeats do not matter. */
const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => {
	const left = new Set(a);
	const right = new Set(b);
	return left.size === right.size && [...left].every((value) => right.has(value));
};

/**
 * Matches the checks a module registered to the manifest's declarations: the same ids (qualified with the profile's
 * name), and for each the same codes, scope, kind and requires (codes and requires as sets: a legacy code is bare, any
 * other declared code qualified). A manifest declares no status and no source, so a registered check is `implemented`
 * and its source is `profile`: a profile's check never claims core's. Every difference is a problem; an empty list is a
 * match.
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
		if (!sameSet(codes, check.codes)) {
			problems.push(`check "${check.id}" emits [${check.codes.join(", ")}] but declares [${codes.join(", ")}]`);
		}
		if (check.scope !== declaration.scope) {
			problems.push(`check "${check.id}" has scope "${check.scope}" but declares "${declaration.scope}"`);
		}
		if (check.kind !== declaration.kind) {
			problems.push(`check "${check.id}" is ${check.kind} but declares ${declaration.kind}`);
		}
		const requires = check.requires ?? [];
		const declaredRequires = declaration.requires ?? [];
		if (!sameSet(requires, declaredRequires)) {
			problems.push(
				`check "${check.id}" requires [${requires.join(", ")}] but declares [${declaredRequires.join(", ")}]`,
			);
		}
		if (check.status !== "implemented") {
			problems.push(`check "${check.id}" has status "${check.status}" but a profile's check is "implemented"`);
		}
		if (check.source !== "profile") {
			problems.push(`check "${check.id}" has source "${check.source}" but a profile's check is "profile"`);
		}
	}
	for (const id of declared.keys()) {
		if (!seen.has(id)) problems.push(`check "${id}" is declared in [checks] but the module did not register it`);
	}
	return problems;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** What a thrown or returned value says, as one plain line: total, because a profile's code may throw anything. */
const textOf = (found: unknown): string => {
	try {
		return plainLine(found instanceof Error ? found.message : String(found));
	} catch {
		return "a value with no text form";
	}
};

/**
 * Why what `register` returned is not `{ checks: [...] }` of checks the loader can match, or `undefined` when it is: a
 * module is third-party code, so its answer is checked as data before the manifest is compared with it.
 */
const registeredProblem = (value: unknown): string | undefined => {
	if (!isRecord(value) || !Array.isArray(value.checks)) return "register did not return { checks: [...] }";
	for (const check of value.checks) {
		if (!isRecord(check) || typeof check.id !== "string") return "register returned a check with no string id";
		if (!Array.isArray(check.codes) || check.codes.some((code) => typeof code !== "string"))
			return `register returned the check "${plainLine(check.id)}" with no list of codes`;
	}
	return undefined;
};

/** The bare legacy codes a manifest lends its profile. */
const lentBy = (manifest: ProfileManifest): ReadonlyArray<string> =>
	Object.entries(manifest.codes ?? {})
		.filter(([, declaration]) => declaration.legacy === true)
		.map(([code]) => code);

/**
 * The bare legacy codes `manifests` lend, each with the profile that lends it first: what a set hands the loader of its
 * next profile, so a code lent twice is refused in the second.
 *
 * @internal
 */
export const lentCodesOf = (manifests: ReadonlyArray<ProfileManifest>): ReadonlyMap<string, string> => {
	const lent = new Map<string, string>();
	for (const manifest of manifests) {
		for (const code of lentBy(manifest)) if (!lent.has(code)) lent.set(code, manifest.profile.name);
	}
	return lent;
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
		const { contract, label } = headerOf(source.manifest);
		if (contract !== undefined && !Profile.supports(contract)) {
			const [lowest, highest] = Profile.CONTRACT.supported;
			return yield* new ProfileRejected({
				profile: label,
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
				profile: label,
				reason: "manifest-invalid",
				problems: decoded.failure.map(lineOf),
			});
		}
		const manifest = decoded.success;
		const name = manifest.profile.name;
		const taken = lentBy(manifest).flatMap((code) => {
			const owner = source.lentBy?.get(code);
			return owner === undefined ? [] : [`codes.${code}: the bare code is already lent to profile "${owner}"`];
		});
		if (taken.length > 0)
			return yield* new ProfileRejected({ profile: name, reason: "manifest-invalid", problems: taken });
		const declares = Object.keys(manifest.checks ?? {}).length > 0;
		const { legacy, register } = source;
		let checks: ReadonlyArray<AnyCheck> = [];
		let code: ProfileCodeState = "none";
		if (legacy !== undefined) {
			checks = legacy.checks;
			code = checks.length > 0 ? "ran" : "none";
		} else if (register !== undefined) {
			const registered: unknown = yield* Effect.try({
				try: () => register(api),
				catch: (cause) =>
					new ProfileRejected({
						profile: name,
						reason: "code-failed",
						problems: [`register threw: ${textOf(cause)}`],
					}),
			});
			const unusable = registeredProblem(registered);
			if (unusable !== undefined) {
				return yield* new ProfileRejected({ profile: name, reason: "code-failed", problems: [unusable] });
			}
			const modules = (registered as { readonly checks: ReadonlyArray<AnyCheck> }).checks;
			const problems = mismatches(manifest, modules).map(plainLine);
			if (problems.length > 0) {
				return yield* new ProfileRejected({ profile: name, reason: "checks-mismatch", problems });
			}
			checks = modules;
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
