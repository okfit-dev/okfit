import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { runContextSet } from "../../src/config/contextBundles.js";
import { bundleRows } from "../../src/render/bundleRows.js";
import { bundlesEnvelope } from "../../src/render/bundles.js";
import { report } from "../utils/checkoutReport.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";
import { own } from "../utils/setGraph.js";

const TREE = {
	"okf/index.md": "# Index\n",
	"one/okfit.toml": own(),
	"one/index.md": "# Index\n",
	"kb/aa/okfit.toml": own(),
	"kb/aa/index.md": "# Index\n",
	"kb/bb/okfit.toml": own(),
	"kb/bb/index.md": "# Index\n",
};
const KB = '[checkouts.kb]\nrepo = "o/kb"\npath = "kb"\nbundles = ["aa", "bb"]\n';
const config = (extra: string) => `[bundle]\npath = "okf"\nprofile = "none"\n${extra}`;

/** What the set of a project with these files says of its bundles' and checkouts' privacy. */
const privacy = (files: Readonly<Record<string, string>>) =>
	withDir("okfit-private-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...TREE, ...files });
			const set = yield* setAt(dir);
			return {
				bundles: Object.fromEntries(set.bundles.flatMap((b) => (b.private ? [[b.name, b.private.nameable]] : []))),
				checkouts: set.checkouts.flatMap((c) => (c.private === true ? [c.name] : [])),
			};
		}),
	);

describe("private = true on [bundles.<name>] and [checkouts.<name>]", () => {
	it.effect("marks nothing by default, and `private = false` marks nothing", () =>
		Effect.gen(function* () {
			const none = { bundles: {}, checkouts: [] };
			assert.deepStrictEqual(yield* privacy({ "okfit.toml": config(`[bundles.one]\npath = "one"\n${KB}`) }), none);
			const written = `[bundles.one]\npath = "one"\nprivate = false\n${KB}private = false\n`;
			assert.deepStrictEqual(yield* privacy({ "okfit.toml": config(written) }), none);
		}),
	);

	it.effect("a private checkout makes every bundle in it private, whoever declared the bundle", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* privacy({ "okfit.toml": config(`${KB}private = true\n`) }), {
				bundles: { aa: true, bb: true },
				checkouts: ["kb"],
			});
			// `aa` is declared directly and lies in the checkout, whose list leaves it out.
			const direct = `[bundles.aa]\npath = "kb/aa"\nprivate = false\n${KB.replace('"aa", ', "")}private = true\n`;
			assert.deepStrictEqual(yield* privacy({ "okfit.toml": config(direct) }), {
				bundles: { aa: true, bb: true },
				checkouts: ["kb"],
			});
			// The project's own bundle in a private checkout.
			const inside = `[bundle]\npath = "kb/aa"\nname = "aa"\nprofile = "none"\n${KB.replace('"aa", ', "")}private = true\n`;
			assert.deepStrictEqual((yield* privacy({ "okfit.toml": inside })).bundles, { aa: true, bb: true });
		}),
	);

	it.effect("an entry marks one bundle of a checkout, and only it", () =>
		Effect.gen(function* () {
			const files = { "okfit.toml": config(`[bundles.aa]\npath = "kb/aa"\nprivate = true\n${KB}`) };
			assert.deepStrictEqual(yield* privacy(files), { bundles: { aa: true }, checkouts: [] });
		}),
	);

	it.effect("the local file adds it and cannot withdraw it, nor can the bundle's or the checkout's own config", () =>
		Effect.gen(function* () {
			const open = config(`[bundles.one]\npath = "one"\n${KB}`);
			assert.deepStrictEqual(
				yield* privacy({
					"okfit.toml": open,
					"okfit.local.toml": "[bundles.one]\nprivate = true\n[checkouts.kb]\nprivate = true\n",
				}),
				{ bundles: { one: true, aa: true, bb: true }, checkouts: ["kb"] },
			);
			const closed = config(`[bundles.one]\npath = "one"\nprivate = true\n${KB}private = true\n`);
			assert.deepStrictEqual(
				yield* privacy({
					"okfit.toml": closed,
					"okfit.local.toml": "[bundles.one]\nprivate = false\n[checkouts.kb]\nprivate = false\n",
					"one/okfit.toml": `${own()}private = false\n[bundles.one]\npath = "."\nprivate = false\n`,
					"kb/okfit.toml": '[checkouts.kb]\nrepo = "o/kb"\npath = "."\nprivate = false\n',
				}),
				{ bundles: { one: true, aa: true, bb: true }, checkouts: ["kb"] },
			);
		}),
	);

	it.effect("a name only the local file writes, or a checkout only discovers, is not nameable", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(
				(yield* privacy({
					"okfit.toml": config(""),
					"okfit.local.toml": `[bundles.one]\npath = "one"\nprivate = true\n`,
				})).bundles,
				{ one: false },
			);
			assert.deepStrictEqual(
				(yield* privacy({
					"okfit.toml": config(`${KB.replace('bundles = ["aa", "bb"]\n', "")}private = true\n`),
					"kb/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
				})).bundles,
				{ aa: false, bb: false },
			);
		}),
	);

	it.effect("the rows and the context say it when it is so, and are unchanged when it is not", () =>
		withDir("okfit-private-", (dir) =>
			Effect.gen(function* () {
				const listed = (extra: string) =>
					Effect.gen(function* () {
						yield* writeTree(dir, { ...TREE, "okfit.toml": config(`${KB}${extra}`) });
						const set = yield* setAt(dir);
						return { rows: yield* bundleRows(set), context: yield* runContextSet({ set }) };
					}).pipe(Effect.provide(TestPlatform));
				const open = yield* listed("");
				assert.notInclude(JSON.stringify(open), "private");
				const closed = yield* listed("private = true\n");
				assert.deepStrictEqual(
					closed.rows.map((row) => row.private),
					[undefined, true, true],
				);
				assert.deepStrictEqual(
					[...closed.context.bundles, ...closed.context.checkouts].map((one) => [one.name, one.private]),
					[
						["okf", undefined],
						["aa", true],
						["bb", true],
						["kb", true],
					],
				);
			}),
		),
	);

	it("the bundles envelope says it of a checkout and of a bundle, and nothing when it is not so", () => {
		const envelope = (checkout: ReturnType<typeof report>) =>
			bundlesEnvelope({ okfitVersion: "0", command: "bundles", projectRoot: "/p", checkouts: [checkout] }).checkouts[0];
		const bundles = [{ name: "aa", state: "present" as const, private: true as const }];
		const closed = envelope(report({ private: true, bundles }));
		assert.strictEqual(closed?.private, true);
		assert.deepStrictEqual(closed?.bundles, bundles);
		assert.notInclude(JSON.stringify(envelope(report({ bundles: [{ name: "aa", state: "present" }] }))), "private");
	});
});
