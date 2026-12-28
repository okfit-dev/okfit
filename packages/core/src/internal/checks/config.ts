import { Option } from "effect";
import type { KnownPlugin, LintProfile } from "../../FamilyConfig.js";
import { unknownFamilyKeys, unknownMarkdownRules } from "../../FamilyConfig.js";
import type { OkfitConfig } from "../../OkfitConfig.js";
import { OkfVersion } from "../../OkfVersion.js";
import { Style } from "../../Style.js";
import { shown } from "../unsafeText.js";
import type { Located } from "./located.js";

/**
 * The bodies of the two lints about the config file itself, shared by the lint rules and the bundle-scope checks, so the
 * two cannot drift. A finding names no file (its file is `""`) and has no range.
 */

/**
 * `[lint]` keys that moved into a profile's own table: the only migration help a project that still sets one gets, since
 * the old key is unknown now and silently set nothing. The keys are the dotted paths `unknownPaths` names.
 */
const MOVED_LINT_KEYS: Readonly<Record<string, string>> = Object.freeze({
	"lint.publication_drift": "publication_drift in [lint.software-project]",
	"lint.publication_orphan": "publication_orphan in [lint.software-project]",
});

/** The finding text of an ignored dotted path; a key that moved says where it lives now. */
const unknownPathMessage = (path: string): string =>
	Object.hasOwn(MOVED_LINT_KEYS, path)
		? `Unknown config key ${shown(path)}: it is now ${MOVED_LINT_KEYS[path]}`
		: path.startsWith("profiles.")
			? `Unknown config key ${shown(path)}: it is ignored, so the switch was not applied and profile code stays off unless [profiles] allow_code = true is set`
			: `Unknown config key ${shown(path)}`;

/**
 * `config-unknown-key`: one finding per top-level key of the config that okfit did not recognise, then one per dotted path
 * of a key it ignored under a known table (`lint.brokn_links`). The top-level keys come in the order the file gave them,
 * the dotted paths sorted (they are a record merged across layers, so a file order does not survive). A key is another person's text (a
 * mounted checkout's own file), so the message shows it on one plain line, hidden characters as markers, cut when long.
 * Last come the messages of the lint keys that set nothing, which `unknownFamilyKeys` words under the same rule.
 */
export const configUnknownKeyFindings = (
	extensionKeys: ReadonlyArray<string>,
	unknownPaths: ReadonlyArray<string>,
	lintKeyMessages: ReadonlyArray<string> = [],
): ReadonlyArray<Located> =>
	[
		...extensionKeys.map((key) => `Unknown config key ${shown(key)}`),
		...unknownPaths.map(unknownPathMessage),
		...lintKeyMessages,
	].map((message) => ({ message, range: undefined }));

/**
 * The message of every key of `config` that okfit ignores, as `config-unknown-key` words them: the unknown top-level
 * keys, the dotted paths ignored under a known table, then the lint keys that set nothing under `profile` (`undefined`
 * when none is loaded) and `plugins`, every plugin the config declares. It answers whatever level the config sets `config_unknown_key` to.
 *
 * @public
 */
export const unknownConfigKeys = (
	config: OkfitConfig,
	profile: LintProfile | undefined,
	plugins: ReadonlyArray<KnownPlugin> = [],
): ReadonlyArray<string> =>
	configUnknownKeyFindings(
		Object.keys(config.extensions),
		Object.keys(config.unknownPaths ?? {}).sort(),
		[
			...unknownFamilyKeys(config, profile, plugins),
			...unknownMarkdownRules(config),
			...Style.unknown(config, plugins),
		].map(({ message }) => message),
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
