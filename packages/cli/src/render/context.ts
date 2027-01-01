import type {
	ContextEnvelope,
	ContextMarkdownRule,
	ContextMarkdownRuleOverride,
	ContextPlugin,
	ContextScaffoldOption,
	ContextShapeSection,
	ContextType,
	ContextTypesEnvelope,
	SecurityStatus,
} from "@okfit/engine";
import { READ_ONLY_BY_CONFIG, READ_ONLY_BY_REPOSITORY } from "@okfit/engine";
import { countOf, oneLine } from "./text.js";

/** `kind (a | b)` for an enum field, `resource (path)` for a path field, bare `layer` for free text. */
const renderField = (field: ContextType["fields"][number]): string =>
	field.values !== null
		? `${oneLine(field.name)} (${field.values.map((v) => oneLine(v.name)).join(" | ")})`
		: field.kind !== null
			? `${oneLine(field.name)} (${field.kind})`
			: oneLine(field.name);

/** What every concept of the type must have: its required keys, and a verification. */
const requiredLines = (type: ContextType): ReadonlyArray<string> => [
	...(type.required !== null && type.required.length > 0
		? [`    required: ${type.required.map(oneLine).join(", ")}`]
		: []),
	...(type.require_verified === true ? ["    verified: required"] : []),
];

/**
 * The constraint lines under one type bullet (issue #33): what `validate`
 * will require of a concept of this type, so an agent learns it here and
 * not from a lint error. Empty for a type that declares none.
 */
const constraintLines = (type: ContextType): ReadonlyArray<string> => [
	...requiredLines(type),
	...(type.fields.length > 0 ? [`    fields: ${type.fields.map(renderField).join(", ")}`] : []),
];

/**
 * The origin note of a type, a tag or the style: the plugin it is from when that is not the profile's, and whether the
 * project's own files declare or change it. Nothing in a bundle with no plugin, where everything is the project's.
 */
const originNote = (envelope: ContextEnvelope, { origin, plugin }: Pick<ContextType, "origin" | "plugin">): string => {
	const notes = [
		...(plugin === null || plugin === envelope.profile_plugin ? [] : [`from the plugin ${oneLine(plugin)}`]),
		...(origin === "both" ? ["changed here"] : []),
		...(origin === "project" && envelope.plugins.length > 0 ? ["this project's"] : []),
	];
	return notes.length === 0 ? "" : ` (${notes.join(", ")})`;
};

/**
 * The `profile:` line, which names the plugin the profile is of, then what the profile says it is. A profile that was asked
 * for and is not there says why: its plugin did not load, no plugin has one of that name (a finding on the config), or okfit has none.
 */
const profileLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const { profile, profile_plugin: plugin, profile_requested: requested, profile_description: description } = envelope;
	if (profile === null) {
		if (requested === null || requested === "none") return ["profile: (none)"];
		const why = envelope.plugins.some(({ name, state }) => state === "refused" && requested.startsWith(`${name}/`))
			? "whose plugin did not load"
			: requested.includes("/")
				? "not loaded; see the config finding"
				: "unknown";
		return [`profile: (none) (requested ${oneLine(requested)}, ${why})`];
	}
	return [
		`profile: ${oneLine(profile)}${plugin === null ? "" : ` (plugin ${oneLine(plugin)})`}`,
		...(description === null ? [] : [`profile description: ${oneLine(description)}`]),
	];
};

const PLUGIN_STATE: Readonly<Record<ContextPlugin["state"], string>> = {
	loaded: "loaded",
	retained: "an earlier version runs",
	refused: "NOT LOADED",
};

const PLUGIN_ORIGIN: Readonly<Record<ContextPlugin["origin"], string>> = {
	builtin: "built in",
	path: "file",
	package: "package",
};

