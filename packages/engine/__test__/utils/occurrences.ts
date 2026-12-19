/** How many times `item` stands in `list`: `assert.include` passes at two, so an exactly-once assertion counts. */
export const occurrences = <A>(list: ReadonlyArray<A>, item: A): number =>
	list.filter((entry) => entry === item).length;
