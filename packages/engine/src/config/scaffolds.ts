import type { OkfitConfig, Scaffolds } from "@okfit/core";
import { Scaffold } from "@okfit/core";
import { Option } from "effect";
import type { LoadedProfile } from "../profiles/load.js";

/**
 * Each declared concept type's scaffold over the derived one: `Facts.Scaffolds`, and what `okfit context` lists. A type
 * the profile's layout puts in a directory gets its derived file pattern there. Each is a `Result`, so a scaffold the merged
 * pieces do not fit is the typed failure and no other type is touched. Pure.
 *
 * @internal
 */
export const scaffoldsOf = (config: OkfitConfig, profile: Option.Option<LoadedProfile>): Scaffolds => {
	const directories = new Map(
		Option.match(profile, {
			onNone: () => [],
			onSome: ({ manifest }) =>
				(manifest.layout?.directories ?? []).map(({ directory, type }) => [type, directory] as const),
		}),
	);
	return Object.fromEntries(
		Object.keys(config.types ?? {}).map((name) => {
			const directory = directories.get(name);
			return [name, Scaffold.of(name, config, directory === undefined ? {} : { directory })];
		}),
	);
};
