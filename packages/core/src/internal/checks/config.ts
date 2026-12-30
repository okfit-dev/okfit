import { Option } from "effect";
import type { KnownPlugin } from "../../FamilyConfig.js";
import { unknownFamilyKeys, unknownMarkdownRules } from "../../FamilyConfig.js";
import type { OkfitConfig } from "../../OkfitConfig.js";
import { OkfVersion } from "../../OkfVersion.js";
import { Style } from "../../Style.js";
import { StyleBook } from "../../StyleBook.js";
import { shown } from "../unsafeText.js";
import type { Located } from "./located.js";

/**
 * The bodies of the two lints about the config file itself, shared by the lint rules and the bundle-scope checks, so the
 * two cannot drift. A finding names no file (its file is `""`) and has no range.
 */

/**
 * `[lint]` keys that moved into the table of the plugin okfit ships: the only migration help a project that still sets one gets, since
 * the old key is unknown now and silently set nothing. The keys are the dotted paths `unknownPaths` names.
 */
const MOVED_LINT_KEYS: Readonly<Record<string, string>> = Object.freeze({
	"lint.publication_drift": "publication_drift in [lint.okfit]",
	"lint.publication_orphan": "publication_orphan in [lint.okfit]",
});

/** The finding text of an ignored dotted path; a key that moved says where it lives now. */
const unknownPathMessage = (path: string): string =>
	Object.hasOwn(MOVED_LINT_KEYS, path)
		? `Unknown config key ${shown(path)}: it is now ${MOVED_LINT_KEYS[path]}`
		: path === "profiles" || path.startsWith("profiles.")
			? `Unknown config key ${shown(path)}: it is ignored, so it keeps no plugin off; to do that, write load_plugins = false at the top of the config`
			: `Unknown config key ${shown(path)}`;

/** Drops every trailing `/` without a regex (a `/\/+$/` pattern is quadratic on a long run of slashes). */
const withoutTrailingSlashes = (path: string): string => {
	let end = path.length;
	while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end -= 1;
	return path.slice(0, end);
};

/** The directory of the module a plugin takes from what `[bundle.profile] path` named, a directory or a manifest in one. */
const moduleIn = (path: string): string => {
	const directory = withoutTrailingSlashes(path.replace(/(?:^|\/)okfit-profile\.toml$/u, ""));
	return `${directory === "" ? "" : `${directory}/`}<module>.js`;
};

/**
 * What to write for each thing `config` says in a form okfit no longer reads (`OkfitConfig.replaced`): one line each, for the
 * file that says it.
 *
 * @public
 */
export const replacedKeyMessages = ({ replaced }: Pick<OkfitConfig, "replaced">): ReadonlyArray<string> => {
	const { profile, allow_code, styles } = replaced ?? {};
	const from =
		profile?.path !== undefined
			? `path = ${shown(moduleIn(profile.path))}`
			: profile?.package !== undefined
				? `package = ${shown(profile.package)}`
				: "its path or package";
	return [
		...(profile === undefined
			? []
			: [
					`[bundle] profile is a name, so this table is not read, nor is an okfit-profile.toml: a profile comes from a plugin. Export the plugin from a module (definePlugin of @okfit/sdk), declare it as [plugins.<name>] with ${from}, and write [bundle] profile = "<name>/<profile>"`,
				]),
		...(allow_code === undefined
			? []
			: [
					allow_code
						? "[profiles] allow_code = true does nothing: a plugin runs because the project's config declares it. Delete it"
						: "[profiles] allow_code = false still keeps every plugin off, but it has a new form: write load_plugins = false at the top of the config",
				]),
		...(styles === undefined
			? []
			: [
					'[styles] is not read: a plugin declares writing styles. Export the plugin from a module (definePlugin of @okfit/sdk) with its rules in style_rules and its styles in styles, declare it as [plugins.<name>], and write [bundle] style = "<name>/<style>". A style that changes `plain` has extends = "okfit/plain"',
				]),
	];
};

/**
 * `config-unknown-key`: one finding per top-level key of the config that okfit did not recognise, then one per dotted path
 * of a key it ignored under a known table (`lint.brokn_links`). `replaced` are the sentences of {@link replacedKeyMessages}. The top-level keys come in the order the file gave them,
 * the dotted paths sorted (they are a record merged across layers, so a file order does not survive). A key is another person's text (a
 * mounted checkout's own file), so the message shows it on one plain line, hidden characters as markers, cut when long.
 * Last come the messages of the lint keys that set nothing, which `unknownFamilyKeys` words under the same rule.
 */
export const configUnknownKeyFindings = (
	extensionKeys: ReadonlyArray<string>,
	unknownPaths: ReadonlyArray<string>,
	lintKeyMessages: ReadonlyArray<string> = [],
	replaced: ReadonlyArray<string> = [],
): ReadonlyArray<Located> =>
	[
		...extensionKeys.map((key) => `Unknown config key ${shown(key)}`),
		...replaced,
		...unknownPaths.map(unknownPathMessage),
		...lintKeyMessages,
	].map((message) => ({ message, range: undefined }));

/**
 * The message of every key of `config` that okfit ignores, as `config-unknown-key` words them: the unknown top-level
 * keys, what it says in a form no longer read, the dotted paths ignored under a known table, then the lint keys that set nothing under `plugins`, every
 * plugin the bundle uses, and a `[bundle] style` that no style of `styles` has. It answers whatever level the config sets
 * `config_unknown_key` to.
 *
 * @public
 */
export const unknownConfigKeys = (
	config: OkfitConfig,
	plugins: ReadonlyArray<KnownPlugin> = [],
	styles: StyleBook = StyleBook.empty,
): ReadonlyArray<string> =>
	configUnknownKeyFindings(
		Object.keys(config.extensions),
		Object.keys(config.unknownPaths ?? {}).sort(),
		[
			...unknownFamilyKeys(config, plugins),
			...unknownMarkdownRules(config),
			...Style.unknown(styles, config.bundle, plugins),
		].map(({ message }) => message),
		replacedKeyMessages(config),
	).map(({ message }) => message);

/**
 * `config-okf-version-stale`: the config's `okf_version` only fills a root index that declares none; once the index
 * declares a different version the config value is stale. Both sides compare through `OkfVersion` when they parse, as raw
 * strings otherwise. `configPath` names the file in the message, `undefined` when none is known.
 */
export const configOkfVersionStaleFindings = (
	configured: string | undefined,
	declared: Option.Option<string>,
	configPath: string | undefined,
): ReadonlyArray<Located> => {
	if (configured === undefined || Option.isNone(declared)) return [];
	const same = Option.match(Option.all([OkfVersion.parse(configured), OkfVersion.parse(declared.value)]), {
		onNone: () => configured === declared.value,
		onSome: ([a, b]) => OkfVersion.compare(a, b) === 0,
	});
	if (same) return [];
	const where = configPath === undefined ? "in the config" : `in ${configPath}`;
	const head = `okf_version ${where} is "${configured}", but the bundle-root index.md declares "${declared.value}"`;
	const message = Option.isSome(OkfVersion.parse(declared.value))
		? `${head}; okfit reads the bundle as "${declared.value}" and uses the config value only for a root index that declares none. Set okf_version = "${declared.value}" ${where}, or remove it`
		: `${head}, which is not a <major>.<minor> version; correct the declaration in index.md, then set okf_version ${where} to the same value, or remove it`;
	return [{ message, range: undefined }];
};
