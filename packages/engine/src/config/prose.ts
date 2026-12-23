import type { OkfitConfig } from "@okfit/core";

/**
 * Which strings of a resolved config a profile wrote: the descriptions, guidance and section headings a front end shows a reader. A
 * profile is third-party code and data, so what it says is another author's text, where the project's own is its
 * own. The config merges `DEFAULTS < profile < file`, so a string the file defines is the project's whatever the profile
 * said, and one it does not is the profile's. The record keeps that: one key per profile string that survived the
 * merge, spelt as the JSON of its path; read it with {@link isProfileProse}.
 *
 * It lists strings by path, never the strings: nothing here changes what the config says.
 *
 * @public
 */
export type ProfileProse = ReadonlySet<string>;

/** The key of the string at `path` of the config: `["types", "Note", "description"]`. */
const profileProseKey = (path: ReadonlyArray<string>): string => JSON.stringify(path);

/**
 * Whether the string at `path` of a resolved config (`types`, a type name, `description`) is a profile's. The aliases of a
 * shape's section are asked for as one list, at the path that ends in `aliases`.
 *
 * @public
 */
export const isProfileProse = (prose: ProfileProse, ...path: ReadonlyArray<string>): boolean =>
	prose.has(profileProseKey(path));

/** The record for a config no profile contributed to. */
export const NO_PROFILE_PROSE: ProfileProse = new Set();

/** Each own entry of `record`, skipping a non-object: a config from a manifest is data, never trusted to be shaped. */
const entriesOf = <A>(record: Readonly<Record<string, A>> | undefined): ReadonlyArray<readonly [string, A]> =>
	record === undefined ? [] : Object.entries(record);

/**
 * The path of every prose string of `config`: type and tag descriptions, guidance, field and scaffold option descriptions
 * and their value descriptions, and the heading of each section of a shape. A section's `aliases` have one path for the
 * list, since a layer replaces a list whole.
 */
const prosePathsOf = (config: OkfitConfig): ReadonlyArray<ReadonlyArray<string>> => {
	const paths: Array<ReadonlyArray<string>> = [];
	for (const [type, declaration] of entriesOf(config.types)) {
		if (declaration.description !== undefined) paths.push(["types", type, "description"]);
		if (declaration.guidance !== undefined) paths.push(["types", type, "guidance"]);
		for (const [field, fieldDeclaration] of entriesOf(declaration.fields)) {
			paths.push(["types", type, "fields", field, "description"]);
			for (const value of Object.keys(fieldDeclaration.values ?? {})) {
				paths.push(["types", type, "fields", field, "values", value]);
			}
		}
		const sections = declaration.shape === false ? undefined : declaration.shape?.sections;
		for (const [id, section] of entriesOf(sections)) {
			if (section.heading !== undefined) paths.push(["types", type, "shape", "sections", id, "heading"]);
			if (section.aliases !== undefined) paths.push(["types", type, "shape", "sections", id, "aliases"]);
		}
		for (const [option, optionDeclaration] of entriesOf(declaration.scaffold?.options)) {
			paths.push(["types", type, "scaffold", "options", option, "description"]);
			for (const value of Object.keys(optionDeclaration.values ?? {})) {
				paths.push(["types", type, "scaffold", "options", option, "values", value]);
			}
		}
	}
	for (const [tag, declaration] of entriesOf(config.tags)) {
		if (declaration.description !== undefined) paths.push(["tags", tag, "description"]);
	}
	return paths;
};

/** Whether `config` defines the string, or the list of strings, at `path`. */
const defines = (config: OkfitConfig, path: ReadonlyArray<string>): boolean => {
	let at: unknown = config;
	for (const segment of path) {
		if (typeof at !== "object" || at === null || !Object.hasOwn(at, segment)) return false;
		at = (at as Record<string, unknown>)[segment];
	}
	return typeof at === "string" || Array.isArray(at);
};

/**
 * The prose a profile's definitions (`profile`, its `config`) contribute to the merge with `file`: every string the
 * profile wrote and the file did not define. Pure.
 */
export const profileProseOf = (profile: OkfitConfig, file: OkfitConfig): ProfileProse =>
	new Set(
		prosePathsOf(profile)
			.filter((path) => !defines(file, path))
			.map(profileProseKey),
	);
