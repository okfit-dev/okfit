import type { Graph } from "effect";
import { Equal, Result } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { UsageReason } from "./errors.js";
import { FactCycle, FactFailure, FactGraphUsageError } from "./errors.js";
import type { SnapshotNode } from "./snapshot.js";
import { buildSnapshot } from "./snapshot.js";

/**
 * A named input of the graph. `A` is carried as a phantom type.
 *
 * @internal
 */
export interface Source<A> {
	readonly kind: "source";
	readonly name: string;
	/** Never set; keeps `A` in the type. */
	readonly phantom?: A;
}

/**
 * A named derived value of the graph. `A` is carried as a phantom type.
 *
 * @internal
 */
export interface Fact<A> {
	readonly kind: "fact";
	readonly name: string;
	readonly key: string | undefined;
	/** Never set; keeps `A` in the type. */
	readonly phantom?: A;
}

/**
 * Reads a node from inside a fact's compute function, recording the dependency.
 *
 * @internal
 */
export type Read = <A>(node: Source<A> | Fact<A>) => A;

/**
 * A fact's compute function: synchronous, reading only through `read`.
 *
 * @internal
 */
export type Compute<A> = (read: Read) => A;

/**
 * Options of a source or a fact.
 *
 * @internal
 */
export interface NodeOptions<A> {
	/**
	 * Replaces `Equal.equals` as the test that a new value is the old one. It must not throw: a throw is counted as
	 * "not equal", so the new value propagates and the cutoff for that step is lost, and the error itself is dropped.
	 */
	readonly equals?: (previous: A, next: A) => boolean;
}

/**
 * One source set to one value. Opaque; built only by {@link set}.
 *
 * @internal
 */
export interface Change {
	readonly source: Source<unknown>;
}

/**
 * One fact computation, named by the fact and its family key.
 *
 * @internal
 */
export interface Recomputed {
	readonly name: string;
	readonly key: string | undefined;
}

/**
 * Facts of one shape, one per key, each created on first use and removed explicitly.
 *
 * @internal
 */
export interface Family<A> {
	readonly name: string;
	/**
	 * The fact for `key`, created on first use. Its `name` is the family's and its `key` is `key`. Refused inside the
	 * compute of another graph (`get-inside-compute`); inside its own graph's compute it is allowed.
	 */
	readonly get: (key: string) => Fact<A>;
	/**
	 * The fact for `key` when the family holds one, else `undefined`; creates nothing and builds nothing. Refused inside
	 * a compute (`get-inside-compute`): an absence read there records no dependency, so the fact would be memoized
	 * stale. Membership a fact needs must come from a source.
	 */
	readonly peek: (key: string) => Fact<A> | undefined;
	/** Drops the fact for `key`. `false` when there was none. */
	readonly remove: (key: string) => boolean;
	/**
	 * The keys of the members held now. Refused inside a compute (`get-inside-compute`): it reads without recording a
	 * dependency, so the fact would be memoized stale. Membership a fact needs must come from a source.
	 */
	readonly keys: () => ReadonlyArray<string>;
}

/**
 * Sources of one shape, one per key, each created on first use and removed explicitly. A member is a source named
 * `name[key]`.
 *
 * @internal
 */
export interface SourceFamily<A> {
	readonly name: string;
	/**
	 * The source for `key`, created on first use with `initial(key)`. Reading an existing member is allowed inside a
	 * compute of this graph, where `read` then records the dependency. Creating one is refused inside a compute
	 * (`get-inside-compute`): a fact would depend on a source that did not exist when its inputs were declared. So is any
	 * call from inside the compute of another graph. A throw from `initial` escapes and creates nothing.
	 */
	readonly get: (key: string) => Source<A>;
	/**
	 * The source for `key` when the family holds one, else `undefined`; creates nothing, claims no name and does not
	 * call `initial`. Refused inside a compute (`get-inside-compute`), for the reason `keys` is: an absence read there
	 * records no dependency, so the fact would be memoized stale.
	 */
	readonly peek: (key: string) => Source<A> | undefined;
	/**
	 * Releases the member for `key` with `removeSource`, under its refusal rules (`nested-commit` inside a compute and a
	 * running commit, `source-in-use` while a fact that is not a family member reads it, which removes nothing). `false`
	 * when there was no member.
	 */
	readonly remove: (key: string) => boolean;
	/**
	 * The keys of the members held now, in creation order. Refused inside a compute (`get-inside-compute`): it reads
	 * without recording a dependency, so the fact would be memoized stale.
	 */
	readonly keys: () => ReadonlyArray<string>;
}

type Equals = (previous: unknown, next: unknown) => boolean;

/** The change `set` builds: the opaque {@link Change} plus the value it carries. */
interface ValuedChange extends Change {
	readonly value: unknown;
}

/**
 * What a commit did.
 *
 * @internal
 */
export interface CommitResult {
	/** Names of the sources whose revision moved, in the order given. */
	readonly changed: ReadonlyArray<string>;
	/** Every fact the commit recomputed, in the order computed. */
	readonly recomputed: ReadonlyArray<Recomputed>;
}

