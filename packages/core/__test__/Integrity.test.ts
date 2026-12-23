import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument, MarkdownParseOptions } from "@effected/markdown";
import { YamlFrontmatter } from "@effected/markdown/yaml";
import { Effect, Option, Result, Schema } from "effect";
import { Digest, INTEGRITY_KEY, Integrity } from "../src/Integrity.js";
import { decodeConcept } from "../src/internal/frontmatter.js";

describe("Integrity", () => {
	it("accepts a 16-hex digest and rejects other lengths and cases", () => {
		assert.isTrue(Result.isSuccess(Schema.decodeUnknownResult(Digest)("9a1c3f07b2e8d415")));
		assert.isTrue(Result.isFailure(Schema.decodeUnknownResult(Digest)("9A1C3F07B2E8D415")));
		assert.isTrue(Result.isFailure(Schema.decodeUnknownResult(Digest)("9a1c3f07")));
		assert.isTrue(Result.isFailure(Schema.decodeUnknownResult(Digest)("a".repeat(64))));
	});

	it("decodes both slots and either alone", () => {
		const both = Schema.decodeUnknownSync(Integrity)({
			generated: { body: "47fef58df84c6eb2" },
			verified: { by: "human:spencer", at: "2026-10-10T18:00:00Z", content: "9a1c3f07b2e8d415" },
		});
		assert.strictEqual(both.generated?.body, "47fef58df84c6eb2");
		assert.strictEqual(both.verified?.by, "human:spencer");
		assert.isUndefined(Schema.decodeUnknownSync(Integrity)({ generated: { body: "47fef58df84c6eb2" } }).verified);
	});

	it("reads the digests of cited files beside the binding, keyed by the cited value as written", () => {
		const decoded = Schema.decodeUnknownSync(Integrity)({
			verified: {
				by: "human:spencer",
				at: "2026-10-10T18:00:00Z",
				content: "9a1c3f07b2e8d415",
				resources: { "../../src/limit.ts": "3f1c09ab77d2e415", "api:src/auth.ts": "1234567890123456" },
			},
		});
		assert.deepStrictEqual(decoded.verified?.resources, {
			"../../src/limit.ts": "3f1c09ab77d2e415",
			"api:src/auth.ts": "1234567890123456",
		});
	});

	it("an unreadable digest is dropped alone and never voids the human's binding", () => {
		const binding = { by: "human:spencer", at: "2026-10-10T18:00:00Z", content: "9a1c3f07b2e8d415" };
		const resourcesOf = (resources: unknown) => {
			const { verified } = Schema.decodeUnknownSync(Integrity)({ verified: { ...binding, resources } });
			assert.strictEqual(verified?.content, "9a1c3f07b2e8d415");
			return verified?.resources;
		};
		assert.deepStrictEqual(resourcesOf({ "a.ts": "nope", "b.ts": "3f1c09ab77d2e415", "c.ts": 7 }), {
			"b.ts": "3f1c09ab77d2e415",
		});
		for (const notAMap of ["text", 7, null, ["3f1c09ab77d2e415"]]) assert.deepStrictEqual(resourcesOf(notAMap), {});
		assert.isUndefined(Schema.decodeUnknownSync(Integrity)({ verified: binding }).verified?.resources);
	});

	it("keeps a cited value named like an object member as an ordinary key", () => {
		const resources = JSON.parse('{"__proto__":"3f1c09ab77d2e415","constructor":"3f1c09ab77d2e415"}');
		const decoded = Schema.decodeUnknownSync(Integrity)({
			verified: { by: "human:spencer", at: "2026-10-10T18:00:00Z", content: "9a1c3f07b2e8d415", resources },
		});
		assert.deepStrictEqual(Object.keys(decoded.verified?.resources ?? {}), ["__proto__", "constructor"]);
	});

	it("names the top-level frontmatter key `x-okfit-integrity`", () => {
		assert.strictEqual(INTEGRITY_KEY, "x-okfit-integrity");
	});

	it.effect("decodes the family from the literal x-okfit-integrity key in real YAML", () =>
		Effect.gen(function* () {
			const text = "---\ntype: Module\nx-okfit-integrity:\n  generated:\n    body: 0123456789abcdef\n---\n\nBody\n";
			const document = yield* MarkdownDocument.parse(text, MarkdownParseOptions.make({ frontmatter: true }));
			const node = document.root.children[0] as Extract<
				(typeof document.root.children)[number],
				{ readonly type: "frontmatter" }
			>;
			const raw = (yield* YamlFrontmatter.decode(node)) as Record<string, unknown>;
			const result = decodeConcept(raw, { file: "m.md", document, node });
			const concept = Option.getOrThrow(result.concept);
			assert.strictEqual(concept.integrity?.generated?.body, "0123456789abcdef");
			assert.deepStrictEqual(result.diagnostics, []);
		}),
	);

	it.effect("reads a legacy `integrity:` block as an unknown extra, so it is unverified until sync runs", () =>
		Effect.gen(function* () {
			const text = "---\ntype: Module\nintegrity:\n  generated:\n    body: 0123456789abcdef\n---\n\nBody\n";
			const document = yield* MarkdownDocument.parse(text, MarkdownParseOptions.make({ frontmatter: true }));
			const node = document.root.children[0] as Extract<
				(typeof document.root.children)[number],
				{ readonly type: "frontmatter" }
			>;
			const raw = (yield* YamlFrontmatter.decode(node)) as Record<string, unknown>;
			const concept = Option.getOrThrow(decodeConcept(raw, { file: "m.md", document, node }).concept);
			assert.isUndefined(concept.integrity);
			assert.isDefined(concept.extensions.integrity);
		}),
	);
});