/** The `plugins:` block: one line per plugin with what became of it and where it is from, then what it says it is, then why when it did not load. */
const pluginLines = ({ plugins }: ContextEnvelope): ReadonlyArray<string> =>
	plugins.length === 0
		? []
		: [
				"plugins:",
				...plugins.flatMap(({ name, state, origin, declared_as: declared, version, description, reason }) => [
					`  ${oneLine(name)}  ${PLUGIN_STATE[state]}  ${PLUGIN_ORIGIN[origin]}${declared === null ? "" : ` ${oneLine(declared)}`}${version === null ? "" : `, version ${oneLine(version)}`}`,
					...(description === null ? [] : [`    description: ${oneLine(description)}`]),
					...(reason === null ? [] : [`    why: ${oneLine(reason)}`]),
				]),
			];

/**
 * The `codes:` block: the plugins' codes, each with the severity it resolves to and what a finding means. Nothing when it
 * declares none. Core's codes are in the envelope's `codes` (`owner: "core"`) for a program that reads it; the text leaves
 * them to the lint table, which a person reads, so the block stays what the plugins add.
 */
const codeLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const added = envelope.codes.filter((code) => code.owner !== "core");
	return added.length === 0
		? []
		: ["codes:", ...added.map((code) => `  ${oneLine(code.code)}  ${code.severity}  ${oneLine(code.description)}`)];
};

/** `title*, description, owner*`: a scaffold's options in declaration order, a required one marked with `*`. */
const optionList = (options: ReadonlyArray<ContextScaffoldOption>): string =>
	options.map((option) => `${oneLine(option.name)}${option.required ? "*" : ""}`).join(", ");

/**
 * What `okfit new` does with a type: its file pattern and options (`*` marks a required one), or why its scaffold does
 * not fit. A type whose new concept lacks keys it requires has them at the end of the line. Empty for a type with neither.
 */
const scaffoldLines = (type: ContextType): ReadonlyArray<string> =>
	type.scaffold !== null
		? [
				`    scaffold: ${oneLine(type.scaffold.file)} (${optionList(type.scaffold.options)})${type.pending.length === 0 ? "" : `; add by hand: ${type.pending.map(oneLine).join(", ")}`}`,
			]
		: type.scaffold_error !== null
			? [`    scaffold: does not fit: ${oneLine(type.scaffold_error)}`]
			: [];

/** `Steps* (ordered_list, 2 links)`: a section's heading, `*` when it is required, then what it must hold. */
const renderSection = (section: ContextShapeSection): string => {
	const holds = [
		...section.contains,
		...(section.min_links === 0 ? [] : [`${section.min_links} ${section.min_links === 1 ? "link" : "links"}`]),
	];
	return `${oneLine(section.heading)}${section.required ? "*" : ""}${holds.length === 0 ? "" : ` (${holds.join(", ")})`}`;
};

/**
 * What a body of the type holds: its sections in the shape's order (`*` marks a required one), then the lead and the ban on
 * other sections where the shape asks for them, and one line per part of the declaration that has no effect. Empty for a
 * type with no shape.
 */
const shapeLines = (type: ContextType): ReadonlyArray<string> => {
	const { shape } = type;
	if (shape === null) return [];
	const parts = [
		...(shape.sections.length === 0 ? [] : [shape.sections.map(renderSection).join(", ")]),
		...(shape.lead === "required" ? ["text under the title*"] : []),
		...(shape.extra_sections === "forbid" ? ["no other sections"] : []),
	];
	return [
		`    shape: ${parts.length === 0 ? "asks for nothing" : parts.join("; ")}`,
		...shape.notes.map((note) => `    shape note: ${oneLine(note)}`),
	];
};

/**
 * The `style:` block of a bundle that selects a writing style: its name, whom it is for, the lengths to keep to, how many
 * rules it has and how to read one.
 */
const styleLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const { style } = envelope;
	return style === undefined
		? []
		: [
				"",
				`style: ${oneLine(style.name)}${style.description === null ? "" : `  ${oneLine(style.description)}`}${originNote(envelope, style)}`,
				...style.limits.map((line) => `  ${oneLine(line)}`),
				...style.groups.map(
					({ id, title, rules }) => `  ${oneLine(id)}  ${oneLine(title)} (${countOf(rules, "rule")})`,
				),
				`  ${countOf(style.rules, "rule")} in all; look one up: ${oneLine(style.lookup)}`,
			];
};

/** `name  description`, or the name alone when there is none. */
const described = (name: string, description: string | null): string =>
	description === null ? oneLine(name) : `${oneLine(name)}  ${oneLine(description)}`;

/** The `fields:` block of one type in full: each field with its description, then its allowed values with theirs. */
const fieldLines = ({ fields }: ContextType): ReadonlyArray<string> =>
	fields.length === 0
		? []
		: [
				"    fields:",
				...fields.flatMap(({ name, kind, description, values }) => [
					`      ${described(kind === null ? name : `${name} (${kind})`, description)}`,
					...(values ?? []).map((value) => `        ${described(value.name, value.description)}`),
				]),
			];

/**
 * The text of `okfit context --type`: each type with its guidance, what a concept of it must have, its fields, how
 * `okfit new` makes one and the sections of its body, with an empty line between two types.
 *
 * @internal
 */
export const humanContextTypes = ({ types }: ContextTypesEnvelope): ReadonlyArray<string> =>
	types.flatMap((type, index) => [
		...(index === 0 ? [] : [""]),
		described(type.name, type.description),
		...(type.guidance === null ? [] : [`    guidance: ${oneLine(type.guidance)}`]),
		...requiredLines(type),
		...fieldLines(type),
		...scaffoldLines(type),
		...shapeLines(type),
	]);

/** The files an override of a markdown rule is for: its globs, then its kinds. */
const overrideFiles = ({ files, kinds }: ContextMarkdownRuleOverride): string =>
	[...(files ?? []), ...(kinds ?? [])].map(oneLine).join(", ");

/**
 * The `markdown rules:` block: the rules of each severity on one line, then a line for each rule with settings and for each
 * override of one. Nothing when only okfit's own rule reports, as it does in every bundle.
 */
const markdownRuleLines = ({ markdown_rules }: ContextEnvelope): ReadonlyArray<string> => {
	const nameOf = (rule: ContextMarkdownRule): string => oneLine(rule.code.slice("markdown/".length));
	if (markdown_rules.every(({ code }) => code === "markdown/no-invisible-characters")) return [];
	return [
		"",
		"markdown rules:",
		...(["error", "warning", "info"] as const).flatMap((severity) => {
			const names = markdown_rules.filter((rule) => rule.severity === severity).map(nameOf);
			return names.length === 0 ? [] : [`  ${severity}: ${names.join(", ")}`];
		}),
		...markdown_rules.flatMap((rule) => [
			...(rule.settings === undefined ? [] : [`  ${nameOf(rule)}: ${oneLine(JSON.stringify(rule.settings))}`]),
			...(rule.overrides ?? []).map(
				(override) =>
					`  ${nameOf(rule)} in ${overrideFiles(override)}: ${override.severity ?? oneLine(JSON.stringify(override.settings))}`,
			),
		]),
	];
};

/** The one-line drift legend; the session-start hook prints the same sentence. */
const DRIFT_LEGEND =
	"drift: concepts changed since a human verified them; editing is fine, a human re-verifies (okfit query list --drifted).";

