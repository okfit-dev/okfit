import { assert, describe, it } from "@effect/vitest";
import type { BundleRun, JsonBundle } from "@okfit/engine";
import { Console, Effect, Option } from "effect";
import { reportSecrets } from "../../src/internal/secrets.js";
import { entryOf } from "../utils/entry.js";

type Secrets = JsonBundle["secrets"] | "not-run";

const CHECKED = { checked: true, reason: null, config_path: null };
const MISSING = { checked: false, reason: "no build", config_path: null };
const REFUSED = { checked: false, reason: "its config was rejected", config_path: "aa/betterleaks.toml" };

/** What `reportSecrets` prints and answers for a run whose bundles `a`, `b`, … came to `secrets`. */
const said = (secrets: ReadonlyArray<Secrets>, required = false, code: 0 | 1 | 2 = 0) =>
	Effect.gen(function* () {
		const lines: Array<string> = [];
		const name = (at: number) => String.fromCharCode(97 + at);
		const answer = yield* reportSecrets({
			// Only whether a run has a result is read of it.
			runs: secrets.map((one, at) => ({
				entry: entryOf("/p", "read", { name: name(at) }),
				result: one === "not-run" ? Option.none() : Option.some({} as Option.Option.Value<BundleRun["result"]>),
			})),
			bundles: secrets.map(
				(one, at): JsonBundle => ({
					name: name(at),
					path: name(at),
					access: "read",
					state: one === "not-run" ? "not-mounted" : "present",
					declared_in: "project",
					concepts: 0,
					okf_version: null,
					profile: null,
					...(one === "not-run" || one === undefined ? {} : { secrets: one }),
				}),
			),
			required,
			code,
		}).pipe(Effect.provideService(Console.Console, { ...console, error: (line: string) => void lines.push(line) }));
		return { lines, code: answer };
	});

describe("reportSecrets", () => {
	it.effect("says nothing when every bundle was checked", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* said([CHECKED, CHECKED], true), { lines: [], code: 0 });
		}),
	);

	it.effect("says one line for a reason every bundle shares, and names the bundles when it does not hold for all", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual((yield* said([MISSING, MISSING, "not-run"])).lines, ["secrets: not checked (no build)"]);
			assert.deepStrictEqual((yield* said([CHECKED, REFUSED, MISSING])).lines, [
				"secrets: not checked in b (its config was rejected: aa/betterleaks.toml)",
				"secrets: not checked in c (no build)",
			]);
		}),
	);

	it.effect("changes the exit code only when a check is required, and never lowers it", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* said([MISSING])).code, 0);
			assert.strictEqual((yield* said([MISSING], true)).code, 1);
			assert.strictEqual((yield* said([MISSING], true, 2)).code, 2);
			assert.deepStrictEqual(yield* said(["not-run"]), { lines: [], code: 0 });
			assert.deepStrictEqual(yield* said([CHECKED, "not-run"], true), {
				lines: ["secrets: not checked in b (the bundle is not mounted)"],
				code: 1,
			});
		}),
	);

	it.effect("a check that is off is said only when one is required", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* said([undefined]), { lines: [], code: 0 });
			assert.deepStrictEqual(yield* said([undefined], true), {
				lines: ["secrets: not checked (secret-detected is off)"],
				code: 1,
			});
		}),
	);
});
