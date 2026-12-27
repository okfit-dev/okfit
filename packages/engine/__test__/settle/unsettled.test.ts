import { rmSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { REASONS } from "../../src/settle/outcome.js";
import { unsettledOf } from "../../src/settle/unsettled.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { recordedFileSystem } from "../utils/references.js";
import { gitAnswering, setAt, writeTree } from "../utils/set.js";
import {
	COMMIT,
	KB,
	PROJECT,
	PROJECT_FILES,
	UNFINISHED,
	recordEntry,
	recordText,
	shown,
	writeKbRecord,
} from "../utils/unsettled.js";

// `gitAnswering` dies on every git question but the remote: a test that passes over it proves no git was asked.
const platform = Layer.merge(TestPlatform, gitAnswering(undefined));

const unsettledAt = (dir: string) =>
	Effect.gen(function* () {
		return yield* unsettledOf(yield* setAt(dir));
	}).pipe(Effect.provide(platform));

/** The findings of the project whose checkout's record holds `text`, over `files`. */
const findingsFor = (text: string | undefined, files: Readonly<Record<string, string>> = {}) =>
	withDir("okfit-unsettled-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...PROJECT_FILES, ...files });
			if (text !== undefined) yield* writeKbRecord(dir, text);
			return (yield* unsettledAt(dir)).findings;
		}),
	);

const marked = (reason: string | null, over: Readonly<Record<string, unknown>> = {}) =>
	recordEntry({ state: "needs-resolution", reason, ...over });

const MOVE = "an earlier update's checkout move for fix-a in kb (#7) is unfinished; run okfit bundles settle kb";