/** The `--trust` block: a summary line, the drift legend when anything drifted, then the first drifted ids, what is known of cited code, and the first stale ids. */
const trustLines = (envelope: ContextEnvelope): ReadonlyArray<string> =>
	envelope.trust === null
		? []
		: [
				`trust: ${envelope.trust.drifted} drifted, ${envelope.trust.stale} stale, ${envelope.trust.unverified} unverified (of ${envelope.trust.concepts})`,
				...(envelope.trust.drifted > 0 ? [DRIFT_LEGEND] : []),
				...(envelope.trust.drifted_ids.length > 0
					? [`drifted: ${envelope.trust.drifted_ids.map(oneLine).join(", ")}`]
					: []),
				...(envelope.trust.code_changed + envelope.trust.code_not_recorded > 0
					? [
							`cited code: ${envelope.trust.code_changed} changed since a human verified the concept, ${envelope.trust.code_not_recorded} not recorded (okfit query list --code-changed)`,
						]
					: []),
				...(envelope.trust.stale_ids.length > 0 ? [`stale: ${envelope.trust.stale_ids.map(oneLine).join(", ")}`] : []),
			];

/**
 * The `bundles:` block of a project with more than one bundle: one line per declared bundle with its state, access
 * and where it sits, then its description (from its index) and its purpose (from its checkout) when it has them. A
 * project with one bundle prints nothing here, so its output is what it always was.
 */
const bundleLines = (envelope: ContextEnvelope): ReadonlyArray<string> =>
	(envelope.bundles ?? []).length < 2 ? [] : bundleListLines(envelope);

/** One name of `read_only_by`: a table and a file stand as they are, a checkout is said to be one. */
const readOnlyName = (name: string): string =>
	name === READ_ONLY_BY_CONFIG
		? "its own okfit.toml"
		: name === READ_ONLY_BY_REPOSITORY
			? "a code repository"
			: name.startsWith("[")
				? oneLine(name)
				: `checkout ${oneLine(name)}`;

/** The `bundles:` block, whatever the count. */
const bundleListLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const bundles = envelope.bundles ?? [];
	return [
		"bundles:",
		...bundles.flatMap((b) => [
			`  ${oneLine(b.name)}  ${b.state}  ${b.access}  ${oneLine(b.path)}${b.private === true ? "  (private)" : ""}${b.declared_in === "local" ? "  (local)" : ""}`,
			...(b.reason === undefined ? [] : [`    not mounted: ${oneLine(b.reason)}`]),
			...(b.read_only_by === undefined ? [] : [`    read-only by: ${b.read_only_by.map(readOnlyName).join(", ")}`]),
			...(b.description === null ? [] : [`    description: ${oneLine(b.description)}`]),
			...(b.purpose === null ? [] : [`    purpose: ${oneLine(b.purpose)}`]),
		]),
	];
};

/** The `inside checkout:` line of a project another one mounts; nothing for any other. */
const enclosingLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const at = envelope.enclosing_checkout;
	if (at === undefined) return [];
	const by = at.read_only_by;
	const decided =
		by === undefined || (by.name === at.name && by.config === at.config)
			? ""
			: `; read-only through checkout ${oneLine(by.name)} in ${oneLine(by.config)}`;
	return [`inside checkout: ${oneLine(at.name)}  ${at.access}  (declared in ${oneLine(at.config)}${decided})`];
};

/**
 * The `checkouts:` block: one line per declared checkout (name, state, access, path), then its purpose, layout and
 * start-here lines when set. Nothing when the config declares none. It describes the project, so it is printed whether
 * or not `--bundle` narrowed the run.
 */
const checkoutLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const checkouts = envelope.checkouts ?? [];
	if (checkouts.length === 0) return [];
	return [
		"checkouts:",
		...checkouts.flatMap((c) => [
			`  ${oneLine(c.name)}  ${c.state}  ${c.access}  ${oneLine(c.path)}${c.private === true ? "  (private)" : ""}${c.declared_in === "local" ? "  (local)" : ""}`,
			...(c.blocked === "leftover-module"
				? ["    mount will skip it: a git directory is left over from an earlier submodule"]
				: c.blocked === "not-initialized"
					? ["    mount will skip it: a repository is already at the path but the submodule is not initialised"]
					: c.blocked === "config"
						? ["    cannot be managed as declared; okfit bundles says why"]
						: []),
			...(c.no_bundles === undefined ? [] : [`    bundles: none: ${oneLine(c.no_bundles)}`]),
			...(c.purpose === undefined ? [] : [`    purpose: ${oneLine(c.purpose)}`]),
			...(c.layout === undefined ? [] : [`    layout: ${oneLine(c.layout)}`]),
			...(c.start_here === undefined ? [] : [`    start here: ${oneLine(c.start_here)}`]),
		]),
	];
};

