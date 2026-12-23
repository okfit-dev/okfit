import type { Change, FactGraph, Source } from "@effected/facts";
import { FactGraph as Graph } from "@effected/facts";
import type { FoundSecret, SecretFactsShape, SecretScan } from "@okfit/core";
import { Effect, Exit, FileSystem, Option, Path, Result, Scope } from "effect";
import type { RevalidateTier } from "../session/tier.js";
import type { SecretsConfig, SecretsConfigProblem } from "./config.js";
import { findSecretsConfig } from "./config.js";
import type { SecretEngineError, SecretEngineScanner, SecretEngineShape } from "./engine.js";
import type { SecretsPolicy } from "./policy.js";
import { rangeOf } from "./position.js";

/** Why a bundle was not checked for secrets, as a closed set. @public */
export type SecretsProblem = SecretsConfigProblem | SecretEngineError["reason"];

/**
 * Whether a bundle is checked for secrets. `Outdated` is a bundle still checked by the last rules that worked, because
 * those of now do not. `configPath` names the config that was refused, when it was one.
 *
 * @public
 */
export type SecretsStatus =
	| { readonly _tag: "Checked" }
	| {
			readonly _tag: "NotChecked" | "Outdated";
			readonly problem: SecretsProblem;
			readonly configPath: Option.Option<string>;
	  };

/** One scan of a bundle: whose rules, and whether an allow marker in the text is obeyed. @internal */
export interface SecretsRules {
	/** The project whose Betterleaks config is used, and which the path given to the scanner is relative to. */
	readonly projectRoot: string;
	readonly markers: boolean;
	/** Scan only with a config of its own: a project that has none adds nothing. */
	readonly ownConfigOnly?: true;
}

/** What says which rules a root is scanned by. @internal */
export interface SecretsInputs {
	readonly projectRoot: string;
	readonly secretsPolicy?: SecretsPolicy | undefined;
}

/** @internal */
export interface SecretsEnv {
	readonly facts: FactGraph;
	readonly engine: SecretEngineShape;
	/** The engine's file system: the overlay, so an open config buffer is what is read. */
	readonly fileSystem: FileSystem.FileSystem;
	readonly path: Path.Path;
	/** What a root is scanned by now; `None` for one the engine does not hold. */
	readonly inputsOf: (root: string) => Option.Option<SecretsInputs>;
	/** The engine's own scope: what is still open is closed with it. */
	readonly scope: Scope.Scope;
}

/** @internal */
export interface Secrets {
	/** What the results of a check that requires `secrets` are made under: it moves when a root is scanned by other rules. */
	readonly revision: (root: string) => Source<string>;
	/**
	 * Reads the configs a root is scanned by and makes the scanners they ask for, when they are not the ones in hand. A
	 * config that is refused leaves the last good scanner in place. On the `edit` tier it reads them only for a root it has
	 * not read them for. Answers the changes to commit before asking what is owed.
	 */
	readonly refresh: (root: string, tier: RevalidateTier) => Effect.Effect<ReadonlyArray<Change>>;
	readonly factsFor: (root: string) => SecretFactsShape;
	readonly status: (root: string) => SecretsStatus | undefined;
	readonly release: (root: string) => void;
}

/** A rule's id as okfit prints it: the config wrote it, so one that is not a plain name is not repeated. */
const RULE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const ruleName = (rule: string): string => (RULE_ID.test(rule) ? rule : "custom rule");

/** One scanner, shared by every root and scan with the same rules, and the roots that hold it. */
interface Shared {
	readonly scanner: SecretEngineScanner;
	readonly scope: Scope.Closeable;
	readonly users: Set<string>;
}

/** What one of a root's scans came to at the last refresh: `held` is the scanner in force, `problem` why it is not today's. */
interface Slot {
	readonly rules: SecretsRules;
	readonly key: string | undefined;
	readonly problem: Option.Option<{ readonly problem: SecretsProblem; readonly configPath: Option.Option<string> }>;
}

