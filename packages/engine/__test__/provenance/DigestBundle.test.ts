// The digest against JsoncFingerprint over a corpus that takes in every page of this repository's own mounted bundle. Only
// the okf tier runs it (lib/scripts/test-tiers.ts); the golden values are in Digest.test.ts.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { JsoncFingerprint } from "@effected/jsonc";
import { Effect } from "effect";
import { Derivation } from "../../src/provenance/Derivation.js";

const okfRoot = join(import.meta.dirname, "..", "..", "..", "..", "bundles", "shared", "bundles", "tooling");
const markdownUnder = (dir: string): Array<string> =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? markdownUnder(join(dir, entry.name))
			: entry.name.endsWith(".md")
				? [join(dir, entry.name)]
				: [],
	);

const corpus: ReadonlyArray<readonly [string, string]> = [
	["empty", ""],
	["ascii", "hello world"],
	["crlf", "a\r\nb\r\n"],
	["bare cr", "a\rb\r"],
	["bom", "﻿a\r\nb"],
	["non-bmp", "x \u{1F600} \u{1F9D1}‍\u{1F4BB} y"],
	["lone high surrogate", "a\uD800b"],
	["lone low surrogate", "a\uDC00b"],
	...markdownUnder(okfRoot).map((file): readonly [string, string] => [file, readFileSync(file, "utf8")]),
];

describe("Derivation.digestFull", () => {
	it.effect("is byte-identical to JsoncFingerprint.hashText over the corpus and the mounted bundle", () =>
		Effect.gen(function* () {
			assert.isAbove(corpus.length, 8);
			for (const [label, text] of corpus) {
				const ours = yield* Derivation.digestFull(text);
				const theirs = yield* JsoncFingerprint.hashText(text);
				assert.strictEqual(ours, theirs, label);
			}
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});