/**
 * The check block: one line per check that does not run as implemented (`check <id>: <status>`, and why
 * when it is unavailable), then how many do. Short on
 * purpose, since the session-start orientation can print it into every session; the full list is `--format json`'s
 * `checks`. Nothing for an envelope that lists none.
 */
const checkLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	if (envelope.checks.length === 0) return [];
	const implemented = envelope.checks.filter((check) => check.status === "implemented").length;
	return [
		...envelope.checks
			.filter((check) => check.status !== "implemented")
			.map(
				(check) =>
					`check ${oneLine(check.id)}: ${check.status}${check.reason === undefined ? "" : ` (${oneLine(check.reason)})`}`,
			),
		`checks: ${implemented} implemented`,
	];
};

const SECRETS_STATE: Readonly<Record<SecurityStatus["secrets"]["state"], string>> = {
	running: "checked",
	partial: "not checked in every bundle, see each one",
	unavailable: "not checked",
	off: "off in every bundle's config",
	none: "no bundle to check",
};

const bundleSecretsText = ({ state, reason }: SecurityStatus["bundles"][number]["secrets"]): string =>
	`${state.replace("-", " ")}${reason === null ? "" : ` (${oneLine(reason)})`}`;

const trackedText = (tracked: boolean | null): string =>
	tracked === null ? "git could not say whether it is tracked" : tracked ? "tracked by git" : "not tracked by git";

const pluginsText = ({ declared, loaded, off }: SecurityStatus["plugins"]): string => {
	const count = declared === 0 ? "none declared" : `${loaded} of ${declared} declared ${loaded === 1 ? "runs" : "run"}`;
	return off === null ? count : `off, because ${oneLine(off)} (${count})`;
};

/**
 * The `security:` block: what is checked in the project and what is not, then one line per bundle with its access, its trust,
 * whether it is checked for secrets, whether a Betterleaks config of its own runs, and which of its text an agent gets as written. Nothing for an envelope
 * without the status.
 */
const securityLines = (envelope: ContextEnvelope): ReadonlyArray<string> => {
	const status = envelope.security;
	if (status === undefined) return [];
	const { secrets, plugins, local_config: local } = status;
	const rules =
		secrets.state === "off" || secrets.state === "none"
			? ""
			: secrets.config === null
				? "built-in rules"
				: `rules of ${secrets.config}`;
	const about = [...(secrets.reason === null ? [] : [oneLine(secrets.reason)]), ...(rules === "" ? [] : [rules])];
	return [
		"security:",
		`  secrets: ${SECRETS_STATE[secrets.state]}${about.length === 0 ? "" : ` (${about.join("; ")})`}`,
		`  plugins: ${pluginsText(plugins)}`,
		`  plugin hooks: ${status.hooks.turned_off_by_okfit_hooks ? "all turned off by OKFIT_HOOKS" : "not turned off by OKFIT_HOOKS (a hook's own switch is not read)"}`,
		`  local config: ${local.exists ? trackedText(local.tracked) : "none"}`,
		...status.bundles.map(
			(b) =>
				`  ${oneLine(b.name)}  ${b.state}  ${b.access}  ${b.trust}; secrets: ${bundleSecretsText(b.secrets)}; own Betterleaks config: ${b.own_secrets_config}; text given as written: ${b.unfiltered_text.length === 0 ? "none" : b.unfiltered_text.join(", ")}`,
		),
	];
};

