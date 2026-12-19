import { assert } from "@effect/vitest";
import type { FactFailure, SnapshotNode } from "@effected/facts";
import { Graph, Result } from "effect";

/** Unwraps a fact read that must have succeeded; a failure fails the test with the failure's fact name and cause. */
export const ok = <A>(result: Result.Result<A, FactFailure>): A => {
	if (Result.isFailure(result)) {
		assert.fail(`expected a success, got a failure of ${result.failure.fact}: ${String(result.failure.cause)}`);
	}
	return result.success;
};

/**
 * Waits until the registry's own scheduler has dropped what nothing holds. The registry queues a removal with
 * `setImmediate`, and a zero timer has no fixed order against an immediate queued in the same turn: on a loaded host
 * the timer fires first, before the removal has run. So the wait takes the timer's turn and then queues its own
 * `setImmediate` from inside it. Immediates run in the order they were queued, so the registry's, queued earlier, has
 * run by the time this one resolves. One turn is enough: removing a node removes the parents nothing else holds in the
 * same call.
 */
export const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(() => setImmediate(resolve), 0));

/** The node data of a snapshot, sorted by name then key, so a test never depends on registry iteration order. */
export const snapshotNodes = (graph: Graph.Graph<SnapshotNode, "feeds">): ReadonlyArray<SnapshotNode> =>
	Array.from(Graph.values(Graph.nodes(graph))).sort(
		(a, b) => a.name.localeCompare(b.name) || (a.key ?? "").localeCompare(b.key ?? ""),
	);

/** The label of a snapshot node in a test: its name, and its key in brackets when it has one. */
export const snapshotLabel = (node: SnapshotNode): string =>
	node.key === undefined ? node.name : `${node.name}[${node.key}]`;
