import type { AnyCheck, OkfitConfig, ProfileApi } from "@okfit/core";
import type { Option } from "effect";
import { Effect, FileSystem } from "effect";
import type { LoadedProfile } from "../../src/profiles/load.js";
import type { BuiltinProfile } from "../../src/profiles/resolver.js";
import { ROOT, sessionConfig } from "./bundle.js";
import { givenBundle, inputsAt } from "./engine.js";

/** What the profile check of {@link fixing} gives: a finding as data, its `fix` whatever a profile may write there. */
type Given = Readonly<Record<string, unknown>>;

/** What a check reads of a concept. */
interface Concept {
	readonly path: string;
	readonly document: { readonly source: string };
}

/** A built-in `fx` whose one check, `fx/c`, of `kind` and `scope`, gives what `run` says of the file it is run for. */
export const fixing = (
	run: (api: ProfileApi, text: string) => ReadonlyArray<Given>,
	options: { readonly scope?: "document" | "bundle"; readonly kind?: "memoized" | "opaque" } = {},
): BuiltinProfile => {
	const { scope = "document", kind = "memoized" } = options;
	return {
		manifest: {
			profile: { name: "fx", contract: 1 },
			codes: { c: { description: "A finding with a fix.", default: "warn" as const } },
			checks: { c: { codes: ["c"], scope, kind } },
		},
		register: (api) => ({
			checks: [
				api.Check.make({
					id: "fx/c",
					codes: ["fx/c"],
					source: "profile",
					scope,
					status: "implemented",
					kind,
					reads: scope === "document" ? { document: api.Facts.Document } : { bundle: api.Facts.Bundle },
					run: ({ values }: { readonly values: Record<string, unknown> }) =>
						Effect.sync(() => {
							const concepts =
								scope === "document"
									? [(values.document as { readonly concept?: Concept }).concept]
									: [...(values.bundle as { readonly concepts: ReadonlyMap<string, Concept> }).concepts.values()];
							return concepts.flatMap((concept) =>
								concept === undefined
									? []
									: run(api, concept.document.source).map((given) => ({
											file: concept.path,
											code: "fx/c",
											severity: "warning",
											message: "wrong",
											...given,
										})),
							);
						}),
				} as never) as AnyCheck,
			],
		}),
	};
};

/** The shared test bundle given with `lint` on top of the quiet config, and the rest of `config`. */
export const givenWith = (config: Partial<OkfitConfig>, profile?: Option.Option<LoadedProfile>) =>
	givenBundle(
		inputsAt(ROOT, {
			config: { ...sessionConfig(config.lint), ...config, lint: { ...sessionConfig(config.lint).lint } },
			...(profile === undefined ? {} : { profile }),
		}),
	);

/** A bundle file's exact text, a leading byte order mark included. */
export const exact = (file: string) =>
	FileSystem.FileSystem.use((fs) => fs.readFile(`${ROOT}/${file}`)).pipe(
		Effect.map((bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)),
	);