/**
 * A dependency graph of sources and memoized facts, with early cutoff.
 *
 * @internal
 */
export interface FactGraph {
	readonly source: <A>(name: string, initial: A, options?: NodeOptions<A>) => Source<A>;
	readonly fact: <A>(name: string, compute: Compute<A>, options?: NodeOptions<A>) => Fact<A>;
	/**
	 * A family named `name`, whose member for each key is computed by `build(key)`. `build` runs outside any compute,
	 * and a throw from it does not escape `family.get`: the member is created all the same, and fails with that throw
	 * as its `FactFailure` (`fact` the family's name, `key` the member's key), the way a throw in a compute does. The
	 * failure is permanent for that key: `build` is not called again, and the member stays failed until `remove(key)`
	 * drops it and the next `family.get` builds it afresh.
	 */
	readonly family: <A>(name: string, build: (key: string) => Compute<A>, options?: NodeOptions<A>) => Family<A>;
	/**
	 * A family of sources named `name`, whose member for each key starts at `initial(key)`. Members are sources in every
	 * respect: set by `commit`, read by `read`, released by `removeSource`, and a member's revision moves with its
	 * writes. Its name is claimed like a node's, and each member's own name (`name[key]`) is claimed when it is created.
	 */
	readonly sourceFamily: <A>(name: string, initial: (key: string) => A, options?: NodeOptions<A>) => SourceFamily<A>;
	/**
	 * Applies the changes in one batch. A commit never throws because a compute or an `equals` did.
	 *
	 * A loop is a `FactCycle` failure however it arises, and its path names a family member as `name[key]`. One found
	 * through nested first computations has a closing fact with no dependency on the fact it tried to read. One that this
	 * commit creates between memoized facts is found by a walk over the registry's dependency edges when a fact first
	 * reads a computed fact (see `loopThrough`).
	 * Once the batch has settled, each closing fact is evaluated again, reading the now-memoized target and recording
	 * the missing dependency: a later change to anything the loop read then recovers it. The closing fact can
	 * therefore appear twice in `recomputed`, and three times in the commit that created the loop (the flush, a
	 * rebuild, and the settle).
	 *
	 * A loop that closes through a fact that is failing is still a loop: the new edge is walked even when the read finds
	 * an ordinary failure, and the cycle failure replaces it. A cycle failure's `fact` and `path` are diagnostic only.
	 *
	 * Each fact computes at most `MAX_RECOMPUTES` (64) times inside one `commit`, `get` or `family.get`, and again up
	 * to that many in the settle that follows. Past it the fact does not run its function and fails with a `FactCycle`
	 * whose path is its own label. That is a safety net, not the detection mechanism: detection never comes near it, and
	 * it exists so that a loop detection missed ends in a value whatever order the registry rebuilds in. A fact the
	 * bound stopped is a closer: the settle evaluates it again with a fresh count, one closer at a time, so it reads
	 * what it reads and a change to any of that recovers it, with the loop broken by one commit and nothing else. A fact
	 * that trips inside the settle itself is not collected again, and may then hold no dependencies and stay failed. The
	 * trade-off of one closer at a time: each closer's refresh is its own batch, so a closer that comes out different
	 * invalidates its dependents once for itself rather than once for the whole settle.
	 */
	readonly commit: (changes: ReadonlyArray<Change>) => CommitResult;
	/**
	 * The fact's value, computed on first use. A compute that threw, a failed dependency (the root failure, not a new
	 * one) and a cycle all arrive as the `Failure` side of the result. A usage error is thrown outside a compute;
	 * called from inside one it is recorded as that fact's failure instead.
	 *
	 * A fact that closed a cycle is evaluated a second time before `get` returns (see `commit`), so it appears twice in
	 * the run log of the read that found the loop.
	 */
	readonly get: <A>(fact: Fact<A>) => Result.Result<A, FactFailure>;
	/**
	 * A source's current value. Refused inside a compute (`get-inside-compute`): it reads without recording a
	 * dependency, so the fact would be memoized stale. Read the source through `read` there.
	 */
	readonly current: <A>(source: Source<A>) => A;
	/**
	 * A node's revision. A source's moves with each write that changes its value. A fact's is `0` until it first
	 * computes, then moves whenever a compute's result is not equal to the one before it under the fact's
	 * equality (the cutoff test of the graph itself): a recompute that gives an equal value, or fails again with the
	 * very same failure, leaves it. A move takes the next number of one counter for the whole graph, so no two moves,
	 * of one node or of two, give the same number: only an order (a later move is larger), never a count of changes.
	 * Refused inside a compute (`get-inside-compute`), for the same reason as `current`.
	 */
	readonly revision: (node: Source<unknown> | Fact<unknown>) => number;
	/**
	 * Facts computed outside a commit (a first `get`) since the last call; clears them. Refused inside a compute
	 * (`get-inside-compute`): it would swap out the buffer of a commit that is running.
	 */
	readonly takeLog: () => ReadonlyArray<Recomputed>;
	/**
	 * The live graph as an Effect `Graph`, for inspection and Mermaid output: every declared source, and every fact
	 * (or family member) that has been computed and not yet dropped; an edge runs from what is read to the fact that
	 * reads it. Read-only, and a copy: a later commit does not change a snapshot already taken. A family member
	 * removed with `family.remove` can still appear until the registry's next scheduler turn.
	 */
	readonly snapshot: () => Graph.DirectedGraph<SnapshotNode, "feeds">;
	/**
	 * Releases a source, and every family member that reads only it, directly or through other members released with
	 * it: their nodes leave the registry on its next scheduler turn (a `snapshot` taken before that can still list
	 * them), the families forget the members, and the source's name is free to declare again. Refused (`nested-commit`)
	 * inside a compute and inside a running commit.
	 *
	 * Reading a removed source, or a member released with it, is a defect: `current`, `revision`, `commit`, a second
	 * `removeSource`, `get` of the member, or a read inside a compute (which fails that fact) throws
	 * `FactGraphUsageError` with reason `removed`, whose message names the source. Nothing is read from, or written to,
	 * a removed source quietly.
	 *
	 * A fact that is not a family member, or reads another node besides, cannot be released with the source: it would
	 * keep a dependency on a node that is gone. That refuses the call (`source-in-use`) and removes nothing, so the
	 * caller drops the reader first.
	 */
	readonly removeSource: (source: Source<unknown>) => void;
	/** Releases the registry. Refused inside a compute and inside a running commit (`nested-commit`). */
	readonly dispose: () => void;
	/** How much loop detection has walked so far. For tests that pin its cost; nothing else reads it. */
	readonly walkStats: () => WalkStats;
	/**
	 * Opens a watch on the graph: from now on it notes every node whose revision moves (a source written to a different
	 * value, a fact that computes a value unequal to the one before, a fact's first value) and every node released with
	 * its family. A node is told by its {@link nodeId}, so a member released and built afresh under the same key is the
	 * same node to the watch. The runner decides what is owed from it.
	 */
	readonly watch: () => Watch;
}

