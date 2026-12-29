import type { AnyCheck, FactKey, PluginApi, PluginDefinition } from "@okfit/core";
import { Check, Diagnostic, DiagnosticFix, DiagnosticRange, Plugin, ProfileFacts, isLintCode } from "@okfit/core";
import { Duration, Effect, Path, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { plainLine } from "../render/plainLine.js";
import { textOf } from "./moduleFile.js";
import { refusedPromise } from "./refusedPromise.js";

/**
 * A plugin whose definition or whose checks were refused, whole. `plugin` names it, `code` is the finding it becomes and
 * `problems` says what was wrong, one plain line each.
 *
 * @public
 */
export class PluginRejected extends Schema.TaggedError<PluginRejected>()("PluginRejected", {
	plugin: Schema.String,
	code: Schema.Literals(["plugin-unloadable", "plugin-contract-unsupported"]),
	problems: Schema.Array(Schema.String),
}) {
	override get message(): string {
		return `plugin "${this.plugin}" was refused: ${this.problems.join("; ")}`;
	}
}

/**
 * Where a plugin came from: okfit itself, a file of the project (`path`) or an installed package (`package`).
 *
 * @public
 */
export type PluginOrigin = "builtin" | "path" | "package";

/**
 * What {@link loadPlugin} is given: a definition found, not yet judged.
 *
 * @public
 */
export interface PluginSource {
	/** `builtin` is for a plugin okfit ships, the only one that may be named `okfit`. */
	readonly origin: PluginOrigin;
	/** What the plugin's module exports as its default. */
	readonly definition: unknown;
	/** The key of `[plugins]` that declares it, which must be the plugin's own name. Absent for a built-in. */
	readonly name?: string | undefined;
	/** The path or the package name to show, never an absolute path. Absent for a built-in. */
	readonly display?: string | undefined;
	/** The version of the package, when it is one and says. */
	readonly version?: string | undefined;
}

/**
 * A plugin that loaded, frozen, so the bundles that share it share no mutable state. The texts of its definition are the
 * plugin's own prose: what prints one must clean it.
 *
 * @public
 */
export interface LoadedPlugin {
	readonly name: string;
	readonly origin: PluginOrigin;
	readonly display?: string;
	readonly version?: string;
	readonly definition: PluginDefinition;
	/** The checks its `checks` gave, as okfit's own copies. */
	readonly checks: ReadonlyArray<AnyCheck>;
}

/**
 * The values of the running okfit that a plugin's `checks` receives: this engine's own copies of `@okfit/core` and
 * `effect`, so an Effect a check builds with them is one the runner can run.
 */
const api: PluginApi = {
	contract: Plugin.CONTRACT.current,
	Check,
	Facts: ProfileFacts,
	Diagnostic,
	DiagnosticRange,
	DiagnosticFix,
	Effect,
	Path: Path.Path,
	Digest: Digest.Digest,
};

/**
 * The api for one plugin: a copy nobody else holds, frozen, so a module that assigns to what it is given throws.
 */
const freshApi = (): PluginApi => Object.freeze({ ...api });

/** One line of a problem list: where, then what. */
const lineOf = (problem: { readonly path: ReadonlyArray<string | number>; readonly message: string }): string =>
	problem.path.length === 0 ? problem.message : `${problem.path.join(".")}: ${problem.message}`;

/** `value` and everything reachable through plain objects and arrays, frozen. A function and a class instance are left as they are. */
const freezeDeep = <T>(value: T): T => {
	if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
	const prototype = Object.getPrototypeOf(value);
	if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
	Object.freeze(value);
	for (const item of Object.values(value)) freezeDeep(item);
	return value;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** `value` read once: a copy when it is a list, or undefined. */
const listOf = (value: unknown): ReadonlyArray<unknown> | undefined => (Array.isArray(value) ? [...value] : undefined);

/**
 * A check's refresh policy read once into a copy of its own, its reads and its age included, of the one form the runner
 * takes it as: `maxAge` when it has one, else `reads` and `check`. What is not of either form stays as it was read, for
 * {@link refreshProblem} to refuse.
 */
const copyRefresh = (refresh: unknown): unknown => {
	if (!isRecord(refresh)) return refresh;
	const { maxAge, reads, check } = refresh;
	if (maxAge !== undefined) {
		// Made again by this okfit's own `effect`: the value may come from another copy of it.
		return { maxAge: Duration.isDuration(maxAge) ? Duration.millis(Duration.toMillis(maxAge)) : maxAge };
	}
	return { reads: isRecord(reads) ? { ...reads } : reads, check };
};

/** Why the copy {@link copyRefresh} made is no refresh policy, or undefined when it is one. */
const refreshProblem = (refresh: unknown): string | undefined => {
	if (!isRecord(refresh)) return "has a refresh policy that is no object";
	const { maxAge, reads, check } = refresh;
	if (maxAge !== undefined) {
		return Duration.isDuration(maxAge) ? undefined : "has a refresh policy whose `maxAge` is no Duration";
	}
	if (reads === undefined && check === undefined) {
		return "has a refresh policy that gives neither a `maxAge` nor `reads` and a `check`";
	}
	if (!isRecord(reads)) return "has a refresh policy with no `reads`";
	return typeof check === "function" ? undefined : "has a refresh policy with no function `check`";
};

/**
 * The checks a module gave, read once into plain copies, so a getter or a Proxy among them is read here and never again, and
 * nothing the module changes later reaches the runner; or why they are not checks with an id and codes. Throws when a
 * module's own object throws while it is read; the caller turns that into a refusal.
 */
const snapshotChecks = (
	listed: ReadonlyArray<unknown>,
): { readonly problem: string } | { readonly checks: ReadonlyArray<AnyCheck> } => {
	const checks: Array<AnyCheck> = [];
	const items = [...listed];
	// Every one of them, before the first refusal returns: each may be a promise that rejects.
	if (items.filter(refusedPromise).length > 0) return { problem: "checks returned a check that is a promise" };
	for (const item of items) {
		if (!isRecord(item)) return { problem: "checks returned a check with no string id" };
		const copy = { ...item };
		if (typeof copy.id !== "string") return { problem: "checks returned a check with no string id" };
		const codes = listOf(copy.codes);
		if (codes === undefined || codes.some((code) => typeof code !== "string")) {
			return { problem: `checks returned the check "${copy.id}" with no list of codes` };
		}
		checks.push({
			...copy,
			codes,
			...(copy.requires === undefined ? {} : { requires: listOf(copy.requires) ?? copy.requires }),
			...(isRecord(copy.reads) ? { reads: { ...copy.reads } } : {}),
			...(copy.refresh === undefined ? {} : { refresh: copyRefresh(copy.refresh) }),
		} as unknown as AnyCheck);
	}
	return { checks };
};

/** The scopes the engine runs a check at. It refuses a whole registry over one of scope `set`, so a plugin may have none. */
const SCOPES: ReadonlyArray<string> = ["document", "bundle"];
const KINDS: ReadonlyArray<string> = ["memoized", "opaque"];
const FACTS: ReadonlySet<unknown> = new Set(Object.values(ProfileFacts));
/** What a check's `refresh` reads, when it has any: a module wrote it, so nothing about its form is known. */
const refreshReads = (refresh: unknown): Readonly<Record<string, unknown>> =>
	isRecord(refresh) && isRecord(refresh.reads) ? refresh.reads : {};
/** The outside state a plugin's check may require: `secrets` is for okfit's own. */
const STATES: ReadonlyArray<unknown> = ["git", "disk"];

/** What is wrong with `check`, whose fields a module wrote and no type holds; `codes` are the plugin's own, qualified. */
const checkProblems = (check: AnyCheck, plugin: string, codes: ReadonlySet<string>): ReadonlyArray<string> => {
	const {
		status,
		run,
		reads,
		requires,
		refresh,
		documents,
		onEdit,
	}: Readonly<Partial<Record<keyof AnyCheck, unknown>>> = check;
	const named = `check "${check.id}"`;
	const problems: Array<string> = [];
	const prefix = `${plugin}/`;
	if (!check.id.startsWith(prefix) || !Plugin.LOCAL_NAME_PATTERN.test(check.id.slice(prefix.length))) {
		problems.push(`${named} must have an id of the form "${prefix}<name>", its name in lower case`);
	}
	for (const code of check.codes) {
		if (!codes.has(code) && !isLintCode(code)) {
			problems.push(
				`${named} emits the code "${code}", which the plugin does not declare and is no lint code of okfit`,
			);
		}
	}
	if (status !== "implemented") {
		const said = typeof status === "string" ? status : "unavailable";
		problems.push(`${named} has status "${said}" but a plugin's check is "implemented"`);
	}
	if (check.source !== "profile") {
		problems.push(`${named} has source "${check.source}" but a plugin's check is "profile"`);
	}
	if (!SCOPES.includes(check.scope))
		problems.push(`${named} has scope "${check.scope}", which is not "document" or "bundle"`);
	if (!KINDS.includes(check.kind)) problems.push(`${named} has kind "${check.kind}", which is none`);
	if (typeof run !== "function") problems.push(`${named} has no function \`run\``);
	if (!isRecord(reads)) problems.push(`${named} has no \`reads\``);
	else {
		for (const [name, fact] of Object.entries(reads)) {
			if (!FACTS.has(fact)) problems.push(`${named} reads "${name}", which is no fact a plugin may read`);
		}
	}
	if (documents !== undefined && documents !== "bundle" && documents !== "all") {
		problems.push(`${named} has a \`documents\` that is not "bundle"`);
	}
	if (onEdit !== undefined && onEdit !== "skip") problems.push(`${named} has an \`onEdit\` that is not "skip"`);
	// A memoized check may have none at all, which `Check.make` says.
	const wrong = refresh === undefined || check.kind === "memoized" ? undefined : refreshProblem(refresh);
	if (wrong !== undefined) problems.push(`${named} ${wrong}`);
	for (const [name, fact] of Object.entries(refreshReads(refresh))) {
		if (!FACTS.has(fact)) {
			problems.push(`${named} reads "${name}" in its refresh policy, which is no fact a plugin may read`);
		} else if (check.scope !== "document" && (fact as FactKey<unknown>).scope === "document") {
			problems.push(`${named} reads "${name}" in its refresh policy, a fact of one document, but runs over a bundle`);
		}
	}
	if (requires !== undefined && !Array.isArray(requires)) problems.push(`${named} has \`requires\` that is no list`);
	else {
		for (const state of requires ?? []) {
			if (!STATES.includes(state)) problems.push(`${named} requires "${state}", which a plugin's check may not`);
		}
	}
	if (problems.length > 0) return problems;
	try {
		// The module may have built it by hand: the rules `Check.make` holds every check to are asked again of the copy.
		Check.make(check as Parameters<typeof Check.make>[0]);
		return [];
	} catch (thrown) {
		return [textOf(thrown)];
	}
};

/** The checks `definition` gives, judged and frozen, or what is wrong with them. */
const checksOf = (definition: PluginDefinition): Result.Result<ReadonlyArray<AnyCheck>, ReadonlyArray<string>> => {
	if (definition.checks === undefined) return Result.succeed([]);
	let listed: unknown;
	try {
		listed = definition.checks(freshApi());
	} catch (thrown) {
		return Result.fail([`checks threw: ${textOf(thrown)}`]);
	}
	try {
		if (refusedPromise(listed)) {
			return Result.fail(["checks returned a promise: it must return the list of checks itself"]);
		}
		if (!Array.isArray(listed)) return Result.fail(["checks did not return a list of checks"]);
		const snapshot = snapshotChecks(listed);
		if ("problem" in snapshot) return Result.fail([snapshot.problem]);
		const codes = new Set(Object.keys(definition.codes ?? {}).map((code) => `${definition.name}/${code}`));
		const seen = new Set<string>();
		const problems = snapshot.checks.flatMap((check) => {
			if (seen.has(check.id)) return [`check "${check.id}" is given twice`];
			seen.add(check.id);
			return checkProblems(check, definition.name, codes);
		});
		if (problems.length > 0) return Result.fail(problems);
		for (const check of snapshot.checks) {
			for (const part of [
				check.codes,
				check.requires,
				check.reads,
				refreshReads(check.refresh),
				check.refresh,
				check,
			]) {
				Object.freeze(part);
			}
		}
		return Result.succeed(snapshot.checks);
	} catch (thrown) {
		return Result.fail([`what checks returned could not be read: ${textOf(thrown)}`]);
	}
};

const judge = (source: PluginSource): Result.Result<LoadedPlugin, PluginRejected> => {
	const { origin, display, version } = source;
	const refuse = (
		plugin: string,
		problems: ReadonlyArray<string>,
		code: PluginRejected["code"] = "plugin-unloadable",
	) => Result.fail(new PluginRejected({ plugin: plainLine(plugin), code, problems: problems.map(plainLine) }));
	const label = source.name ?? "(built-in)";
	if (refusedPromise(source.definition)) {
		return refuse(label, ["the default export is a promise: export the definition itself"]);
	}
	if (!isRecord(source.definition)) {
		return refuse(label, ["the default export is no plugin definition: export what `definePlugin` returns"]);
	}
	const decoded = Plugin.decode(source.definition, { builtin: origin === "builtin" });
	if (Result.isFailure(decoded)) {
		return refuse(
			label,
			decoded.failure.map(lineOf),
			decoded.failure.some(({ kind }) => kind === "contract-unsupported")
				? "plugin-contract-unsupported"
				: "plugin-unloadable",
		);
	}
	const definition = decoded.success;
	const { name } = definition;
	if (source.name !== undefined && source.name !== name) {
		return refuse(source.name, [
			`the plugin's own name is "${name}", so it must be declared as [plugins.${name}], not as [plugins.${source.name}]`,
		]);
	}
	const checks = checksOf(definition);
	if (Result.isFailure(checks)) return refuse(name, checks.failure);
	return Result.succeed(
		freezeDeep({
			name,
			origin,
			...(display === undefined ? {} : { display }),
			...(version === undefined ? {} : { version }),
			definition,
			checks: checks.success,
		}),
	);
};

/**
 * The one way a plugin loads, whatever it came from: judges its definition, holds it to the name it is declared under, and
 * calls its `checks` once with what okfit passes in. Every check must have an id in the plugin's namespace, given once, and
 * emit only codes the plugin declares and okfit's own lint codes. Anything else refuses the plugin whole.
 *
 * Total over a hostile definition: whatever its code throws or gives back is a {@link PluginRejected}. Its lines may quote
 * the plugin's own text, paths included.
 *
 * @public
 */
export const loadPlugin = (source: PluginSource): Effect.Effect<LoadedPlugin, PluginRejected> =>
	Effect.suspend(() => Effect.fromResult(judge(source)));
