import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Path } from "effect";
import { filePlaceOf, placeOf } from "../../src/session/places.js";

const volume = (caseSensitive: boolean) =>
	Layer.merge(
		MemoryFileSystem.layerWith({ "/w/a/okf/one.md": "x", "/w/A2/okf/one.md": "x" }, { caseSensitive }),
		Path.layer,
	);

describe("where a directory is", () => {
	for (const caseSensitive of [false, true]) {
		it.effect(
			`two spellings are ${caseSensitive ? "two directories" : "one"} as the disk says (${caseSensitive ? "it tells case apart" : "it finds a name in any case"})`,
			() =>
				Effect.gen(function* () {
					const here = yield* placeOf("/w/a/okf");
					const other = yield* placeOf("/W/A/okf");
					assert.isDefined(here.id);
					assert.strictEqual(other.id, caseSensitive ? undefined : here.id);
					const file = yield* filePlaceOf("/w/A/okf/one.md");
					assert.strictEqual(file.over.includes(here.id ?? ""), !caseSensitive);
				}).pipe(Effect.provide(volume(caseSensitive))),
		);
	}

	it.effect("one that is not there has no place of its own, and those of the nearest one above it that is", () =>
		Effect.gen(function* () {
			const parent = yield* placeOf("/w/a/okf");
			const absent = yield* placeOf("/w/a/okf/new/deeper");
			assert.isUndefined(absent.id);
			assert.deepStrictEqual(absent.over, parent.over);
			assert.strictEqual(parent.over[0], parent.id);
		}).pipe(Effect.provide(volume(true))),
	);
});
