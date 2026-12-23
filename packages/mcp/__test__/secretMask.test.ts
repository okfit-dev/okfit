import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "@okfit/core";
import { SecretEngine, SecretEngineError } from "@okfit/engine";
import { Derivation } from "@okfit/profiles";
import { Effect, FileSystem, Layer } from "effect";
import { copyFixtureProject } from "./utils/fixtureProject.js";
import { PlatformLayer, makeHarness } from "./utils/harness.js";

const MASK = "<secret masked by okfit>";
const WORD = "PLANTED";

/** Finds `PLANTED`, one place a line, and is over its limit for a text that holds `too-much`. */
const scanner = Layer.succeed(SecretEngine, {
	make: () =>
		Effect.succeed({
			scan: (text: string) =>
				text.includes("too-much")
					? Effect.fail(new SecretEngineError({ reason: "limit" }))
					: Effect.succeed({
							skipped: false,
							findings: text.split("\n").flatMap((line, at) => {
								const column = Buffer.byteLength(line.split(WORD)[0] ?? "") + 1;
								const location = { start_line: at + 1, end_line: at + 1 };
								return line.includes(WORD)
									? [
											{
												rule: "r",
												location: { ...location, start_column: column, end_column: column + WORD.length - 1 },
											},
										]
									: [];
							}),
						}),
		}),
});

interface Answer {
	readonly title: string;
	readonly raw: string;
	readonly frontmatter: Record<string, unknown>;
	readonly tier: string;
	readonly drift: { readonly edited_by: string | null } | null;
	readonly links: ReadonlyArray<{ readonly to: string }>;
	readonly secrets: { readonly checked: boolean; readonly masked: number; readonly reason: string | null };
}

/** `get_concept` and the concept resource for `metrics/planted`, whose file holds `text`. */
const served = (text: string, options: { readonly layer?: Layer.Layer<never>; readonly config?: string } = {}) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* copyFixtureProject("project");
		yield* fs.writeFileString(`${root}/bundle/metrics/planted.md`, text);
		if (options.config !== undefined) {
			const file = `${root}/.config/okfit.toml`;
			yield* fs.writeFileString(file, `${yield* fs.readFileString(file)}\n${options.config}`);
		}
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		const tool = yield* harness.callTool("get_concept", { id: "metrics/planted" });
		const resource = yield* harness.readResource("okf://concept/metrics/planted");
		const contents = resource.contents.map((one) => ("text" in one ? String(one.text) : ""));
		return { all: JSON.stringify([tool, resource]), answer: tool.structuredContent as unknown as Answer, contents };
	}).pipe(Effect.provide(options.layer ?? scanner), Effect.provide(PlatformLayer), Effect.scoped, Effect.orDie);

const file = (front: string, body: string) =>
	`---\ntype: Metric\ndescription: A metric.\n${front}\n---\n\n# Heading\n\n${body}\n`;

describe("a secret in a concept the server returns", { timeout: 60_000 }, () => {
	it.effect("is in no field of either answer, wherever the file holds it", () =>
		Effect.gen(function* () {
			for (const [front, body, count] of [
				["title: T", `Use ${WORD} here.`, 1],
				[`title: "key ${WORD}"`, "Body.", 1],
				[`title: T\ntoken: ${WORD}\ntags: [a, ${WORD}]`, `[x](/a/${WORD}.md)`, 3],
				[`title: T\nsources:\n  - resource: https://x.test/${WORD}`, "Body.", 1],
				// A key, so the frontmatter is no longer YAML once it is masked.
				[`title: T\n${WORD}: x`, "Body.", 1],
			] as const) {
				const { all, answer, contents } = yield* served(file(front, body));
				assert.notInclude(all, WORD, front);
				assert.deepStrictEqual(answer.secrets, { checked: true, masked: count, reason: null }, front);
				assert.include(answer.raw, MASK);
				assert.include(contents[0] ?? "", MASK);
				assert.include(contents[1] ?? "", `masked ${count} secret`);
				assert.include(contents[1] ?? "", "never write it back");
				assert.strictEqual(answer.tier, "unverified");
			}
		}),
	);

	it.effect("is not in the name of the editor a drift reports", () =>
		Effect.gen(function* () {
			const edited = (by: string) =>
				Effect.gen(function* () {
					const front = `title: T\ngenerated:\n  by: tool/${by}\n  at: 2026-06-01T00:00:00Z\nverified:\n  - by: human:ada\n    at: 2026-05-01T00:00:00Z`;
					const { concept } = Bundle.parseFile("metrics/planted.md", file(front, "Body."));
					if (concept === undefined) return assert.fail("control: a concept");
					const content = yield* Derivation.contentDigest(concept.frontmatter.raw, concept.document.source).pipe(
						Effect.provide(PlatformLayer),
					);
					const bound = `x-okfit-integrity:\n  verified:\n    by: human:ada\n    at: 2026-05-01T00:00:00Z\n    content: "${content}"`;
					return yield* served(file(`${front}\n${bound}`, "Body."));
				});
			const control = yield* edited("plain");
			assert.strictEqual(control.answer.drift?.edited_by, "tool/plain", "control: the drift names the editor");
			const { all, answer } = yield* edited(WORD);
			assert.strictEqual(answer.secrets.masked, 1);
			assert.isNotNull(answer.drift);
			assert.notInclude(all, WORD);
		}),
	);

	it.effect("is withheld with the whole text when only its decoded value holds it", () =>
		Effect.gen(function* () {
			for (const title of ['"\\x50LANTED"', '"PLAN\\\n  TED"']) {
				const { all, answer, contents } = yield* served(file(`title: ${title}`, "Body."));
				assert.notInclude(all, WORD, title);
				assert.strictEqual(answer.raw, MASK, title);
				assert.strictEqual(contents[0], MASK, title);
				assert.deepStrictEqual(answer.secrets, { checked: true, masked: 1, reason: null }, title);
			}
			const folded = yield* served(file('title: >-\n  one\n  two "x"', "Body."));
			assert.strictEqual(folded.answer.title, 'one two "x"');
		}),
	);

	it.effect("leaves a file with none as it is, with no note", () =>
		Effect.gen(function* () {
			const text = file("title: T", "Body.");
			const { answer, contents } = yield* served(text);
			assert.strictEqual(answer.raw, text);
			assert.deepStrictEqual(contents, [text]);
			assert.deepStrictEqual(answer.secrets, { checked: true, masked: 0, reason: null });
		}),
	);

	it.effect("says so when the text was not checked", () =>
		Effect.gen(function* () {
			const cases = [
				[{ layer: Layer.empty }, "the Betterleaks SDK is not installed"],
				[
					{ config: '[overrides.x]\nfiles = ["bundle/**"]\nlint = { secret_detected = "off" }\n' },
					"secret-detected is off",
				],
				[{}, "the scan did not finish"],
			] as const;
			for (const [options, reason] of cases) {
				const { answer, contents } = yield* served(file("title: T", "too-much"), options);
				assert.isFalse(answer.secrets.checked, reason);
				assert.include(answer.secrets.reason ?? "", reason);
				assert.include(contents[1] ?? "", reason);
			}
		}),
	);
});