describe("unsettledOf", () => {
	it.effect("says nothing for no record, an empty one and a pull request that is only open", () =>
		Effect.gen(function* () {
			for (const text of [undefined, recordText([]), recordText([recordEntry()])]) {
				assert.deepStrictEqual(yield* findingsFor(text), [], text);
			}
		}),
	);

	it.effect("reports an unfinished move once, at the checkout's table, with the command that finishes it", () =>
		Effect.gen(function* () {
			const findings = yield* findingsFor(UNFINISHED);
			assert.deepStrictEqual(shown(findings), [["okfit.toml", "warning", MOVE]]);
			assert.strictEqual(findings[0]?.code, "checkout-unsettled");
			const range = findings[0]?.range;
			const text = PROJECT_FILES["okfit.toml"] ?? "";
			assert.strictEqual(text.slice(range?.offset, (range?.offset ?? 0) + (range?.length ?? 0)), "checkouts.kb");
			assert.deepStrictEqual([range?.line, range?.character], [4, 1]);
		}),
	);

	it.effect("names at most three topics of one unfinished move, and counts the rest", () =>
		Effect.gen(function* () {
			const topics = ["fix-a", "fix-b", "fix-c", "fix-d"];
			const text = recordText(
				topics.map((topic, index) => recordEntry({ topic, branch: `okf/${topic}`, pr: 7 + index, localCommit: "" })),
				{ retired: topics.map((topic) => ({ topic, commit: COMMIT })) },
			);
			assert.deepStrictEqual(shown(yield* findingsFor(text)), [
				[
					"okfit.toml",
					"warning",
					"an earlier update's checkout move for fix-a (#7), fix-b (#8), fix-c (#9) and 1 more in kb is unfinished; run okfit bundles settle kb",
				],
			]);
		}),
	);

	it.effect("reports edits a stopped move set aside, which name no entry", () =>
		Effect.gen(function* () {
			const text = recordText([recordEntry()], { carried: { commit: COMMIT, switched: true } });
			assert.deepStrictEqual(shown(yield* findingsFor(text)), [
				["okfit.toml", "warning", "an earlier checkout move in kb is unfinished; run okfit bundles settle kb"],
			]);
		}),
	);

	it.effect("reports only the unfinished move of a checkout that also has a pull request to resolve", () =>
		Effect.gen(function* () {
			const text = recordText(
				[recordEntry({ localCommit: "" }), marked(REASONS.conflict, { topic: "fix-b", branch: "okf/fix-b", pr: 8 })],
				{ retired: [{ topic: "fix-a", commit: COMMIT }] },
			);
			assert.deepStrictEqual(shown(yield* findingsFor(text)), [["okfit.toml", "warning", MOVE]]);
		}),
	);

	it.effect("reports each pull request that needs a person, with the command its reason asks for", () =>
		Effect.gen(function* () {
			const text = recordText([
				recordEntry({ topic: "open-one", branch: "okf/open-one", pr: 1 }),
				marked(REASONS.conflict),
				marked(REASONS.foreign, { topic: "fix-b", branch: "okf/fix-b", pr: 8 }),
				marked("a reason this okfit does not know", { topic: "fix-c", branch: "okf/fix-c", pr: null }),
			]);
			assert.deepStrictEqual(
				(yield* findingsFor(text)).map((finding) => finding.message),
				[
					'the pull request for fix-a in kb (#7) needs your resolution; resolve it, then run okfit bundles submit kb --topic fix-a --title "<text>"',
					"the pull request for fix-b in kb (#8) needs your resolution; a submit cannot fix it; run okfit bundles settle kb to see why, or dropping it is the user's call: okfit bundles settle kb --drop fix-b",
					"the pull request for fix-c in kb needs your resolution; run okfit bundles settle kb",
				],
			);
		}),
	);

	it.effect("gives no drop command when two entries would need one: settle prints them in order", () =>
		Effect.gen(function* () {
			const text = recordText([
				marked(REASONS.foreign),
				marked(REASONS.repairCap, { topic: "fix-b", branch: "okf/fix-b", pr: 8 }),
			]);
			assert.deepStrictEqual(
				(yield* findingsFor(text)).map((finding) => finding.message),
				[
					"the pull request for fix-a in kb (#7) needs your resolution; run okfit bundles settle kb",
					"the pull request for fix-b in kb (#8) needs your resolution; run okfit bundles settle kb",
				],
			);
		}),
	);

	it.effect("shows none of a hostile record's text: such an entry is named by its position", () =>
		Effect.gen(function* () {
			const esc = String.fromCharCode(27);
			const hostile = { topic: `fix${esc}[31m\nFORGED`, branch: `x${esc}[2J`, pr: -4 };
			const resolve = yield* findingsFor(recordText([marked(`${REASONS.conflict}\nFORGED`, hostile)]));
			assert.deepStrictEqual(shown(resolve), [
				[
					"okfit.toml",
					"warning",
					"the pull request for entry 1 in kb needs your resolution; run okfit bundles settle kb",
				],
			]);
			const drop = yield* findingsFor(recordText([marked(REASONS.conflict, hostile)]));
			assert.include(drop[0]?.message ?? "", "okfit bundles settle kb --drop '#1'");
			const move = yield* findingsFor(
				recordText([recordEntry({ ...hostile, localCommit: "" })], {
					retired: [{ topic: hostile.topic, commit: COMMIT }],
				}),
			);
			assert.deepStrictEqual(
				move.map((finding) => finding.message),
				["an earlier update's checkout move for entry 1 in kb is unfinished; run okfit bundles settle kb"],
			);
		}),
	);

	it.effect("says so when the record cannot be read, without the cause", () =>
		Effect.gen(function* () {
			for (const text of ["not json FORGED", '{"version":9,"entries":[]}', '{"version":2,"entries":[{"topic":3}]}']) {
				assert.deepStrictEqual(shown(yield* findingsFor(text)), [
					[
						"okfit.toml",
						"warning",
						"okfit cannot read what is in flight in kb, so work may be left there; run okfit bundles settle kb to see why",
					],
				]);
			}
		}),
	);

	it.effect("reads the record of a checkout whose .git is a file, and reports one that points nowhere", () =>
		Effect.gen(function* () {
			for (const [pointer, expected] of [
				["gitdir: ../store/kb\n", MOVE],
				["nonsense\n", "okfit cannot read what is in flight in kb"],
			] as const) {
				const messages = yield* withDir("okfit-unsettled-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, { ...PROJECT_FILES, "store/kb/okfit-submit.json": UNFINISHED });
						rmSync(join(dir, "kb/.git"), { recursive: true });
						yield* writeTree(dir, { "kb/.git": pointer });
						return (yield* unsettledAt(dir)).findings.map((finding) => finding.message);
					}),
				);
				assert.lengthOf(messages, 1);
				assert.include(messages[0], expected);
			}
		}),
	);

	it.effect("finds the table however the file writes it, and takes the file's start when it has none", () =>
		Effect.gen(function* () {
			const inline = '{ repo = "o/kb", kind = "clone", path = "kb", access = "read-write" }';
			for (const [config, at] of [
				[`${PROJECT}\n[checkouts]\nkb = ${inline}\n`, "kb"],
				[`checkouts.kb = ${inline}\n${PROJECT}`, "checkouts.kb"],
				[
					`${PROJECT}\r\n  [ "checkouts" . 'kb' ] # mine\r\n${KB.split("\n").slice(1).join("\r\n")}`,
					"\"checkouts\" . 'kb'",
				],
				[`${PROJECT}\ncheckouts = { kb = ${inline} }\n`.replace(PROJECT, ""), undefined],
			] as const) {
				const [finding] = yield* findingsFor(UNFINISHED, { "okfit.toml": config });
				assert.strictEqual(finding?.message, MOVE, config);
				const { range } = finding;
				const marks = range === undefined ? undefined : config.slice(range.offset, range.offset + range.length);
				assert.strictEqual(marks, at, config);
			}
		}),
	);

	it.effect("sits on the local config file for a checkout only that file declares", () =>
		Effect.gen(function* () {
			const files = { "okfit.toml": PROJECT, "okfit.local.toml": KB };
			const [finding] = yield* findingsFor(UNFINISHED, files);
			assert.deepStrictEqual([finding?.file, finding?.range?.line], ["okfit.local.toml", 0]);
			// A checkout both files name is the project's.
			const [both] = yield* findingsFor(UNFINISHED, {
				"okfit.local.toml": '[checkouts.kb]\npurpose = "mine"\n',
			});
			assert.strictEqual(both?.file, "okfit.toml");
		}),
	);

	it.effect("takes its severity from the project's lint table", () =>
		Effect.gen(function* () {
			for (const [level, expected] of [
				["error", ["error"]],
				["info", ["info"]],
				["off", []],
			] as const) {
				const config = `${PROJECT_FILES["okfit.toml"]}\n[lint]\ncheckout_unsettled = "${level}"\n`;
				const findings = yield* findingsFor(UNFINISHED, { "okfit.toml": config });
				assert.deepStrictEqual(
					findings.map((finding) => finding.severity),
					[...expected],
				);
			}
		}),
	);

	it.effect("reads nothing for a project with no checkout okfit submits from, or with the lint off", () =>
		Effect.gen(function* () {
			for (const [config, reads] of [
				[PROJECT_FILES["okfit.toml"] ?? "", true],
				[PROJECT, false],
				[`${PROJECT}\n${KB.replace("read-write", "read")}`, false],
				[`${PROJECT}\n${KB.replace('"clone"', '"path"')}`, false],
				[`${PROJECT}\n${KB}\n[lint]\ncheckout_unsettled = "off"\n`, false],
			] as const) {
				yield* withDir("okfit-unsettled-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, { ...PROJECT_FILES, "okfit.toml": config });
						yield* writeKbRecord(dir, UNFINISHED);
						const calls: Array<string> = [];
						const set = yield* setAt(dir);
						const { findings, records } = yield* unsettledOf(set).pipe(
							Effect.provide(Layer.provideMerge(recordedFileSystem(calls), platform)),
						);
						assert.strictEqual(calls.length > 0, reads, `${config}\n${calls.join("\n")}`);
						assert.strictEqual(findings.length > 0, reads);
						assert.deepStrictEqual(records, reads ? [join(dir, "kb/.git/okfit-submit.json")] : []);
					}),
				);
			}
		}),
	);
});