/** One line per config source that is rejected; nothing when every source is committed, which is every run of `context` today. */
const rejectedConfigLines = (envelope: ContextEnvelope): ReadonlyArray<string> =>
	envelope.config_states
		.filter((state) => state.state === "rejected")
		.map((state) => `config rejected (${oneLine(state.tier)}): ${oneLine(state.path)}: ${oneLine(state.reason ?? "")}`);

/**
 * The `human` format: a short header block, then one line per type (plus
 * its constraint lines, when it has any) and one per tag. Pure; the caller
 * pipes each line through `Console.log`.
 *
 * The `profile:` line reads `profile: (none) (requested NAME, unknown)` (or `whose plugin did not load`)
 * when `profile` and `profile_requested` disagree over an actually-unknown
 * profile — never for the `"none"` or no-config cases, where a `null`
 * `profile` is expected, not an error.
 *
 * @internal
 */
export const humanContext = (
	envelope: ContextEnvelope,
	options?: {
		/** Why `bundle_root` is null when the project does have a bundle (it is `invalid`): replaces the "no bundle of its own" line. */
		readonly unloadable?: string;
		/** The `no bundles: ...` line of a set that holds none: printed under the "no bundle of its own" sentence. */
		readonly noBundles?: string;
		/** The `bundle <name> (<path>): not mounted` line of a named bundle that is not mounted: printed right under the first line. */
		readonly notMounted?: string;
	},
): ReadonlyArray<string> =>
	envelope.bundle_root === null
		? humanBundleSet(envelope, options?.unloadable, options?.noBundles)
		: humanBundle(envelope, envelope.bundle_root, options?.notMounted);

/**
 * A config that declares a bundle set and no bundle of its own: the project root, one line saying so, the config, the
 * agent actor, the plugins it declares, then the declared bundles. There is no profile, index or vocabulary to describe.
 */
const humanBundleSet = (envelope: ContextEnvelope, unloadable?: string, noBundles?: string): ReadonlyArray<string> => [
	`project root: ${envelope.project_root}`,
	...enclosingLines(envelope),
	unloadable ?? "this project declares a bundle set with no bundle of its own",
	...(noBundles === undefined ? [] : [noBundles]),
	`config: ${envelope.config_path ?? "(none)"}`,
	`agent: ${oneLine(envelope.actors.agent ?? "(unset)")}`,
	...pluginLines(envelope),
	// An empty list is the `no bundles` line above; a heading over nothing says the same twice.
	...((envelope.bundles ?? []).length === 0 ? [] : bundleListLines(envelope)),
	...checkoutLines(envelope),
	...securityLines(envelope),
];

const humanBundle = (envelope: ContextEnvelope, bundleRoot: string, notMounted?: string): ReadonlyArray<string> => [
	`project root: ${envelope.project_root}`,
	...enclosingLines(envelope),
	...(notMounted === undefined ? [] : [notMounted]),
	`bundle root: ${bundleRoot}`,
	`config: ${envelope.config_path ?? "(none)"}`,
	...profileLines(envelope),
	...pluginLines(envelope),
	`index.md: ${envelope.index_path ?? "(none)"} (${envelope.index_exists ? "exists" : "missing"})`,
	`agent: ${oneLine(envelope.actors.agent ?? "(unset)")}`,
	...trustLines(envelope),
	...bundleLines(envelope),
	...checkoutLines(envelope),
	...securityLines(envelope),
	...rejectedConfigLines(envelope),
	...checkLines(envelope),
	...codeLines(envelope),
	"",
	"types:",
	...envelope.types.flatMap((t) => [
		`  ${oneLine(t.name)}  ${oneLine(t.description ?? "")}${originNote(envelope, t)}`,
		...constraintLines(t),
		...scaffoldLines(t),
		...shapeLines(t),
	]),
	"",
	"tags:",
	...envelope.tags.map((t) => `  ${oneLine(t.name)}  ${oneLine(t.description ?? "")}${originNote(envelope, t)}`),
	...styleLines(envelope),
	...markdownRuleLines(envelope),
];
