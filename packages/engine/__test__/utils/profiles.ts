import type { AnyCheck, ProfileApi, ProfileManifest, ProfileRegister } from "@okfit/core";
import type { Layer } from "effect";
import { Effect, Option } from "effect";
import { legacyBuiltins } from "../../src/profiles/legacy.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import type { BuiltinProfile } from "../../src/profiles/resolver.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";

/**
 * A test built-in named `name`: a manifest with one type, one tag and a `[lint]` opinion, and no code. The type and tag
 * are named after the profile so two fixtures differ in what they contribute.
 */
export const fixtureBuiltin = (name: string, overrides: Partial<ProfileManifest> = {}): BuiltinProfile => ({
	manifest: {
		profile: { name, contract: 1 },
		types: { [`${name}-type`]: { description: `A ${name} concept.` } },
		tags: { [`${name}-tag`]: { description: `A ${name} tag.` } },
		lint: { status_missing: "warn" },
		...overrides,
	},
});

/** The resolver over exactly `builtins`. */
export const resolverOver = (builtins: ReadonlyArray<BuiltinProfile>): Layer.Layer<ProfileResolver> =>
	ProfileResolver.layer({ builtins });

/** The resolver the engine suites share: the front ends' list, today `software-project` through the legacy adapter. */
export const testProfiles: Layer.Layer<ProfileResolver> = ProfileResolver.layer({ builtins: legacyBuiltins });

/**
 * `software-project` as the resolver loads it, for a test that pins a bundle with a profile. Each run builds a resolver of
 * its own, so call it once per test and reuse the value: two calls are two loaded profiles, which an engine reads as a change.
 */
export const softwareProject: Effect.Effect<LoadedProfile> = Effect.gen(function* () {
	const resolver = yield* ProfileResolver;
	return Option.getOrThrow(yield* resolver.resolve("software-project"));
}).pipe(Effect.provide(testProfiles));

/** A built-in whose code module registers one probe check, `probe/late`, whose manifest default severity is `warn`. */
export const probe = () => {
	const register: ProfileRegister = (api: ProfileApi) => ({
		checks: [
			api.Check.make({
				id: "probe/late",
				codes: ["probe/late"],
				source: "profile",
				scope: "document",
				status: "implemented",
				kind: "memoized",
				reads: { document: api.Facts.Document },
				run: ({ file }) =>
					Effect.succeed([
						api.Diagnostic.make({
							file: file ?? "a.md",
							code: "probe/late",
							severity: "error",
							message: "late",
						}),
					]),
			}) as AnyCheck,
		],
	});
	return {
		manifest: {
			profile: { name: "probe", contract: 1 },
			codes: { late: { description: "A late finding.", default: "warn" as const } },
			checks: { late: { codes: ["late"], scope: "document" as const, kind: "memoized" as const } },
		},
		register,
	};
};

/**
 * A built-in `fz` whose one document check gives `fz/gate` findings whose message depends on the document's text, and
 * whose manifest declares the code `off` by default: it runs only once the config sets `[lint.fz] gate` to a level.
 */
export const gated = () => {
	const register: ProfileRegister = (api: ProfileApi) => ({
		checks: [
			api.Check.make({
				id: "fz/gate",
				codes: ["fz/gate"],
				source: "profile",
				scope: "document",
				status: "implemented",
				kind: "memoized",
				reads: { document: api.Facts.Document },
				run: ({ file, values }) =>
					Effect.succeed([
						api.Diagnostic.make({
							file: file ?? "a.md",
							code: "fz/gate",
							severity: "error",
							message: `text ${String(
								(values.document as { readonly concept?: { readonly document: { readonly source: string } } }).concept
									?.document.source.length,
							)}`,
						}),
					]),
			}) as AnyCheck,
		],
	});
	return {
		manifest: {
			profile: { name: "fz", contract: 1 },
			codes: { gate: { description: "A gated finding.", default: "off" as const } },
			checks: { gate: { codes: ["gate"], scope: "document" as const, kind: "memoized" as const } },
		},
		register,
	};
};

/** `fz` as the resolver loads it, once per call: pin the one value in every engine of a comparison. */
export const gatedProfile: Effect.Effect<LoadedProfile> = Effect.gen(function* () {
	const resolver = yield* ProfileResolver;
	return Option.getOrThrow(yield* resolver.resolve("fz"));
}).pipe(Effect.provide(ProfileResolver.layer({ builtins: [gated()] })));

/**
 * A built-in `hx` whose one bundle check, `hx/c`, does whatever `run` says: third-party code as the runner meets it. Its
 * `run` gets the `Diagnostic` factory the profile's own `register` receives.
 */
export const hostileBuiltin = (
	run: (api: ProfileApi) => Effect.Effect<ReadonlyArray<unknown>, unknown>,
): BuiltinProfile => ({
	manifest: {
		profile: { name: "hx", contract: 1 },
		codes: { c: { description: "A hostile finding.", default: "error" as const } },
		checks: { c: { codes: ["c"], scope: "bundle" as const, kind: "memoized" as const } },
	},
	register: (api: ProfileApi) => ({
		checks: [
			api.Check.make({
				id: "hx/c",
				codes: ["hx/c"],
				source: "profile",
				scope: "bundle",
				status: "implemented",
				kind: "memoized",
				reads: {},
				run: () => run(api) as Effect.Effect<ReadonlyArray<never>>,
			}) as AnyCheck,
		],
	}),
});

/** Text with an escape sequence, a right-to-left override and a line break: what a profile's prose must not carry to a reader raw. */
export const HOSTILE_PROSE = `${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)} x\ny`;

/**
 * A built-in `hx` that contributes the type `Note` (description, guidance and a field with a value described), the tag
 * `hx-tag` and the code `c`, every description holding {@link HOSTILE_PROSE} after `label`.
 */
export const hostileProseBuiltin = (label: string): BuiltinProfile => ({
	manifest: {
		profile: { name: "hx", contract: 1, description: `${label} ${HOSTILE_PROSE}` },
		types: {
			Note: {
				description: `${label} ${HOSTILE_PROSE}`,
				guidance: `${label} ${HOSTILE_PROSE}`,
				fields: {
					owner: {
						description: `${label} ${HOSTILE_PROSE}`,
						values: { gold: `${label} ${HOSTILE_PROSE}` },
					},
				},
			},
		},
		tags: { "hx-tag": { description: `${label} ${HOSTILE_PROSE}` } },
		codes: { c: { description: `${label} ${HOSTILE_PROSE}`, default: "error" as const } },
	},
});
