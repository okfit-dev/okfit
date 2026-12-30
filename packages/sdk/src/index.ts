/**
 * What an okfit plugin is written with: {@link definePlugin}, {@link defineProfile}, {@link defineStyleRule},
 * {@link defineStyle} and the types of a plugin. It imports nothing at run time.
 *
 * @packageDocumentation
 */

import type { PluginDefinition, ProfileDefinition, StyleDefinition, StyleRule } from "@okfit/core";

export type {
	AnyCheck,
	PluginApi,
	PluginCode,
	PluginDefinition,
	ProfileDefinition,
	ProfileDocsPreset,
	ProfileLayout,
	StyleCheck,
	StyleDefinition,
	StyleEdge,
	StyleEdgeInput,
	StyleExample,
	StyleGraphApi,
	StyleGraphInput,
	StyleGroup,
	StyleLevel,
	StyleNode,
	StyleNodeInput,
	StylePattern,
	StyleRule,
	StyleRuleChange,
} from "@okfit/core";

/**
 * What {@link definePlugin} takes: a plugin's definition without the `contract` it adds.
 *
 * @public
 */
export type PluginInput = Omit<PluginDefinition, "contract">;

/** The value of `Key` in whichever members of the union `Shape` have it. @public */
export type ValueAt<Shape, Key> = Shape extends unknown ? (Key extends keyof Shape ? Shape[Key] : never) : never;

/**
 * What a key that has no place there is held to: something no value is, whose name in the compiler's error is the reason.
 *
 * @public
 */
export interface UnknownKey<Key> {
	readonly "is no key okfit knows here": Key;
}

/** The members of the union `Shape` of the `kind` that `Value` names, or all of `Shape` when it names none of theirs. @public */
export type OfItsKind<Value, Shape> = Value extends { readonly kind: infer Kind }
	? [Extract<Shape, { readonly kind: Kind }>] extends [never]
		? Shape
		: Extract<Shape, { readonly kind: Kind }>
	: Shape;

/**
 * `Value` with a key that no member of `Shape` has made an {@link UnknownKey}, at every depth outside a list and a pattern: the compiler checks for unknown keys only
 * where a literal meets its type, and {@link definePlugin} infers the type instead. Of a union whose members have a `kind`, the one that
 * `Value` names is what counts.
 *
 * @public
 */
export type KnownKeys<Value, Shape> = unknown extends Shape
	? Value
	: Value extends string | number | boolean | null | undefined | RegExp | ReadonlyArray<unknown>
		? Value
		: {
				readonly [Key in keyof Value]: [ValueAt<OfItsKind<Value, Shape>, Key>] extends [never]
					? UnknownKey<Key>
					: KnownKeys<Value[Key], ValueAt<OfItsKind<Value, Shape>, Key>>;
			};

/**
 * `P` as a plugin may be written: no key a plugin, a profile or a table of either does not have, and in each profile only the types and tags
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
							? KnownKeys<P[Key][Name][Field], ProfileDefinition[Field]>
							: UnknownKey<Field>;
				};
			}
		: Key extends "checks" | "style_graph"
			? P[Key]
			: Key extends keyof PluginInput
				? KnownKeys<P[Key], PluginInput[Key]>
				: UnknownKey<Key>;
};

/**
 * The `checks` of a plugin that {@link definePlugin} returns: a type with a name of this package, so that a plugin's
 * declarations can write it.
 *
 * @public
 */
export interface PluginChecks extends NonNullable<PluginDefinition["checks"]> {}

/**
 * The `style_graph` of a plugin that {@link definePlugin} returns, named for the same reason as {@link PluginChecks}.
 *
 * @public
 */
export interface PluginStyleGraph extends NonNullable<PluginDefinition["style_graph"]> {}

/**
 * Defines a plugin: export what it returns as the default export of the plugin's module. It returns what it was given with
 * the contract the plugin was written for, and judges nothing at run time: okfit does, when it loads the plugin. A profile
 * that lists a type or a tag the plugin does not define does not compile.
 *
 * Write `checks` with what okfit passes to it, never with a copy of `effect` or `@okfit/core` that the plugin imports.
 *
 * A writing style is `styles`, which names rules of `style_rules`; `style_graph` adds by hand what those tables cannot say.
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
): {
	readonly [K in keyof P]: K extends "checks" ? PluginChecks : K extends "style_graph" ? PluginStyleGraph : P[K];
} & { readonly contract: 1 } =>
	// The compiler does not resolve the mapped type while `P` is open. Each key keeps its value.
	({ ...plugin, contract: 1 }) as never;

/**
 * Defines a profile on its own, for a plugin that keeps each in a file. It returns its argument, with the names it lists
 * kept in its type so that {@link definePlugin} can check them.
 *
 * @public
 */
export const defineProfile = <const P extends ProfileDefinition>(profile: P): P => profile;

/**
 * Defines a writing-style rule on its own, for a plugin that keeps each in a file. It returns its argument. A key a rule does
 * not have does not compile.
 *
 * @example
 *
 * ```ts
 * import { defineStyleRule } from "@okfit/sdk";
 *
 * export const useNotUtilize = defineStyleRule({
 *   title: "use",
 *   guidance: "Write \"use\".",
 *   check: { kind: "word", word: "use", replaces: { utilize: "report" } },
 * });
 * ```
 *
 * @public
 */
export const defineStyleRule = (rule: StyleRule): StyleRule => rule;

/**
 * Defines a writing style on its own, for a plugin that keeps each in a file. It returns its argument. A key a style does not
 * have does not compile.
 *
 * @public
 */
export const defineStyle = (style: StyleDefinition): StyleDefinition => style;
