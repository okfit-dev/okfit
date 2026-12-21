import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { Git } from "@effected/git";
import type { MountAction, MountOutcome, MountSpec, MountState } from "@okfit/engine";
import { MountGitError, MountPlumbing } from "@okfit/engine";
import { Effect, Layer, Option } from "effect";
import { GitFixtureRewrite } from "./network.js";
import { testProfiles } from "./profiles.js";

/** One call the recording `MountPlumbing` received. */
export interface MountCall {
	readonly op: "inspect" | "mount" | "update";
	readonly spec: MountSpec;
	/** `inspect` only. */
	readonly fetch?: boolean;
}

/** A `Repository` state with sensible defaults, overridable per field. */
export const repositoryState = (over: Partial<Extract<MountState, { _tag: "Repository" }>> = {}): MountState => ({
	_tag: "Repository",
	head: "a".repeat(40),
	branch: Option.some("main"),
	following: "main",
	ahead: 0,
	behind: 0,
	fetched: true,
	dirty: false,
	pin: Option.none(),
	urlMismatch: Option.none(),
	localConfig: [],
	operation: Option.none(),
	...over,
});

export const outcome = (action: MountAction, over: Partial<MountOutcome> = {}): MountOutcome => ({
	action,
	reason: Option.none(),
	detail: Option.none(),
	state: repositoryState(),
	...over,
});

type Answer<A> = (spec: MountSpec) => Effect.Effect<A, MountGitError>;

/**
 * A `MountPlumbing` that touches no git and records every call, in order, with `at` marking when a call started and
 * finished (for the sequential-order test). `answers` decide each reply per spec; the defaults are Missing / cloned.
 */
export const recordingMounts = (
	answers: {
		readonly inspect?: Answer<MountState>;
		readonly mount?: Answer<MountOutcome>;
		readonly update?: Answer<MountOutcome>;
	} = {},
) => {
	const calls: Array<MountCall> = [];
	const events: Array<string> = [];
	const run = <A>(op: MountCall["op"], spec: MountSpec, answer: Answer<A>, fetch?: boolean) =>
		Effect.gen(function* () {
			calls.push({ op, spec, ...(fetch === undefined ? {} : { fetch }) });
			events.push(`start ${op} ${spec.name}`);
			// Yields give a concurrent run every chance to interleave with this one.
			yield* Effect.yieldNow;
			yield* Effect.yieldNow;
			const result = yield* answer(spec);
			events.push(`end ${op} ${spec.name}`);
			return result;
		});
	const layer = Layer.succeed(MountPlumbing, {
		inspect: (spec, options) =>
			run("inspect", spec, answers.inspect ?? (() => Effect.succeed({ _tag: "Missing" } as const)), options.fetch),
		mount: (spec) =>
			run("mount", spec, answers.mount ?? (() => Effect.succeed(outcome("cloned", { state: { _tag: "Missing" } })))),
		update: (spec) => run("update", spec, answers.update ?? (() => Effect.succeed(outcome("unchanged")))),
	});
	return { calls, events, layer };
};

/** A git failure from the plumbing. */
export const gitFailure = (checkout: string, message = "boom"): MountGitError =>
	new MountGitError({ checkout, operation: "fetch", message });

/** The real `Git` under the kit fixture's environment with the Node platform: what `run.ts` reads the project root with. */
export const GitAndPlatform = Layer.mergeAll(Git.layer, GitFixtureRewrite).pipe(
	Layer.provideMerge(NodeServices.layer),
	Layer.provideMerge(NodeCrypto.layerDigest),
	Layer.provideMerge(testProfiles),
);
