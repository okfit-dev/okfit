import { UntrustedText } from "@effected/kit";
import type { DateTime, Duration, Effect, Path } from "effect";
import { Schema } from "effect";
import type { Digest } from "effect/crypto";
import type { CodeSource } from "./CoreCode.js";
import type { Diagnostic } from "./Diagnostic.js";
import { DiagnosticCode } from "./Diagnostic.js";
import type { FactKey } from "./Facts.js";
import type { OutsideService, OutsideState } from "./OutsideFacts.js";

/**
 * How much a check looks at in one run: one document, one bundle, or a whole bundle set.
 *
 * @public
 */
export type CheckScope = "document" | "bundle" | "set";

/**
 * The status of a check that cannot run here, with the reason a person reads in `okfit context` and
 * `describe_vocabulary`.
 *
 * @public
 */
export interface CheckUnavailable {
	readonly unavailable: string;
}

/**
 * Whether a check runs today; only `implemented` does. `planned` answers "not implemented"; {@link CheckUnavailable}
 * says why the check cannot run; `disabled-by-front-end` marks one a front end switched off, which the engine sets and
 * no check declares (`Check.make` refuses it).
 *
 * @public
 */
export type CheckStatus = "implemented" | "planned" | "disabled-by-front-end" | CheckUnavailable;

/**
 * The facts a check reads, by the name its `run` receives them under.
 *
 * @public
 */
export type CheckReads = Readonly<Record<string, FactKey<unknown>>>;

/**
 * The values of `T`'s facts, by the same names.
 *
 * @public
 */
export type ReadValues<T extends CheckReads> = {
	readonly [K in keyof T]: T[K] extends FactKey<infer A> ? A : never;
};

/**
 * What a memoized check's `run` receives. `file` is the bundle-relative path of the document a document-scope check
 * runs for, and `undefined` for any other scope. There is no clock: a memoized check reruns only when a fact it read
 * changed, so a clock it read would be no recorded read. A check that needs the time reads `Facts.Now`.
 *
 * @public
 */
export interface MemoizedInput<T extends CheckReads> {
	readonly root: string;
	readonly file: string | undefined;
	readonly values: ReadValues<T>;
	/**
	 * The codes of the check that are `off`, so a check that weighs one code at a cost (a digest, a lookup) can skip it:
	 * for a document run those `off` at its file, for a bundle run those `off` in every file. A code that is `off` in
	 * `[lint]` and set by an override is therefore not in the set of a bundle run. A document check does not run at all
	 * for a file where every one of its codes is `off`, so a finding that run would give about another file is not given:
	 * a check that reports about other files has the bundle scope. The runner reruns the check when a code's severity
	 * changes, so the set is as current as the result. Absent when the caller says nothing, which means none is off.
	 */
	readonly off?: ReadonlySet<string> | undefined;
}

/**
 * What an opaque check's `run` receives: a {@link MemoizedInput} and `now`, the clock of the event that owes the run.
 *
 * @public
 */
export interface OpaqueInput<T extends CheckReads> extends MemoizedInput<T> {
	readonly now: DateTime.Utc;
}

/**
 * A refresh policy's answer with its reason, for `okfit context` to show.
 *
 * @public
 */
export type RefreshAnswer =
	{ readonly _tag: "Refresh"; readonly reason: string } | { readonly _tag: "Reuse"; readonly reason: string };

/**
 * When an opaque check's stored result needs to run again: after `maxAge`, or when `check` (synchronous and
 * pure, over the facts it lists, the result's `age` and `now`) says so. A result made after `now` (the clock moved
 * back) has no age: it is due whatever the policy says, and `check` is not asked. A `check` that throws is treated as
 * answering refresh: the check runs, and its result carries an error diagnostic naming the failure.
 *
 * @public
 */
export type RefreshPolicy =
	| { readonly maxAge: Duration.Duration }
	| {
			readonly reads: CheckReads;
			readonly check: (input: {
				readonly age: Duration.Duration;
				readonly now: DateTime.Utc;
				readonly values: ReadValues<CheckReads>;
			}) => boolean | RefreshAnswer;
	  };

