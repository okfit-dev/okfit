/**
 * What an okfit plugin is written with: {@link definePlugin}, {@link defineProfile} and the types of a plugin. It imports
 * nothing at run time.
 *
 * @packageDocumentation
 */

import type { PluginDefinition, ProfileDefinition } from "@okfit/core";

export type {
	AnyCheck,
	PluginApi,
	PluginCode,
	PluginDefinition,
	ProfileDefinition,
	ProfileDocsPreset,
	ProfileLayout,
} from "@okfit/core";

/**
 * What {@link definePlugin} takes: a plugin's definition without the `contract` it adds.
 *
 * @public
 */
export type PluginInput = Omit<PluginDefinition, "contract">;

/**
 * `P` as a plugin may be written: no key a plugin or a profile does not have, and in each profile only the types and tags
 * the plugin defines. {@link definePlugin} holds its argument to it. A list of plain strings, whose names the compiler
 * cannot see, is left for okfit to judge.
 *
 * @public
 */
export type CheckedPlugin<P> = {
	readonly [Key in keyof P]: Key extends "profiles"
		? {
				readonly [Name in keyof P[Key]]: {
					readonly [Field in keyof P[Key][Name]]: Field extends "types" | "tags"
						? P[Key][Name][Field] extends ReadonlyArray<infer Listed>
							? string extends Listed
								? P[Key][Name][Field]
								: ReadonlyArray<P extends { readonly [Table in Field]: infer Defined } ? keyof Defined & string : never>
							: P[Key][Name][Field]
						: Field extends keyof ProfileDefinition
							? P[Key][Name][Field]
							: never;
				};
			}
		: Key extends keyof PluginInput
			? P[Key]
			: never;
};

/**
 * Defines a plugin: export what it returns as the default export of the plugin's module. It returns what it was given with
 * the contract the plugin was written for, and judges nothing at run time: okfit does, when it loads the plugin. A profile
 * that lists a type or a tag the plugin does not define does not compile.
 *
 * Write `checks` with what okfit passes to it, never with a copy of `effect` or `@okfit/core` that the plugin imports.
 *
 * @example
 *
 * ```ts
 * import { definePlugin } from "@okfit/sdk";
 *
 * export default definePlugin({
 *   name: "recipes",
 *   types: { Recipe: { description: "One dish.", required: ["serves"] } },
 *   profiles: { cookbook: { types: ["Recipe"], concepts: { required: ["title"] } } },
 * });
 * ```
 *
 * @public
 */
export const definePlugin = <const P extends PluginInput>(
	plugin: P & CheckedPlugin<P>,
): P & { readonly contract: 1 } => ({ ...plugin, contract: 1 });

/**
 * Defines a profile on its own, for a plugin that keeps each in a file. It returns its argument, with the names it lists
 * kept in its type so that {@link definePlugin} can check them.
 *
 * @public
 */
export const defineProfile = <const P extends ProfileDefinition>(profile: P): P => profile;
