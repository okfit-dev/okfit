import type { AnyCheck, CheckReads, CheckScope, CheckStatus, CodeSource, RefreshPolicy } from "@okfit/core";
import { Check, Diagnostic } from "@okfit/core";
import { Effect } from "effect";

/** A fixture check that runs: how many times, and for which scope keys, in order. */
export interface Probe {
	readonly check: AnyCheck;
	/** The `file` of every run, in order (`""` for a run with none). */
	readonly runs: Array<string>;
	/** The codes the runner said were `off` for each run, sorted, in the order of `runs`. */
	readonly offs: Array<ReadonlyArray<string>>;
}

/** What a fixture check is declared with. */
export interface ProbeOptions {
	readonly id: string;
	readonly code: string;
	/** More codes the check may emit, after `code`. */
	readonly alsoCodes?: ReadonlyArray<string>;
	/** The report source of the check; `core.lint` unless it declares a profile's code or a core-owned family's. */
	readonly source?: CodeSource;
	readonly scope: CheckScope;
	readonly reads: CheckReads;
	readonly status?: CheckStatus;
	readonly kind?: "memoized" | "opaque";
	/** The refresh policy of an opaque check. */
	readonly refresh?: RefreshPolicy;
	/** The diagnostics a run gives, from the file it runs for and the values of the facts it reads; the default is none. */
	readonly give?: (input: {
		readonly file: string | undefined;
		readonly values: Readonly<Record<string, unknown>>;
	}) => ReadonlyArray<Diagnostic>;
	/** Replaces the whole run: a failure, a defect. */
	readonly effect?: Effect.Effect<ReadonlyArray<Diagnostic>, unknown>;
	/** Fails every run with what this gives for its file: a failure whose text depends on the document. */
	readonly failWith?: (file: string | undefined) => unknown;
}

/** A check that counts its runs and gives what `give` says; it never touches a service. */
export const probe = (options: ProbeOptions): Probe => {
	const runs: Array<string> = [];
	const offs: Array<ReadonlyArray<string>> = [];
	const declaration = {
		id: options.id,
		codes: [options.code, ...(options.alsoCodes ?? [])],
		source: options.source ?? "core.lint",
		scope: options.scope,
		status: options.status ?? "implemented",
		reads: options.reads,
		run: ({
			file,
			values,
			off,
		}: {
			readonly file: string | undefined;
			readonly values: Readonly<Record<string, unknown>>;
			readonly off?: ReadonlySet<string> | undefined;
		}) =>
			Effect.suspend(() => {
				runs.push(file ?? "");
				offs.push([...(off ?? [])].sort());
				if (options.failWith !== undefined) return Effect.fail(options.failWith(file));
				return options.effect ?? Effect.succeed(options.give?.({ file, values }) ?? []);
			}),
	} as const;
	const check =
		options.kind === "opaque"
			? Check.make({
					...declaration,
					kind: "opaque",
					...(options.refresh === undefined ? {} : { refresh: options.refresh }),
				})
			: Check.make({ ...declaration, kind: "memoized" });
	return { check, runs, offs };
};

/** One finding of `code` in `file`, as a check would give it. */
export const finding = (file: string, code: Diagnostic["code"], message: string): Diagnostic =>
	Diagnostic.make({ file, code, severity: "error", message });

/**
 * A bundle-scope check whose `run` is whatever `run` says, however wrong: a throw, a value that is no Effect, an Effect
 * whose result is no list of diagnostics. The cast is the point: a profile's code is third-party, and the runner must
 * hold against what its types forbid.
 */
export const hostile = (options: {
	readonly id: string;
	readonly code: string;
	readonly source?: ProbeOptions["source"];
	readonly run: () => unknown;
}): AnyCheck =>
	Check.make({
		id: options.id,
		codes: [options.code],
		source: options.source ?? "core.lint",
		scope: "bundle",
		status: "implemented",
		reads: {},
		kind: "memoized",
		run: options.run as unknown as () => Effect.Effect<ReadonlyArray<Diagnostic>>,
	});