/**
 * What a {@link FactGraph.watch} saw since it was last taken.
 *
 * @internal
 */
export interface Watch {
	/** The ids of the nodes that moved or were released since the last `take` (or since the watch opened), each once. */
	readonly take: () => ReadonlyArray<string>;
	/** Stops the watch noting anything. */
	readonly close: () => void;
}

/**
 * The cost of loop detection on one graph: the reachability walks made, and the nodes they visited in all.
 *
 * @internal
 */
export interface WalkStats {
	readonly walks: number;
	readonly visits: number;
}

/**
 * The id a {@link Watch} tells a node by: a source's name (a source family's member is `name[key]`), a plain fact's
 * name, and a family member's name and key.
 *
 * @internal
 */
export const nodeId = (node: { readonly name: string; readonly key?: string | undefined }): string =>
	node.key === undefined ? node.name : `${node.name}\0${node.key}`;

interface SourceRecord {
	readonly kind: "source";
	readonly name: string;
	readonly atom: Atom.Writable<unknown, unknown>;
	readonly equals: Equals;
	revision: number;
	/** Ends the graph's own hold on the source's node: what lets the registry drop it once `removeSource` has run. */
	readonly release: () => void;
	/** A source-family member's way out of its family, run by `removeSource`; a plain source has none. */
	drop?: () => void;
	/** Set by `removeSource`: every use of the handle is then a defect. */
	removed: boolean;
}

interface FactRecord {
	readonly kind: "fact";
	readonly name: string;
	readonly key: string | undefined;
	/** Holds a `Result<A, FactFailure>`: a compute that threw is a failure value, never an exception. */
	readonly atom: Atom.Atom<Result.Result<unknown, FactFailure>>;
	/** The graph's revision clock at the last compute that gave a result unequal to the one before: `0` until the first. */
	revision: number;
	/** The result of the last compute, which the next one is compared with; `undefined` before the first. */
	last: Result.Result<unknown, FactFailure> | undefined;
	/** A family member's way out of its family, for `removeSource`; a plain fact has none and cannot be released. */
	drop?: () => void;
	/** Set when `removeSource` released the member with its source: every use of the handle is then a defect. */
	removed: boolean;
	/**
	 * Set when the member left its family (`family.remove`, or `removeSource` releasing it). Its node can stay in the
	 * registry, still reading what it read, until the registry's next scheduler turn: `removeSource` does not count
	 * such a node as a reader that is still there.
	 */
	dropped: boolean;
}

/**
 * Sets a source to a value, for a commit.
 *
 * @internal
 */
export const set = <A>(source: Source<A>, value: A): Change => ({ source, value }) as ValuedChange;

/**
 * A fact's value, read through `facts`. A compute that threw is a bug in the engine, not a result, so it is rethrown as
 * the defect it is.
 *
 * @internal
 */
export const factValue = <A>(facts: FactGraph, fact: Fact<A>): A => {
	const read = facts.get(fact);
	if (Result.isFailure(read)) throw read.failure;
	return read.success;
};

/** How a fact is named in a cycle path: its name, and its family key in brackets when it has one. */
const labelOf = (record: SourceRecord | FactRecord): string =>
	record.kind === "fact" && record.key !== undefined ? `${record.name}[${record.key}]` : record.name;