/**
 * What a check declares before it says how it runs: the shape `Check.make` takes (plus `kind` and
 * `refresh`) and `Check` extends. Scope rule on `reads`: a document-scope check may read a fact of any
 * scope; a bundle- or set-scope check may read bundle- and set-scope facts but never a document-scope one.
 *
 * @public
 */
export interface CheckDeclaration<T extends CheckReads, R, I extends MemoizedInput<T> = OpaqueInput<T>> {
	readonly id: string;
	/** The codes it may emit; severity is per code. */
	readonly codes: ReadonlyArray<string>;
	readonly source: CodeSource;
	readonly scope: CheckScope;
	readonly status: CheckStatus;
	/**
	 * Which documents a document-scope check is for: those of a bundle (`"bundle"`, the default), or also the Markdown files
	 * outside every bundle that `[markdown] files` selects (`"all"`). Such a file has no bundle, so an `"all"` check may read
	 * no fact but `Facts.Markdown` and `Facts.MarkdownSettings`. A profile's checks are for a bundle's documents.
	 */
	readonly documents?: "bundle" | "all";
	readonly reads: T;
	/**
	 * The outside state a memoized check's `run` reads through `GitFacts` and `DiskFacts`: the runner records the revision
	 * of each and reruns the check when one moves, and a `git` check never runs on a keystroke (`edit`) event. Declared, not
	 * inferred, because the runner must know before the first run. Absent means none. An opaque check declares none.
	 */
	readonly requires?: ReadonlyArray<OutsideState>;
	/**
	 * `"skip"`: the check does not run on a keystroke (`edit`) event. It keeps its last result through one, less what that
	 * says about a file whose text moved, and runs again on the next `full` event. For a memoized check whose run costs more
	 * than a keystroke may, such as one that reads files. An opaque check and one that requires `git` are skipped anyway.
	 */
	readonly onEdit?: "skip";
	// A method, not a property: its parameter is then bivariant, so a `Check<{ ... }, R>` is an `AnyCheck`.
	run(input: I): Effect.Effect<ReadonlyArray<Diagnostic>, unknown, R>;
}

/**
 * One check: the diagnostics it may emit, the facts it reads and how it runs. `memoized` runs again only when a
 * fact it read changed; `opaque` reads what the engine cannot see (`FileSystem`, `Git`) and follows `refresh`. The
 * kind is declared: `Check.make` types a memoized check's requirements down to `Digest`, `Path` and the outside-state
 * services it declares in `requires` (`GitFacts` for `git`, `DiskFacts` for `disk`), so a memoized check cannot require
 * `FileSystem` or `Git`, nor `GitFacts` without declaring it. `Path` is pure and fixed for the life of the engine, so a
 * result reused until a fact moves cannot go stale on it. A memoized check's `run` takes a
 * {@link MemoizedInput}, which has no `now`: it reads the clock as the fact `Facts.Now` and reruns when the clock moves.
 *
 * @public
 */
export interface Check<T extends CheckReads, R> extends CheckDeclaration<T, R> {
	readonly kind: "memoized" | "opaque";
	/** Opaque checks only. */
	readonly refresh?: RefreshPolicy;
}

/**
 * A check of any reads and requirements, for registries.
 *
 * @public
 */
// biome-ignore lint/suspicious/noExplicitAny: a registry holds checks of every requirement type
export type AnyCheck = Check<CheckReads, any>;

const isCode = Schema.is(DiagnosticCode);

const OUTSIDE_STATES: ReadonlyArray<string> = ["git", "disk", "secrets"];

/** Whether `text` still says something as the one plain line a front end prints: not only spaces and hidden characters. */
const isVisible = (text: string): boolean => UntrustedText.line(text, { limit: Number.POSITIVE_INFINITY }) !== "";

