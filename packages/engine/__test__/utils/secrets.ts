import { Effect, Layer } from "effect";
import type { EngineFinding, EngineScan, SecretEngineOptions } from "../../src/secrets/engine.js";
import { SecretEngine, SecretEngineError } from "../../src/secrets/engine.js";

/** One-based lines at line feeds and one-based UTF-8 byte columns, the end inclusive: as the SDK places a finding. */
const locationOf = (text: string, from: number, length: number) => {
	const place = (offset: number) => {
		const lines = text.slice(0, offset).split("\n");
		return { line: lines.length, column: Buffer.byteLength(lines.at(-1) ?? "") };
	};
	const start = place(from);
	const end = place(from + length);
	return { start_line: start.line, end_line: end.line, start_column: start.column + 1, end_column: end.column };
};

/**
 * A secret scanner that finds each `word` its config lists as `regex = '''word'''` (`PLANT` with the built-in rules, which a
 * config with `useDefault` keeps), under the rule's `id`. A line that holds `fake:allow` is passed over while markers are
 * obeyed, a config that holds `refused` is refused, and a text that holds `too-much` is over the limit. The built-in rules
 * pass over a path that holds `env/lib/`, as the SDK's do, and a config with `prefilter = 'word'` one that holds `word`.
 */
export const fakeScanner = () => {
	const made: Array<SecretEngineOptions> = [];
	const scanned: Array<string> = [];
	const open = { count: 0 };
	const rulesOf = (toml: string | undefined): ReadonlyArray<readonly [id: string, word: string]> => {
		const own = [...(toml ?? "").matchAll(/id = "([^"]+)"\nregex = '''([^']+)'''/g)].map(
			([, id = "", word = ""]) => [id, word] as const,
		);
		return toml === undefined || toml.includes("useDefault = true") ? [["built-in", "PLANT"], ...own] : own;
	};
	const layer = Layer.succeed(SecretEngine, {
		make: (options) =>
			Effect.gen(function* () {
				made.push(options);
				if (options.toml?.includes("refused") === true) return yield* new SecretEngineError({ reason: "config" });
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						open.count += 1;
					}),
					() =>
						Effect.sync(() => {
							open.count -= 1;
						}),
				);
				const rules = rulesOf(options.toml);
				const passedOver = [
					...(rules.some(([id]) => id === "built-in") ? ["env/lib/"] : []),
					...[...(options.toml ?? "").matchAll(/^prefilter = '(.+)'$/gm)].map(([, word = ""]) => word),
				];
				return {
					scan: (text, path) =>
						Effect.suspend((): Effect.Effect<EngineScan, SecretEngineError> => {
							scanned.push(path ?? "(no path)");
							if (passedOver.some((word) => path?.includes(word) === true))
								return Effect.succeed({ findings: [], skipped: true });
							if (text.includes("too-much")) return Effect.fail(new SecretEngineError({ reason: "limit" }));
							const found: Array<EngineFinding> = [];
							for (const [rule, word] of rules)
								for (const { index } of text.matchAll(new RegExp(word, "g"))) {
									const line = text.slice(text.lastIndexOf("\n", index) + 1).split("\n", 1)[0] ?? "";
									if (options.markers && line.includes("fake:allow")) continue;
									found.push({ rule, location: locationOf(text, index, word.length) });
								}
							return Effect.succeed({ findings: found, skipped: false });
						}),
				};
			}),
	});
	return { layer, made, scanned, open };
};

/** One rule of a fake config. */
export const ruleOf = (id: string, word: string): string => `[[rules]]\nid = "${id}"\nregex = '''${word}'''\n`;