const defaultEquals: Equals = (previous, next) => Equal.equals(previous, next);

/**
 * A node's own equality, or `Equal.equals`, with `A` erased the way the atoms hold it. A throw counts as "not equal":
 * upstream marks a node valid before it compares, so a comparison that threw would leave the old value in place.
 */
const equalsOf =
	<A>(options: NodeOptions<A> | undefined): Equals =>
	(previous, next) => {
		try {
			return ((options?.equals ?? defaultEquals) as Equals)(previous, next);
		} catch {
			return false;
		}
	};

/**
 * Two successes compare by the fact's equality. Two failures are equal when they are the same object, or when both are
 * cycles: a loop is found from more than one fact, and facts that chase each other round it with different cycle
 * failures would never settle, where one that is already failed with a cycle has nothing new to tell its dependents.
 * A cycle failure's `fact` and `path` therefore name a loop the fact was found in, possibly an earlier one: they are
 * diagnostic only, and a caller must not branch on them.
 */
const resultEquals =
	(equals: Equals) =>
	(previous: Result.Result<unknown, FactFailure>, next: Result.Result<unknown, FactFailure>): boolean => {
		if (previous._tag === "Success") return next._tag === "Success" && equals(previous.success, next.success);
		if (next._tag !== "Failure") return false;
		return (
			previous.failure === next.failure ||
			(previous.failure.cause instanceof FactCycle && next.failure.cause instanceof FactCycle)
		);
	};

/**
 * One compute in progress. `failure` is the root failure the graph itself raised inside it (a failed dependency, a
 * cycle, a usage error): the compute is failed with it even when its own code catches the throw.
 */
interface Frame {
	readonly record: FactRecord;
	/** The graph the compute belongs to: a call on another graph from inside it is refused. */
	readonly owner: object;
	failure: FactFailure | undefined;
}

/**
 * The most times one fact's compute may run inside one outermost call (`get`, `commit`, `family.get`, or the settle
 * that follows one). Past it the fact does not run its function: it is failed with a `FactCycle` whose path is its own
 * label (its name, and its key in brackets for a family member). A safety net, not the detection mechanism: no graph
 * that detection handles comes near it (the most runs of one fact seen in a commit is 4), and it exists so that a loop
 * detection missed ends in a value instead of a hang, whatever order the registry rebuilds in. The settle evaluates the
 * fact again, so it recovers when the loop is broken.
 *
 * @internal
 */
export const MAX_RECOMPUTES = 64;

// Module-level, shared by every graph: `Atom.batch` and a running compute are process-wide, so a fact on one graph
// that reaches into another graph is caught too. Both are restored in `finally`, so a throw never poisons the process.
let committing = false;
/** The computes in progress, outermost first: the cycle path, and "a compute is running" for `get` and `commit`. */
const computing: Array<Frame> = [];
/** The records of `computing`, kept in step with it: the constant-time test that a read closes a cycle. */
const computingRecords = new Set<FactRecord>();

/**
 * Options of {@link make}.
 *
 * @internal
 */
export interface MakeOptions {
	/** Turns the reachability walk off (default on). For tests that need the recompute bound to be what ends a loop. */
	readonly loopWalk?: boolean;
}

/**
 * Makes an empty graph over its own registry.
 *
 * @internal
 */
