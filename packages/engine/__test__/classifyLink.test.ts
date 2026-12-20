import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { classifyLink } from "../src/confinement.js";
import { HANG_TIMEOUT, linkCases, linkFixture } from "./utils/linkFixture.js";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

// Real links on a real disk: the classification the implementation built on `relativeWithin` gave, held when the kit's
// `AtomicFile.checkReadable` replaced it. A dangling link pointing inside the root is `Outside`, a link that dangles.
describe("classifyLink over a real directory", () => {
	for (const { name, relative, classify } of linkCases) {
		it.effect(
			`${name}: ${classify}`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* linkFixture;
					const result = yield* Effect.result(classifyLink(root, relative));
					assert.strictEqual(result._tag, "Success");
					if (result._tag !== "Success") return;
					assert.deepStrictEqual(
						result.success,
						classify === "Confined" || classify === "Outside"
							? { _tag: classify }
							: { _tag: "Inside", inside: classify },
					);
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
	}
});