const sameRules = (a: SecretsRules, b: SecretsRules | undefined): boolean =>
	a.projectRoot === b?.projectRoot && a.markers === b.markers && a.ownConfigOnly === b.ownConfigOnly;

/**
 * The rules a root is scanned by: its own project's, and for a bundle another project mounts, that project's first. The
 * mounting project obeys no allow marker in another repository's files, and opens that repository's config only when it is
 * trusted. The findings are joined, so a second scan adds and never takes away.
 */
const rulesOf = ({ projectRoot, secretsPolicy: policy }: SecretsInputs): ReadonlyArray<SecretsRules> => {
	if (policy === undefined) return projectRoot === "" ? [] : [{ projectRoot, markers: true }];
	const project: SecretsRules = { projectRoot: policy.projectRoot, markers: policy.standing === "own" };
	return policy.standing === "untrusted" ? [project] : [project, { projectRoot, markers: true, ownConfigOnly: true }];
};

const places = (found: ReadonlyArray<FoundSecret>): ReadonlyArray<FoundSecret> => {
	const kept = new Map<string, FoundSecret>();
	for (const secret of found) {
		const key = secret.range === undefined ? secret.rule : `${secret.range.offset}:${secret.range.length}`;
		if (!kept.has(key)) kept.set(key, secret);
	}
	return [...kept.values()].toSorted(
		(a, b) => (a.range?.offset ?? 0) - (b.range?.offset ?? 0) || (a.range?.length ?? 0) - (b.range?.length ?? 0),
	);
};

/**
 * The secret scanners of one engine: which rules each root is scanned by, the scanners made for them, and the
 * `SecretFacts` a check asks.
 *
 * @internal
 */
