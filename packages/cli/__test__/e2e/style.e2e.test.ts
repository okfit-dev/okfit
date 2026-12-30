/**
 * @module-tag e2e
 */

// `okfit style` through the built bin: a rule, a group and a word are looked up, the graph is printed alone, and the examples of
// a style are checked.

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { StyleEnvelope } from "@okfit/engine";
import { Effect } from "effect";
import { treeDigest } from "../../../mcp/__test__/utils/treeDigest.js";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";

const PLUGIN = `export default {
	contract: 1,
	name: "house",
	style_groups: { words: { title: "Words" } },
	style_rules: {
		use: {
			title: "use",
			guidance: "Write use.",
			group: "words",
			check: {
				kind: "word", word: "use", replaces: { utilize: "report" },
				patterns: [{ find: new RegExp("a" + String.fromCodePoint(0x202e) + "b", "u"), say: "nothing" }],
			},
			examples: [{ bad: "We utilize it.", good: "We use it." }],
		},
		wrong: {
			title: "wrong", guidance: "Omit it.", check: { kind: "word", word: "", replaces: { simply: "report" } },
			examples: [{ bad: "It is fine.", good: "It is simply fine." }],
		},
	},
	styles: { docs: { rules: { use: true } }, bad: { rules: { use: true, wrong: true } } },
};
`;

const project = (bundle: string) => ({
	"okfit.toml": `[bundle]\npath = "okf"\n${bundle}\n\n[plugins.house]\npath = "house.mjs"\n`,
	"house.mjs": PLUGIN,
	"okf/index.md": "# Index\n",
});

const seeded = (seed: Record<string, string>) =>
	Effect.promise(async () => {
		const sandbox = await makeSandbox("okfit-style-");
		await writeSeedInto(sandbox.cwd, seed);
		return sandbox;
	});
const json = (sandbox: Sandbox, ...args: ReadonlyArray<string>) =>
	Effect.map(runOkfit(["style", ...args, "--format", "json"], sandbox), ({ stdout, exitCode }) => ({
		exitCode,
		envelope: JSON.parse(stdout) as StyleEnvelope,
	}));

