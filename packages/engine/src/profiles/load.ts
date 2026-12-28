import type { AnyCheck, LintProfile, OkfitConfig, ProfileManifest, ProfileRegister } from "@okfit/core";
import { Profile } from "@okfit/core";
import { Effect, Option, Result, Schema } from "effect";
import { freezeDeep, freshApi, lineOf, snapshotChecks } from "../plugins/load.js";
import { textOf } from "../plugins/moduleFile.js";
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
 * Where a profile came from: the front end's built-in list, a directory of the project (`[bundle.profile] path`) or a
 * package among the project's dependencies (`[bundle.profile] package`).
 *
 * @public
 */
export type ProfileOrigin = "builtin" | "path" | "package";

/**
 * Whether the profile's code ran: `ran` (its module was registered and its checks are installed), `none` (it has no code, so
 * it declares no checks), `disallowed` (the config switched profile code off) or `untrusted` (the profile lives in a
 * checkout that is not trusted). In the last two the module is never imported and `checks` is empty; the manifest still
 * declares the checks, and `okfit context` lists them with that reason. The loader produces `disallowed` or `untrusted`
 * only when its caller withholds the code (`ProfileSource.codeWithheld`); the resolver withholds it
 * unless the project's config says `[profiles] allow_code = true` (`disallowed`, for the project's own bundle and a mounted
 * one alike) or the bundle sits in a checkout the project's config does not trust (`untrusted`). A built-in profile is never withheld.
 *
 * @public
 */
export const ProfileCodeState = Schema.Literals(["ran", "none", "disallowed", "untrusted"]);
/** @public */
export type ProfileCodeState = typeof ProfileCodeState.Type;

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
	/** Where the profile was read from, as it is shown: a path inside the project or a package name (never absolute). Absent for a built-in. */
	readonly path?: string | undefined;
	/** The profile's code module is not to run: its state is this, `register` is ignored and the declared checks stay unloaded. */
	readonly codeWithheld?: "disallowed" | "untrusted" | undefined;
	/** Freeze the loaded profile deeply, so two bundles that share it share no mutable state. For a profile read from outside the program. */
	readonly freeze?: boolean | undefined;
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
	/** Where the profile was read from, as it is shown (a path inside the project, or a package name); absent for a built-in. */
	readonly path?: string;
	readonly manifest: ProfileManifest;
	/**
	 * The manifest's definition tables (`concepts`, `bundle.non_concepts`, `lint`, `markdown`, `overrides`, `types`,
	 * `tags`) as the partial config merged as `DEFAULTS < profile < file`.
	 */
	readonly config: OkfitConfig;
	/** The checks the profile adds, each under the id the engine runs it by. A constant list. */
	readonly checks: ReadonlyArray<AnyCheck>;
	readonly code: ProfileCodeState;
}

/** The loaded profile as core's unknown lint key functions take it, `undefined` when none is loaded. @internal */
export const lintProfileOf = (profile: Option.Option<LoadedProfile>): LintProfile | undefined =>
	Option.getOrUndefined(
		Option.map(profile, ({ manifest }) => ({
			namespace: manifest.profile.name,
			codes: Object.keys(manifest.codes ?? {}),
		})),
	);

/** The one key the contract check needs: a positive whole number, read apart from every other key of the manifest. */
const ContractOnly = Schema.Struct({
	profile: Schema.Struct({ contract: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) }),
});

/**
 * The contract major and the name of an undecoded manifest, as far as they read. The contract is read on its own, so a
 * manifest written for a later contract is named as such however its `[profile]` table or any other table has changed (a
 * key or a shape this okfit does not know); the name labels a refusal and is `(unnamed)` when the header does not decode
 * as this okfit knows it. Decoded once per load.
 */
const headerOf = (manifest: unknown): { readonly contract: number | undefined; readonly label: string } => {
	const contract = Schema.decodeUnknownResult(ContractOnly)(manifest);
	const header = Schema.decodeUnknownResult(Profile.Header)(manifest);
	return {
		contract: Result.isSuccess(contract) ? contract.success.profile.contract : undefined,
		label: Result.isSuccess(header) ? header.success.profile.name : "(unnamed)",
	};
};

/** The definition tables of a manifest as a partial `OkfitConfig`, in the order the config literals have always used. */
const configOf = (manifest: ProfileManifest): OkfitConfig => ({
	...(manifest.concepts === undefined ? {} : { concepts: manifest.concepts }),
	...(manifest.bundle === undefined ? {} : { bundle: manifest.bundle }),
	...(manifest.lint === undefined ? {} : { lint: manifest.lint }),
	...(manifest.markdown === undefined ? {} : { markdown: manifest.markdown }),
	...(manifest.overrides === undefined ? {} : { overrides: manifest.overrides }),
	...(manifest.styles === undefined ? {} : { styles: manifest.styles }),
	...(manifest.types === undefined ? {} : { types: manifest.types }),
	...(manifest.tags === undefined ? {} : { tags: manifest.tags }),
	extensions: {},
});

/** Whether two lists name the same set of values: order and repeats do not matter. */
const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => {
	const left = new Set(a);
	const right = new Set(b);
	return left.size === right.size && [...left].every((value) => right.has(value));
};