export const makeSecrets = (env: SecretsEnv): Secrets => {
	const { facts, engine, path } = env;
	const revisions = facts.sourceFamily<string>("secrets", () => "");
	const shared = new Map<string, Shared>();
	const slots = new Map<string, ReadonlyArray<Slot>>();
	/** Scopes nothing uses any more. Closing one is an effect, so a synchronous release leaves it for the next refresh. */
	const retired: Array<Scope.Closeable> = [];

	/** Lets go of every scanner `root` holds that is not in `kept`. */
	const letGo = (root: string, kept: ReadonlySet<string>): void => {
		for (const [key, held] of shared) {
			if (kept.has(key) || !held.users.delete(root) || held.users.size > 0) continue;
			shared.delete(key);
			retired.push(held.scope);
		}
	};
	const closeRetired = Effect.suspend(() =>
		Effect.forEach(retired.splice(0), (scope) => Scope.close(scope, Exit.void), { discard: true }),
	);

	/** What tells one scanner from another: its rules, those of the file they extend, and the markers. */
	const keyOf = (config: Exclude<SecretsConfig, { readonly _tag: "Refused" }>, markers: boolean) =>
		Effect.gen(function* () {
			if (config._tag === "BuiltIn") return JSON.stringify([markers]);
			// Only compared, never shown: a file that cannot be read is the scanner's to refuse.
			const extended = Option.isNone(config.extended)
				? ""
				: yield* env.fileSystem.readFileString(config.extended.value).pipe(Effect.orElseSucceed(() => ""));
			return JSON.stringify([markers, config.path, config.toml, extended]);
		});

	const obtain = (root: string, key: string, config: SecretsConfig, markers: boolean) =>
		Effect.gen(function* () {
			const held = shared.get(key);
			if (held !== undefined) {
				held.users.add(root);
				return;
			}
			const scope = yield* Scope.fork(env.scope);
			const scanner = yield* engine
				.make({ markers, ...(config._tag === "Toml" ? { toml: config.toml, path: config.path } : {}) })
				.pipe(
					Scope.provide(scope),
					Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, Exit.void) : Effect.void)),
				);
			shared.set(key, { scanner, scope, users: new Set([root]) });
		});

	/** One scan's slot after its config is read again: the scanner it asks for, or the one in hand and why it is still that. */
	const slotFor = (root: string, rules: SecretsRules, before: Slot | undefined): Effect.Effect<Slot> =>
		Effect.gen(function* () {
			const kept = before?.key;
			const config = yield* findSecretsConfig(rules.projectRoot).pipe(
				Effect.provideService(FileSystem.FileSystem, env.fileSystem),
				Effect.provideService(Path.Path, path),
			);
			if (config._tag === "Refused")
				return {
					rules,
					key: kept,
					problem: Option.some({ problem: config.problem, configPath: Option.some(config.path) }),
				};
			if (config._tag === "BuiltIn" && rules.ownConfigOnly === true)
				return { rules, key: undefined, problem: Option.none() };
			const key = yield* keyOf(config, rules.markers);
			const made = yield* Effect.result(obtain(root, key, config, rules.markers));
			if (Result.isSuccess(made)) return { rules, key, problem: Option.none() };
			const configPath =
				config._tag === "Toml" && made.failure.reason === "config" ? Option.some(config.path) : Option.none();
			return { rules, key: kept, problem: Option.some({ problem: made.failure.reason, configPath }) };
		});

	const refresh = (root: string, tier: RevalidateTier): Effect.Effect<ReadonlyArray<Change>> =>
		Effect.gen(function* () {
			const inputs = env.inputsOf(root);
			const wanted = Option.isNone(inputs) ? [] : rulesOf(inputs.value);
			const held = slots.get(root);
			if (
				tier === "edit" &&
				held !== undefined &&
				held.length === wanted.length &&
				wanted.every((r, at) => sameRules(r, held[at]?.rules))
			)
				return [];
			const before = held ?? [];
			const next = yield* Effect.forEach(wanted, (rules) =>
				slotFor(
					root,
					rules,
					before.find((slot) => sameRules(rules, slot.rules)),
				),
			);
			slots.set(root, next);
			const keys = next.flatMap((slot) => (slot.key === undefined ? [] : [slot.key]));
			letGo(root, new Set(keys));
			yield* closeRetired;
			// A slot with no scanner is part of what a result was made under: the scan is owed once there is one.
			return [Graph.set(revisions.get(root), JSON.stringify(next.map((slot) => slot.key ?? null)))];
		});

	const scanWith = (slot: Slot, scanner: SecretEngineScanner, root: string, file: string, text: string) =>
		scanner.scan(text, path.relative(slot.rules.projectRoot, path.join(root, file)).split(path.sep).join("/")).pipe(
			Effect.map(
				(findings): SecretScan => ({
					_tag: "Scanned",
					found: findings.map(({ rule, location }) => ({ rule: ruleName(rule), range: rangeOf(text, location) })),
				}),
			),
			Effect.orElseSucceed((): SecretScan => ({ _tag: "Incomplete", found: [] })),
		);

	return {
		revision: (root) => revisions.get(root),
		refresh,
		factsFor: (root) => ({
			scan: (file, text) =>
				Effect.gen(function* () {
					const scans = yield* Effect.forEach(slots.get(root) ?? [], (slot) => {
						const held = slot.key === undefined ? undefined : shared.get(slot.key);
						return held === undefined
							? Effect.succeed<SecretScan>({ _tag: "Scanned", found: [] })
							: scanWith(slot, held.scanner, root, file, text);
					});
					const found = places(scans.flatMap((scan) => scan.found));
					return { _tag: scans.some((scan) => scan._tag === "Incomplete") ? "Incomplete" : "Scanned", found };
				}),
		}),
		status: (root) => {
			const held = slots.get(root);
			if (held === undefined) return undefined;
			// The scan with no rules at all says more than one that is only behind.
			const failing = held.filter((slot) => Option.isSome(slot.problem));
			const slot = failing.find(({ key }) => key === undefined) ?? failing[0];
			if (slot === undefined || Option.isNone(slot.problem)) return { _tag: "Checked" };
			return { _tag: slot.key === undefined ? "NotChecked" : "Outdated", ...slot.problem.value };
		},
		release: (root) => {
			letGo(root, new Set());
			slots.delete(root);
			revisions.remove(root);
		},
	};
};
