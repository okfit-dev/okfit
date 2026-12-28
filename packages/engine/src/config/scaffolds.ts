import type { OkfitConfig, Scaffolds } from "@okfit/core";
import { Scaffold } from "@okfit/core";
import { Option } from "effect";
import type { LoadedProfile } from "../plugins/compose.js";

/**
 * Each declared concept type's scaffold over the derived one: `Facts.Scaffolds`, and what `okfit context` lists. A type
 * the profile's layout puts in a directory gets its derived file pattern there. Each is a `Result`, so a scaffold the merged
 * pieces do not fit is the typed failure and no other type is touched. Pure.
 *
 * @internal
 */
export const scaffoldsOf = (config: OkfitConfig, profile: Option.Option<LoadedProfile>): Scaffolds =>
	Object.fromEntries(Object.keys(config.types ?? {}).map((name) => [name, scaffoldOf(config, profile, name)]));

/**
 * The scaffold of the one declared type `name`, as {@link scaffoldsOf} builds it for the type: the declared pieces over the
 * derived ones, the derived file pattern under the directory the profile's layout puts the type in. What `okfit new` makes a
 * concept with. The caller has checked that `config` declares `name`.
 *
 * @internal
 */
export const scaffoldOf = (config: OkfitConfig, profile: Option.Option<LoadedProfile>, name: string) => {
	const directory = Option.match(profile, {
		onNone: () => undefined,
		onSome: ({ definition }) => definition.layout?.directories.findLast((entry) => entry.type === name)?.directory,
	});
	return Scaffold.of(name, config, directory === undefined ? {} : { directory });
};
