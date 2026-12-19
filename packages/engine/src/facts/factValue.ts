import type { Fact, FactGraph } from "@effected/facts";
import { Result } from "effect";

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