describe("okfit style", () => {
	it.effect("shows the selected style, a rule by its bare name and a word, and changes no file", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded(project('style = "house/docs"'));
			const before = yield* treeDigest(sandbox.cwd);
			const overview = yield* runOkfit(["style"], sandbox);
			assert.deepStrictEqual(
				[overview.exitCode, overview.stdout],
				[0, "style: house/docs\n\nhouse/words  Words\n  house/use  use\n"],
			);
			const rule = yield* json(sandbox, "use");
			assert.deepStrictEqual(
				[rule.exitCode, rule.envelope.rule?.id, rule.envelope.rule?.in_style],
				[0, "house/use", true],
			);
			const pattern = rule.envelope.rule?.check;
			assert.strictEqual(pattern?.kind === "word" ? pattern.patterns[0]?.pattern : "", "/a<U+202E>b/u");
			const word = yield* runOkfit(["style", "--word", "In Order  To"], sandbox);
			assert.strictEqual(word.exitCode, 0);
			assert.include(word.stdout, '"in order to": write "to" (okfit/to)');
			assert.include(word.stdout, "the bundle's style does not include this rule");
			const none = yield* runOkfit(["style", "--word", "order"], sandbox);
			assert.deepStrictEqual([none.exitCode, none.stdout], [0, 'No rule names "order".\n']);
			assert.strictEqual(yield* treeDigest(sandbox.cwd), before);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("says that no style is selected, and exits 0 with a bundle that is not there yet", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded({ "okfit.toml": '[bundle]\npath = "okf"\n' });
			const result = yield* runOkfit(["style"], sandbox);
			assert.strictEqual(result.exitCode, 0);
			assert.include(result.stdout, "no writing style is selected\n");
			assert.include(result.stdout, "okfit/plain");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("prints the graph alone", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded(project(""));
			const mermaid = yield* runOkfit(["style", "--graph", "mermaid"], sandbox);
			assert.deepStrictEqual([mermaid.exitCode, mermaid.stderr], [0, ""]);
			assert.match(mermaid.stdout, /^flowchart TD\n/);
			assert.include(mermaid.stdout, "house/use");
			assert.match((yield* runOkfit(["style", "--graph", "dot"], sandbox)).stdout, /^digraph/);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("checks the examples of the style, or of the one rule, and exits 1 for a wrong one", () =>
		Effect.gen(function* () {
			const good = yield* seeded(project('style = "house/docs"'));
			const passed = yield* runOkfit(["style", "--check"], good);
			assert.deepStrictEqual([passed.exitCode, passed.stdout], [0, "1 rule with examples, 0 failures\n"]);
			const bad = yield* seeded(project('style = "house/bad"'));
			const failed = yield* runOkfit(["style", "--check"], bad);
			assert.strictEqual(failed.exitCode, 1);
			assert.include(failed.stdout, "house/wrong: example 1, bad: no finding in: It is fine.\n");
			assert.include(failed.stdout, "house/wrong: example 1, good: a finding in: It is simply fine.");
			assert.strictEqual((yield* runOkfit(["style", "use", "--check"], bad)).exitCode, 0);
			const broken = yield* seeded(project('style = "house/gone"'));
			for (const args of [["--check"], ["house/use", "--check"]]) {
				const result = yield* runOkfit(["style", ...args], broken);
				assert.strictEqual(result.exitCode, 1, args.join(" "));
				assert.include(result.stdout, 'the selected style "house/gone" cannot be used; okfit validate says why');
			}
			assert.strictEqual((yield* json(broken, "--check")).exitCode, 1);
			assert.strictEqual((yield* runOkfit(["style"], broken)).exitCode, 0);
			assert.strictEqual((yield* runOkfit(["style", "--check"], yield* seeded(project("")))).exitCode, 0);
			const other = yield* seeded({
				...project('style = "house/docs"'),
				"house.mjs": PLUGIN.replace("styles: {", "styles: { gone: { rules: { none: true } },"),
			});
			const named = yield* runOkfit(["style", "house/gone", "--check"], other);
			assert.strictEqual(named.exitCode, 1);
			assert.include(named.stdout, "house/gone is a style, but it cannot be used; okfit validate says why\n");
			const one = yield* json(bad, "wrong", "--check");
			assert.deepStrictEqual([one.exitCode, one.envelope.examples?.failures.length], [1, 2]);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("refuses a name nothing has with those near it, in both formats", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded(project('style = "house/docs"'));
			const result = yield* runOkfit(["style", "sinse-for-because"], sandbox);
			assert.strictEqual(result.exitCode, 64);
			assert.include(result.stderr, "did you mean okfit/since-for-because?");
			const error = yield* runOkfit(["style", "sinse-for-because", "--format", "json"], sandbox);
			assert.strictEqual(error.exitCode, 64);
			assert.include(error.stdout, "StyleNameError");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("refuses options that cannot go together", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded(project('style = "house/docs"'));
			for (const args of [
				["use", "--word", "use"],
				["use", "--graph", "dot"],
				["--word", "use", "--graph", "dot"],
				["--word", "use", "--check"],
				["--graph", "dot", "--check"],
				["--graph", "dot", "--format", "json"],
				["--word", " "],
				["--word", "word ".repeat(41).trim()],
				["--word", String.fromCodePoint(0x202e)],
			]) {
				const { exitCode, stderr } = yield* runOkfit(["style", ...args], sandbox);
				assert.strictEqual(exitCode, 64, args.join(" "));
				assert.match(stderr, /--(?:word|graph|check)/, args.join(" "));
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("tells a named bundle that is not mounted as context does", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded({
				"okfit.toml":
					'[bundle]\npath = "okf"\nstyle = "plain"\n\n[checkouts.docs]\nrepo = "github.com/example/docs"\npath = "docs"\nkind = "path"\n\n[bundles.notes]\ncheckout = "docs"\npath = "notes"\n',
				"okf/index.md": "# Own\n",
			});
			const context = yield* runOkfit(["context", "--bundle", "notes"], sandbox);
			const line = context.stdout.split("\n").find((text) => text.includes("not mounted"));
			assert.isDefined(line);
			for (const args of [[], ["--check"], ["use"], ["--word", "utilize"]]) {
				const result = yield* runOkfit(["style", ...args, "--bundle", "notes"], sandbox);
				assert.deepStrictEqual([result.exitCode, result.stdout], [context.exitCode, `${line}\n`], args.join(" "));
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("answers for the project's own bundle by its name before its directory is there", () =>
		Effect.gen(function* () {
			const { "okf/index.md": _, ...seed } = project('name = "own"\nstyle = "house/gone"');
			const sandbox = yield* seeded(seed);
			const rule = yield* runOkfit(["style", "house/use", "--bundle", "own"], sandbox);
			assert.strictEqual(rule.exitCode, 0);
			assert.include(rule.stdout, "house/use  use\n");
			const checked = yield* runOkfit(["style", "--check", "--bundle", "own"], sandbox);
			assert.strictEqual(checked.exitCode, 1);
			assert.include(checked.stdout, 'the selected style "house/gone" cannot be used');
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("reads the bundle named, or the own one, of several, and says when there is no own one", () =>
		Effect.gen(function* () {
			const set = (own: string) => ({
				"okfit.toml": `${own}[bundles.notes]\npath = "notes"\n\n[bundles.api]\npath = "api"\n`,
				"notes/index.md": "# Notes\n",
				"notes/okfit.toml": '[bundle]\nstyle = "plain"\n',
				"api/index.md": "# Api\n",
				"okf/index.md": "# Own\n",
			});
			const owned = yield* seeded(set('[bundle]\npath = "okf"\n\n'));
			assert.isNull((yield* json(owned)).envelope.style);
			assert.strictEqual((yield* json(owned, "--bundle", "notes")).envelope.style?.name, "okfit/plain");
			assert.strictEqual((yield* runOkfit(["style", "--bundle", "gone"], owned)).exitCode, 64);
			const ownless = yield* runOkfit(["style"], yield* seeded(set("")));
			assert.strictEqual(ownless.exitCode, 0);
			assert.include(ownless.stderr, "this project has no bundle of its own; name one with --bundle: notes, api");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