/**
 * Matches the checks a module registered to the manifest's declarations: the same ids (qualified with the profile's
 * name), and for each the same codes, scope, kind and requires (codes and requires as sets: a declared code is qualified
 * with the profile's name, a core code is not). A manifest declares no status and no source, so a registered check is `implemented`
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
			const status = typeof check.status === "object" ? "unavailable" : check.status;
			problems.push(`check "${check.id}" has status "${status}" but a profile's check is "implemented"`);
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

/**
 * A refusal of the profile `profile` for `reason`. The one place a {@link ProfileRejected} is built, so every problem line
 * of every branch is one plain line however it was found (a key the manifest chose, a message the module threw).
 */
const refuse = (profile: string, reason: ProfileRejected["reason"], problems: ReadonlyArray<string>): ProfileRejected =>
	new ProfileRejected({ profile: plainLine(profile), reason, problems: problems.map(plainLine) });

/**
 * Judges the manifest of a profile that has not been loaded: an unsupported `contract` is named as such before the rest of
 * the manifest is judged, then the whole manifest is decoded (strict: an unknown key is a problem). Runs nothing the
 * manifest names, so a caller can refuse a manifest before it imports the module it points at.
 *
 * @internal
 */
export const judgeManifest = (manifest: unknown): Effect.Effect<ProfileManifest, ProfileRejected> =>
	Effect.gen(function* () {
		const { contract, label } = headerOf(manifest);
		if (contract !== undefined && !Profile.supports(contract)) {
			const [lowest, highest] = Profile.CONTRACT.supported;
			return yield* refuse(label, "contract-unsupported", [
				`the profile was written for contract ${contract}; this okfit supports ${
					lowest === highest ? `${lowest}` : `${lowest} to ${highest}`
				}`,
			]);
		}
		const decoded = Profile.decodeManifest(manifest);
		if (Result.isFailure(decoded)) {
			return yield* refuse(label, "manifest-invalid", decoded.failure.map(lineOf));
		}
		return decoded.success;
	});

/**
 * What `register` answered, read once into plain values: its checks as copies (so a getter or a Proxy the module handed
 * back is read here and never again), or why the answer is not `{ checks: [...] }` of checks the loader can match. Throws
 * when the module's own object throws while it is read; the caller turns that into a refusal.
 */
const inspectRegistered = (
	value: unknown,
): { readonly problem: string } | { readonly checks: ReadonlyArray<AnyCheck> } => {
	const listed =
		typeof value === "object" && value !== null ? (value as { readonly checks?: unknown }).checks : undefined;
	return Array.isArray(listed)
		? snapshotChecks(listed, "register")
		: { problem: "register did not return { checks: [...] }" };
};

/**
 * The one way a profile loads: judge the manifest (the contract, then the whole decode), then, when the profile has code, call its
 * `register(api)` and match the checks it returns to the manifest. Any difference refuses the profile whole with
 * {@link ProfileRejected}. Total over a module that hands back hostile objects: what it returns is read once, inside one
 * guard, so a throwing getter or a Proxy is a `code-failed` refusal.
 *
 * @public
 */
export const loadProfile = (source: ProfileSource): Effect.Effect<LoadedProfile, ProfileRejected> =>
	Effect.gen(function* () {
		const manifest = yield* judgeManifest(source.manifest);
		const name = manifest.profile.name;
		const declares = Object.keys(manifest.checks ?? {}).length > 0;
		const register = source.codeWithheld === undefined ? source.register : undefined;
		let checks: ReadonlyArray<AnyCheck> = [];
		let code: ProfileCodeState = "none";
		if (register !== undefined) {
			const registered: unknown = yield* Effect.try({
				// A copy nobody else holds, frozen: a module that assigns to what it is given throws, and is refused.
				try: () => register(freshApi()),
				catch: (cause) => refuse(name, "code-failed", [`register threw: ${textOf(cause)}`]),
			});
			const inspected = yield* Effect.try({
				try: () => {
					const answer = inspectRegistered(registered);
					return "problem" in answer
						? answer
						: { checks: answer.checks, problems: mismatches(manifest, answer.checks) };
				},
				catch: (cause) => refuse(name, "code-failed", [`what register returned could not be read: ${textOf(cause)}`]),
			});
			if ("problem" in inspected) return yield* refuse(name, "code-failed", [inspected.problem]);
			if (inspected.problems.length > 0) return yield* refuse(name, "checks-mismatch", inspected.problems);
			checks = inspected.checks;
			code = "ran";
		} else if (source.codeWithheld !== undefined) {
			code = source.codeWithheld;
		} else if (declares) {
			return yield* refuse(name, "checks-mismatch", [
				"the manifest declares [checks] but the profile has no code module",
			]);
		}
		const loaded: LoadedProfile = {
			name,
			origin: source.origin,
			...(source.path === undefined ? {} : { path: source.path }),
			manifest,
			config: configOf(manifest),
			checks: source.freeze === true ? Object.freeze(checks.map((check) => Object.freeze(check))) : checks,
			code,
		};
		return source.freeze === true ? freezeDeep(loaded) : loaded;
	});
