import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Derivation } from "../../src/provenance/Derivation.js";

describe("Derivation.digestFull", () => {
	it.effect("pins golden sha256 values", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* Derivation.digestFull(""),
				"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
			);
			assert.strictEqual(
				yield* Derivation.digestFull("abc"),
				"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
			);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});