export const make = (options?: MakeOptions): FactGraph => {
	const walkEnabled = options?.loopWalk !== false;
	const registry = AtomRegistry.make();
	/** Identifies this graph on the frames of its computes. */
	const owner = {};
	const names = new Set<string>();
	/** The record of each handle this graph issued. Kept apart from `byAtom` so that a handle lookup never accepts an atom. */
	const records = new WeakMap<object, SourceRecord | FactRecord>();
	/** The record of each atom this graph declared, for the snapshot: a registry node whose atom is not here is not ours. */
	const byAtom = new WeakMap<object, SourceRecord | FactRecord>();
	/** The one place a node is entered in both maps, so a new kind of node cannot be left out of the snapshot. */
	const register = (handle: object, record: SourceRecord | FactRecord): void => {
		records.set(handle, record);
		byAtom.set(record.atom, record);
	};
	let buffer: Array<Recomputed> = [];
	/** The open watches, each with the ids it has not been told yet. */
	const watches = new Set<{ readonly pending: Set<string> }>();
	/** Tells every open watch that a node's revision moved, or that the node was released. */
	const moved = (record: SourceRecord | FactRecord): void => {
		if (watches.size === 0) return;
		const id = nodeId(record.kind === "fact" ? record : { name: record.name });
		for (const watch of watches) watch.pending.add(id);
	};
	/**
	 * The one counter every revision is drawn from. A node's revision is the value of this clock at its last change, so
	 * a number is never repeated across the graph: a member released and built afresh cannot reproduce a revision its
	 * earlier lifetime held.
	 */
	let revisionClock = 0;
	let disposed = false;

	/** The facts that closed a cycle since the last settle: they hold no dependency on the fact they tried to read. */
	const closers = new Set<FactRecord>();
	let settling = false;
	/** The facts whose last outcome is a cycle failure: each looks for a loop at every read, see `read`. */
	const looped = new Set<FactRecord>();
	let walks = 0;
	let visits = 0;
	/** How often each fact has computed inside the outermost call in progress; see {@link MAX_RECOMPUTES}. */
	const callRuns = new Map<FactRecord, number>();
	let depth = 0;
	/** Runs `body` as part of a call on this graph; the outermost one starts every fact's run count from zero. */
	const call = <T>(body: () => T): T => {
		if (depth++ === 0) callRuns.clear();
		try {
			return body();
		} finally {
			depth--;
		}
	};

	// Annotated, not inferred: TypeScript narrows after a call only when the callee's type is written out.
	const usage: (reason: UsageReason, detail: string) => never = (reason, detail) => {
		const error = new FactGraphUsageError({ reason, detail, message: `${reason}: ${detail}` });
		const frame = computing[computing.length - 1];
		if (frame !== undefined) {
			frame.failure ??= new FactFailure({ fact: frame.record.name, key: frame.record.key, cause: error });
		}
		throw error;
	};
	const live = (): void => {
		if (disposed) usage("disposed", "the graph was disposed");
	};
	/** Refuses a call that reads without recording a dependency, or swaps a commit's buffer, inside a compute. */
	const outsideCompute = (call: string, why: string): void => {
		if (computing.length > 0)
			usage("get-inside-compute", `${call} was called inside a fact's compute function; ${why}`);
	};
	const claim = (name: string): void => {
		live();
		if (names.has(name)) usage("duplicate-name", `a node named "${name}" already exists`);
		names.add(name);
	};
	const recordOf = (node: object): SourceRecord | FactRecord => {
		const record = records.get(node);
		if (record === undefined) usage("foreign-node", "the node was not declared on this graph");
		if (record.removed) {
			usage(
				"removed",
				record.kind === "source"
					? `the source "${record.name}" was removed`
					: `the fact "${labelOf(record)}" was released with the source it read`,
			);
		}
		return record;
	};
	const sourceOf = (node: object): SourceRecord => {
		const record = recordOf(node);
		if (record.kind !== "source") usage("foreign-node", `"${record.name}" is not a source`);
		return record;
	};

	const source = <A>(name: string, initial: A, options?: NodeOptions<A>): Source<A> => {
		claim(name);
		const equals = equalsOf(options);
		// Not Atom.make: it reads a function value as a read function and an Effect as asynchronous.
		const atom = Atom.withEquality(equals)(
			Atom.writable<unknown, unknown>(
				() => initial,
				(ctx, value) => ctx.setSelf(value),
			),
		);
		// Held by a mount, not `keepAlive`: a kept-alive node can never leave the registry, and `removeSource` ends this hold.
		const release = registry.mount(atom);
		const handle: Source<A> = { kind: "source", name };
		const record: SourceRecord = { kind: "source", name, atom, equals, revision: 0, release, removed: false };
		register(handle, record);
		return handle;
	};

	/** Whether anything reads `record` now: a fact nothing reads cannot close a loop. */
	const hasDependents = (record: FactRecord): boolean => (registry.getNodes().get(record.atom)?.children.size ?? 0) > 0;

	/**
	 * Whether a read of `target` by `reader` adds an edge that could close a loop the compute stack cannot see: the
	 * reader has dependents, the target has been computed, and the registry does not hold the edge yet. A steady-state
	 * recompute, a first computation and a fact nothing reads all answer false, so they never pay for a walk.
	 */
	const edgeIsNew = (reader: FactRecord, target: FactRecord): boolean => {
		const nodes = registry.getNodes();
		const readerNode = nodes.get(reader.atom);
		if (readerNode === undefined || readerNode.children.size === 0) return false;
		const targetNode = nodes.get(target.atom);
		if (targetNode === undefined || targetNode.currentState() === "uninitialized") return false;
		return !readerNode.parents.has(targetNode);
	};

	/**
	 * The cycle path `[reader, target, …, reader]` when `target` already depends on `reader` through the registry's
	 * edges, else `undefined`. A breadth-first walk up the parents of `target`, run only after the read has recorded the
	 * new edge. Conservative: a stale node keeps the parents of its last build, so it can report a loop that a rebuild
	 * in the same flush is about to drop (`settle` heals that), and it never misses one.
	 */
	const loopThrough = (reader: FactRecord, target: FactRecord): ReadonlyArray<string> | undefined => {
		if (!walkEnabled) return undefined;
		const nodes = registry.getNodes();
		const readerNode = nodes.get(reader.atom);
		const targetNode = nodes.get(target.atom);
		if (readerNode === undefined || targetNode === undefined) return undefined;
		walks++;
		/** For each node reached, the node it was reached from: the way back to `target`. */
		const via = new Map<AtomRegistry.Node<unknown>, AtomRegistry.Node<unknown> | undefined>([[targetNode, undefined]]);
		const queue: Array<AtomRegistry.Node<unknown>> = [targetNode];
		for (let index = 0; index < queue.length; index++) {
			const node = queue[index] as AtomRegistry.Node<unknown>;
			visits++;
			if (node === readerNode) {
				const chain: Array<string> = [];
				for (let at: AtomRegistry.Node<unknown> | undefined = node; at !== undefined; at = via.get(at)) {
					const found = byAtom.get(at.atom);
					chain.push(found === undefined ? "?" : labelOf(found));
				}
				return [labelOf(reader), ...chain.reverse()];
			}
			for (const parent of node.parents) {
				if (via.has(parent)) continue;
				via.set(parent, node);
				queue.push(parent);
			}
		}
		return undefined;
	};

	/**
	 * Builds the atom and handle of one fact: a plain fact (`keepAlive`, no key) or one member of a family (not kept
	 * alive: the family decides how long it lives).
	 */
	const build = <A>(
		name: string,
		key: string | undefined,
		compute: Compute<A>,
		options: NodeOptions<A> | undefined,
		keepAlive: boolean,
	): { readonly record: FactRecord; readonly handle: Fact<A> } => {
		const same = resultEquals(equalsOf(options));
		const readable = Atom.withEquality(same)(
			Atom.readable((get): Result.Result<unknown, FactFailure> => {
				const frame: Frame = { record, owner, failure: undefined };
				// Recorded on the frame as well as thrown: a compute that catches the throw is failed all the same.
				const fail = (failure: FactFailure): never => {
					frame.failure ??= failure;
					throw failure;
				};
				const read = ((node) => {
					const target = recordOf(node);
					if (target.kind === "source") return get(target.atom);
					if (computingRecords.has(target)) {
						const loop = computing.findIndex((entry) => entry.record === target);
						const path = [...computing.slice(loop).map((entry) => labelOf(entry.record)), labelOf(target)];
						// A fact that reads itself has nothing else to depend on, so it is never evaluated again.
						if (target !== record && !settling) closers.add(record);
						return fail(new FactFailure({ fact: name, key, cause: new FactCycle({ path }) }));
					}
					// A fact that is failed with a cycle and has dependents looks again at every read: the facts around it may
					// still hold the values they had before the loop, and reading one of those must not undo the failure. One
					// that nothing reads cannot close a loop. The walk comes after the read: the read records the edge and may
					// rebuild the target, which drops edges that a walk made first would have crossed.
					const fresh = (looped.has(record) && hasDependents(record)) || edgeIsNew(record, target);
					const held = get(target.atom);
					// An ordinary failure on a new edge still gets the walk: the edge may be the one that closes a loop, and the
					// loop is then the better answer. A cycle failure is already the answer, and needs no second walk.
					if (held._tag === "Failure" && held.failure.cause instanceof FactCycle) return fail(held.failure);
					if (fresh) {
						// A loop a commit created between memoized facts: the compute stack never held it.
						const path = loopThrough(record, target);
						if (path !== undefined) {
							// Handed to `settle`, which looks again once every node is valid and so heals a transient find.
							if (!settling) closers.add(record);
							return fail(new FactFailure({ fact: name, key, cause: new FactCycle({ path }) }));
						}
					}
					if (held._tag === "Failure") return fail(held.failure);
					return held.success;
				}) as Read;
				/** Notes whether the fact is now failed with a cycle, which is what makes it look for a loop at every read. */
				const outcome = (result: Result.Result<unknown, FactFailure>): Result.Result<unknown, FactFailure> => {
					if (result._tag === "Failure" && result.failure.cause instanceof FactCycle) looped.add(record);
					else looped.delete(record);
					// The registry's own cutoff test, so the revision moves exactly when dependents are told.
					if (record.last === undefined || !same(record.last, result)) {
						record.revision = ++revisionClock;
						moved(record);
					}
					record.last = result;
					return result;
				};
				// The hard bound: past MAX_RECOMPUTES runs inside one call the function does not run. Only inside a call, so a
				// rebuild the registry schedules by itself never meets a count left over from an earlier one.
				if (depth > 0) {
					const runs = (callRuns.get(record) ?? 0) + 1;
					callRuns.set(record, runs);
					if (runs > MAX_RECOMPUTES) {
						// With no reads, the fact has no dependencies left: `settle` evaluates it again with a fresh count, which
						// reads what it reads and gives the registry its edges back.
						if (!settling) closers.add(record);
						return outcome(
							Result.fail(new FactFailure({ fact: name, key, cause: new FactCycle({ path: [labelOf(record)] }) })),
						);
					}
				}
				buffer.push({ name, key });
				computing.push(frame);
				computingRecords.add(record);
				try {
					const value = compute(read);
					return outcome(frame.failure === undefined ? Result.succeed(value) : Result.fail(frame.failure));
				} catch (error) {
					return outcome(Result.fail(frame.failure ?? new FactFailure({ fact: name, key, cause: error })));
				} finally {
					computing.pop();
					computingRecords.delete(record);
				}
			}),
		);
		const record: FactRecord = {
			kind: "fact",
			name,
			key,
			atom: keepAlive ? Atom.keepAlive(readable) : readable,
			revision: 0,
			last: undefined,
			removed: false,
			dropped: false,
		};
		const handle: Fact<A> = { kind: "fact", name, key };
		register(handle, record);
		return { record, handle };
	};

	/**
	 * Once the outermost read or commit has unwound, evaluates again each fact that closed a cycle. The loop's other
	 * facts are memoized by then, so the closer now reads its target through the registry and records the dependency
	 * it could not record while the target was still computing. A change to anything the loop read then reaches the
	 * closer through its target, and the loop recovers when it is broken. Each refresh runs inside its own `Atom.batch`: a
	 * closer that comes out equal (the loop still exists) then leaves its dependents alone, where a refresh outside a
	 * batch would invalidate them. The batches are separate, not one, because one batch rebuilds every stale closer
	 * in a single pass, and a closer rebuilt inside another's build meets its target still on the stack: it records no
	 * dependency on it, and the loop never recovers through it. A closer found while settling is dropped, so
	 * a loop that still exists settles once and never retries.
	 */
	const settle = (): void => {
		if (settling || computing.length > 0 || closers.size === 0) return;
		const pending = [...closers];
		closers.clear();
		settling = true;
		// The settle has its own count, so a fact the bound stopped is evaluated afresh.
		callRuns.clear();
		try {
			for (const record of pending) Atom.batch(() => registry.refresh(record.atom));
		} finally {
			settling = false;
		}
	};

	const fact = <A>(name: string, compute: Compute<A>, options?: NodeOptions<A>): Fact<A> => {
		claim(name);
		return build(name, undefined, compute, options, true).handle;
	};

	const family = <A>(name: string, member: (key: string) => Compute<A>, options?: NodeOptions<A>): Family<A> => {
		claim(name);
		// The family's own hold on each member: `mount` keeps the node, and so its value, until `release` runs.
		const members = new Map<string, { readonly handle: Fact<A>; readonly drop: () => void; release: () => void }>();
		return {
			name,
			get: (key) => {
				live();
				const top = computing[computing.length - 1];
				if (top !== undefined && top.owner !== owner) {
					usage("get-inside-compute", "family.get was called inside another graph's compute function");
				}
				const held = members.get(key);
				if (held !== undefined) return held.handle;
				// `member` runs outside any compute, so a throw is made the member's own failure, the way a throw in a
				// compute is, instead of escaping this call.
				let compute: Compute<A>;
				try {
					compute = member(key);
				} catch (error) {
					compute = () => {
						throw error;
					};
				}
				const { record, handle } = build(name, key, compute, options, false);
				// Registered before `mount`: mounting computes the member, and a compute that asks for its own key finds it.
				const entry = {
					handle,
					// The one way out of the family, for `remove` and for `removeSource`. A second call finds nothing to do, and
					// must not drop a member built afresh for the key since.
					drop: () => {
						if (members.get(key) === entry) members.delete(key);
						record.dropped = true;
						moved(record);
						looped.delete(record);
						entry.release();
						entry.release = () => {};
					},
					release: () => {},
				};
				record.drop = entry.drop;
				members.set(key, entry);
				call(() => {
					entry.release = registry.mount(record.atom);
					settle();
				});
				return handle;
			},
			peek: (key) => {
				live();
				outsideCompute("peek", "membership a fact needs must come from a source");
				return members.get(key)?.handle;
			},
			remove: (key) => {
				live();
				if (computing.length > 0) usage("nested-commit", "remove was called inside a fact's compute function");
				const held = members.get(key);
				if (held === undefined) return false;
				held.drop();
				return true;
			},
			keys: () => {
				live();
				outsideCompute("keys", "membership a fact needs must come from a source");
				return [...members.keys()];
			},
		};
	};

	const sourceFamily = <A>(name: string, initial: (key: string) => A, options?: NodeOptions<A>): SourceFamily<A> => {
		claim(name);
		const members = new Map<string, Source<A>>();
		return {
			name,
			get: (key) => {
				live();
				const top = computing[computing.length - 1];
				if (top !== undefined && top.owner !== owner) {
					usage("get-inside-compute", "sourceFamily.get was called inside another graph's compute function");
				}
				const held = members.get(key);
				if (held !== undefined) return held;
				if (top !== undefined) {
					usage(
						"get-inside-compute",
						`sourceFamily.get cannot create "${name}[${key}]" inside a fact's compute function`,
					);
				}
				// `initial` runs before the name is claimed, so a throw leaves nothing behind.
				const handle = source(`${name}[${key}]`, initial(key), options);
				sourceOf(handle).drop = () => {
					if (members.get(key) === handle) members.delete(key);
				};
				members.set(key, handle);
				return handle;
			},
			peek: (key) => {
				live();
				outsideCompute("peek", "membership a fact needs must come from a source");
				return members.get(key);
			},
			remove: (key) => {
				live();
				const held = members.get(key);
				if (held === undefined) {
					if (computing.length > 0) usage("nested-commit", "remove was called inside a fact's compute function");
					return false;
				}
				// `removeSource` runs the member's `drop`, which takes it out of the map.
				removeSource(held);
				return true;
			},
			keys: () => {
				live();
				outsideCompute("keys", "membership a fact needs must come from a source");
				return [...members.keys()];
			},
		};
	};

	const commit = (changes: ReadonlyArray<Change>): CommitResult => {
		live();
		if (committing) usage("nested-commit", "commit was called while another commit was running");
		if (computing.length > 0) usage("nested-commit", "commit was called inside a fact's compute function");
		// Last write per source wins; the order is that of the first mention.
		const pending = new Map<SourceRecord, unknown>();
		for (const change of changes) {
			pending.set(sourceOf(change.source), (change as ValuedChange).value);
		}
		const changed: Array<string> = [];
		const outside = buffer;
		buffer = [];
		committing = true;
		try {
			call(() => {
				Atom.batch(() => {
					for (const [record, value] of pending) {
						if (record.equals(registry.get(record.atom), value)) continue;
						registry.set(record.atom, value);
						record.revision = ++revisionClock;
						moved(record);
						changed.push(record.name);
					}
				});
				settle();
			});
			return { changed, recomputed: buffer };
		} finally {
			committing = false;
			buffer = outside;
		}
	};

	const get = <A>(node: Fact<A>): Result.Result<A, FactFailure> => {
		live();
		if (computing.length > 0) usage("get-inside-compute", "get was called inside a fact's compute function; use read");
		const record = recordOf(node);
		if (record.kind !== "fact") usage("foreign-node", `"${record.name}" is not a fact`);
		return call(() => {
			registry.get(record.atom);
			// Settled before the value is returned, so a closer's second evaluation is what the caller sees.
			settle();
			return registry.get(record.atom) as Result.Result<A, FactFailure>;
		});
	};

	const snapshot = (): Graph.DirectedGraph<SnapshotNode, "feeds"> => {
		live();
		return buildSnapshot(registry.getNodes().values(), (atom) => {
			const record = byAtom.get(atom);
			if (record === undefined) return undefined;
			return record.kind === "source"
				? { kind: "source", name: record.name, key: undefined, revision: record.revision }
				: { kind: "fact", name: record.name, key: record.key, revision: record.revision };
		});
	};

	const removeSource = (handle: Source<unknown>): void => {
		live();
		if (committing) usage("nested-commit", "removeSource was called while a commit was running");
		if (computing.length > 0) usage("nested-commit", "removeSource was called inside a fact's compute function");
		const record = sourceOf(handle);
		const start = registry.getNodes().get(record.atom);
		// What goes with the source: the family members that read nothing but it and what is already going. A member that
		// reads another node too is not among them (it would keep a dependency on a node that is gone), and neither is a
		// plain fact, which the registry never lets go of.
		const going = new Set<AtomRegistry.Node<unknown>>(start === undefined ? [] : [start]);
		const queue = [...going];
		const members: Array<FactRecord> = [];
		for (let index = 0; index < queue.length; index++) {
			for (const child of (queue[index] as AtomRegistry.Node<unknown>).children) {
				if (going.has(child)) continue;
				const found = byAtom.get(child.atom);
				if (found?.kind !== "fact") continue;
				// A member that already left its family goes whatever else it reads (its drop has run, so it is not one of
				// `members`), and its own readers are checked below like any other's.
				if (found.dropped) {
					going.add(child);
					queue.push(child);
					continue;
				}
				if (found.drop === undefined) continue;
				if (![...child.parents].every((parent) => going.has(parent))) continue;
				going.add(child);
				queue.push(child);
				members.push(found);
			}
		}
		// Refused before anything is removed: a reader outside the set would be left on a node that goes.
		for (const node of going) {
			for (const child of node.children) {
				if (going.has(child)) continue;
				const found = byAtom.get(child.atom);
				usage(
					"source-in-use",
					`"${record.name}" cannot be removed: ${found === undefined ? "a node" : `"${labelOf(found)}"`} outside the family members that read only it still reads it`,
				);
			}
		}
		for (const member of members) {
			member.removed = true;
			closers.delete(member);
			member.drop?.();
		}
		record.removed = true;
		moved(record);
		record.release();
		names.delete(record.name);
		record.drop?.();
	};

	return {
		source,
		fact,
		family,
		sourceFamily,
		commit,
		get,
		current: <A>(node: Source<A>): A => {
			live();
			outsideCompute("current", "read the source through read");
			return registry.get(sourceOf(node).atom) as A;
		},
		revision: (node) => {
			live();
			outsideCompute("revision", "a revision read inside a compute records no dependency");
			return recordOf(node).revision;
		},
		snapshot,
		removeSource,
		walkStats: () => ({ walks, visits }),
		watch: () => {
			live();
			const open = { pending: new Set<string>() };
			watches.add(open);
			return {
				take: () => {
					const out = [...open.pending];
					open.pending.clear();
					return out;
				},
				close: () => {
					watches.delete(open);
					open.pending.clear();
				},
			};
		},
		takeLog: () => {
			live();
			outsideCompute("takeLog", "it would swap out the buffer of a running commit");
			const out = buffer;
			buffer = [];
			return out;
		},
		dispose: () => {
			if (disposed) return;
			if (committing) usage("nested-commit", "dispose was called while a commit was running");
			if (computing.length > 0) usage("nested-commit", "dispose was called inside a fact's compute function");
			disposed = true;
			registry.dispose();
		},
	};
};
