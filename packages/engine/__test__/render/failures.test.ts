import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { checkFailureMessage, isCheckFailure } from "../../src/checkFailure.js";
import { foldCheckFailures } from "../../src/render/failures.js";
import type { RenderedDiagnostic } from "../../src/render/sort.js";

const lint = (file: string, message: string, over: Partial<RenderedDiagnostic> = {}): RenderedDiagnostic => ({
	source: "core.lint",
	file,
	code: "footnote-undefined",
	severity: "error",
	message,
	...over,
});

const down = checkFailureMessage("git-down", "git could not be reached");
const FAILED = ["a.md", "b.md", "c.md"].map((file) => lint(file, down));

describe("what a failed check says", () => {
	it("is recognised by the one place that builds it, and by no other message", () => {
		assert.isTrue(isCheckFailure(down));
		assert.isFalse(isCheckFailure('check "git-down" refresh policy failed: late'));
		assert.isFalse(isCheckFailure('check "git-down" gave a diagnostic with a code it did not declare: x'));
		assert.isFalse(isCheckFailure("a link is broken"));
	});
});

describe("foldCheckFailures", () => {
	it.effect("a failure every document shares is one finding, on the first, that counts the others", () =>
		Effect.sync(() => {
			const folded = foldCheckFailures(FAILED);
			assert.deepStrictEqual(
				folded.map(({ file, message }) => [file, message]),
				[["a.md", `${down} (and 2 more documents)`]],
			);
		}),
	);

	it.effect("narrowed to a later document first, the failure stays on the document that was asked about", () =>
		Effect.sync(() => {
			const inScope = FAILED.filter(({ file }) => file === "b.md");
			assert.deepStrictEqual(
				foldCheckFailures(inScope).map(({ file, message }) => [file, message]),
				[["b.md", down]],
			);
			// Control: folding before the narrowing, as the engine once did, leaves nothing to show for b.md.
			assert.deepStrictEqual(
				foldCheckFailures(FAILED).filter(({ file }) => file === "b.md"),
				[],
			);
		}),
	);

	it.effect("one more document reads in the singular", () =>
		Effect.sync(() => {
			assert.strictEqual(foldCheckFailures(FAILED.slice(0, 2))[0]?.message, `${down} (and 1 more document)`);
		}),
	);

	it.effect("failures that differ each keep their own, and the order of the list is kept", () =>
		Effect.sync(() => {
			const other = checkFailureMessage("per-file", "cannot read b.md");
			const input = [
				lint("a.md", down),
				lint("b.md", other),
				lint("b.md", "a link is broken", { code: "broken-links", severity: "warning" }),
				lint("c.md", down),
			];
			assert.deepStrictEqual(
				foldCheckFailures(input).map(({ file, message }) => [file, message]),
				[
					["a.md", `${down} (and 1 more document)`],
					["b.md", other],
					["b.md", "a link is broken"],
				],
			);
		}),
	);

	it.effect("only a lint or profile finding of a document is folded: the same text elsewhere is left as it is", () =>
		Effect.sync(() => {
			const input = [
				lint("", down),
				lint("", down),
				lint("", down, { source: "profile" }),
				lint("", down, { source: "profile" }),
				lint("a.md", down, { source: "core.conformance" }),
				lint("b.md", down, { source: "core.conformance" }),
				lint("a.md", "same words"),
				lint("b.md", "same words"),
			];
			assert.deepStrictEqual(foldCheckFailures(input), input);
		}),
	);

	it.effect(
		"a failure of a profile's check every document shares folds as a core lint's does (a profile check, source profile)",
		() =>
			Effect.sync(() => {
				const failed = ["a.md", "b.md", "c.md"].map((file) =>
					lint(file, down, { source: "profile", code: "software-project/publication-drift", severity: "warning" }),
				);
				const folded = foldCheckFailures(failed);
				assert.deepStrictEqual(
					folded.map(({ file, source, message }) => [file, source, message]),
					[["a.md", "profile", `${down} (and 2 more documents)`]],
				);
				// Control: the same three as core lint findings fold the same way.
				assert.strictEqual(foldCheckFailures(FAILED).length, 1);
			}),
	);

	it("a failure of a core-owned family's check every document shares folds as a core lint's does", () => {
		const failed = ["a.md", "b.md", "c.md"].map((file) =>
			lint(file, down, { source: "markdown", code: "markdown/line-length" }),
		);
		assert.deepStrictEqual(
			foldCheckFailures(failed).map(({ file, source, message }) => [file, source, message]),
			[["a.md", "markdown", `${down} (and 2 more documents)`]],
		);
	});

	it.effect("two bundles do not fold into one another", () =>
		Effect.sync(() => {
			const input = [lint("a.md", down, { bundle: "one" }), lint("a.md", down, { bundle: "two" })];
			assert.deepStrictEqual(foldCheckFailures(input), input);
		}),
	);

	it.effect("nothing to fold returns what it was given", () =>
		Effect.sync(() => {
			const input = [lint("a.md", "a link is broken")];
			assert.deepStrictEqual(foldCheckFailures(input), input);
			assert.deepStrictEqual(foldCheckFailures([]), []);
		}),
	);
});