const assertValid = (
	spec: CheckDeclaration<CheckReads, unknown> & { readonly kind: string; readonly refresh?: unknown },
) => {
	if (spec.codes.length === 0) throw new Error(`Check "${spec.id}" must declare at least one code`);
	for (const code of spec.codes) {
		if (!isCode(code)) {
			throw new Error(
				`Check "${spec.id}" declares code "${code}", which is neither a core code (its families' codes included) nor a plugin's code ("<namespace>/<name>")`,
			);
		}
	}
	if (spec.status === "disabled-by-front-end") {
		throw new Error(
			`Check "${spec.id}" declares status "disabled-by-front-end", which only a front end's switch gives`,
		);
	}
	if (typeof spec.status === "object" && !isVisible(spec.status.unavailable)) {
		throw new Error(`Check "${spec.id}" is unavailable and gives no reason`);
	}
	if (spec.kind === "memoized" && spec.refresh !== undefined) {
		throw new Error(`Check "${spec.id}" is memoized and cannot declare refresh`);
	}
	if (spec.documents === "all") {
		if (spec.scope !== "document") {
			throw new Error(`Check "${spec.id}" has scope "${spec.scope}" and cannot declare documents "all"`);
		}
		if (spec.source === "profile") {
			throw new Error(
				`Check "${spec.id}" is a profile's and cannot declare documents "all": it runs over bundles only`,
			);
		}
	}
	const requires = spec.requires ?? [];
	if (spec.kind === "opaque" && requires.length > 0) {
		throw new Error(`Check "${spec.id}" is opaque and cannot declare requires (it reads what the engine cannot see)`);
	}
	for (const state of requires) {
		if (!OUTSIDE_STATES.includes(state)) {
			throw new Error(`Check "${spec.id}" requires "${state}", which is not outside state the engine serves`);
		}
	}
	for (const [name, key] of Object.entries(spec.reads)) {
		if (key.scope === "document" && spec.scope !== "document") {
			throw new Error(
				`Check "${spec.id}" has scope "${spec.scope}" and cannot read "${name}" (${key.name}), a ${key.scope}-scope fact`,
			);
		}
	}
};

/** @public */
export const Check = {
	/**
	 * Declares a check. Throws (a programming error) when `codes` is empty, a code is not a core `LintCode` or
	 * `ConformanceCode`, not a code of a family core owns (`markdown/<alias>`) and not a plugin's code
	 * (`<namespace>/<name>`), `status` is `disabled-by-front-end` or an `unavailable` with no visible reason, a memoized check declares `refresh`, a check of another scope or of a profile declares `documents` as `all`, or a bundle- or set-scope check reads a
	 * document-scope fact (a document-scope check may read a fact of any scope, and a set-scope check may read bundle- and set-scope facts). A memoized check's
	 * requirements are limited to the engine services core can name (`Digest.Digest` and `Path.Path`) at the type level, and its
	 * `run` receives no clock (read `Facts.Now`). A memoized check that uses `GitFacts` or `DiskFacts` must declare
	 * `requires: ["git"]` or `["disk"]`; a service it uses and did not declare does not compile. An opaque check
	 * declares no `requires` (it throws if it does), as does one that names a state the engine does not serve.
	 */
	make: ((
		spec: CheckDeclaration<CheckReads, unknown> & {
			readonly kind: "memoized" | "opaque";
			readonly refresh?: RefreshPolicy;
		},
	) => {
		assertValid(spec);
		return spec;
	}) as {
		<
			T extends CheckReads,
			const Q extends ReadonlyArray<OutsideState> = readonly [],
			R extends Digest.Digest | Path.Path | OutsideService<Q[number]> = never,
		>(
			spec: Omit<CheckDeclaration<T, R, MemoizedInput<T>>, "requires"> & {
				readonly kind: "memoized";
				readonly refresh?: never;
				readonly requires?: Q;
			},
		): Check<T, R>;
		<T extends CheckReads, R>(
			spec: CheckDeclaration<T, R> & {
				readonly kind: "opaque";
				readonly refresh?: RefreshPolicy;
				readonly requires?: never;
			},
		): Check<T, R>;
	},
	/** A refresh policy's answer: run the check again. */
	refresh: (reason: string): RefreshAnswer => ({ _tag: "Refresh", reason }),
	/** A refresh policy's answer: keep the stored result. */
	reuse: (reason: string): RefreshAnswer => ({ _tag: "Reuse", reason }),
};
