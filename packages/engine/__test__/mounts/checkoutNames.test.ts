// Checkout names come from config and the command line and are looked up by key. `constructor` and `prototype` are the
// names the name pattern admits that every plain object already answers to; the kit's config merge keeps them as own
// keys, so they behave like any other name (`config/prototypeKeys.test.ts` and `mounts/prototypeKeys.int.test.ts` pin
// the config and git halves). `hasOwnProperty`, `toString`, `valueOf` and `__proto__` cannot occur: names are
// lower-case letters, digits and hyphens, so a camelCase member name never matches the pattern and `__proto__`
// (underscores) is refused by it.

import { assert, describe, it } from "@effect/vitest";
import {
	DeclareCheckoutError,
	inspectCheckouts,
	mountCheckouts,
	updateCheckouts,
	validateDeclaration,
} from "@okfit/engine";
import { Effect, Layer, Option } from "effect";
import { withDir } from "../utils/git.js";
import { GitAndPlatform, recordingMounts } from "../utils/mountRun.js";
import { resolvedAt, setAt, writeTree } from "../utils/set.js";

const NAMES = ["tostring", "valueof", "hasownproperty", "proto", "constructor", "prototype"] as const;

const table = (name: string, extra = "") =>
	`[checkouts.${name}]\nrepo = "o/${name}"\npath = "c-${name}"\nkind = "clone"\n${extra}\n`;

const PROJECT = '[bundle]\npath = "okf"\nprofile = "none"\n\n';

describe("checkout names that plain objects already answer to", () => {
	for (const name of NAMES) {
		it.effect(
			`${name}: declared in the local file beside a project checkouts table, it lists, filters, mounts and updates`,
			() =>
				withDir("okfit-names-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, {
							"okfit.toml": `${PROJECT}${table("other")}`,
							"okfit.local.toml": table(name),
						});
						const set = yield* setAt(dir);
						const entry = set.checkouts.find((checkout) => checkout.name === name);
						assert.isDefined(entry, `${name} is in the set`);
						assert.strictEqual(entry?.declaredIn, "local");
						const rec = recordingMounts();
						const over = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
							effect.pipe(Effect.provide(Layer.mergeAll(rec.layer, GitAndPlatform)));
						const listed = yield* over(inspectCheckouts(set, { fetch: false, names: [name] }));
						assert.deepStrictEqual(
							listed.map((row) => row.name),
							[name],
						);
						assert.deepStrictEqual(
							(yield* over(mountCheckouts(set, { names: [name] }))).map((row) => row.name),
							[name],
						);
						assert.deepStrictEqual(
							(yield* over(updateCheckouts(set, { names: [name] }))).map((row) => row.name),
							[name],
						);
					}),
				),
		);

		it.effect(
			`${name}: declared in the project file with the local file holding other checkouts keeps its project origin`,
			() =>
				withDir("okfit-names-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, {
							"okfit.toml": `${PROJECT}${table(name)}`,
							"okfit.local.toml": table("mine"),
						});
						const set = yield* setAt(dir);
						assert.deepStrictEqual(
							set.checkouts.map((checkout) => [checkout.name, checkout.declaredIn]).sort(),
							[
								[name, "project"],
								["mine", "local"],
							].sort(),
						);
					}),
				),
		);

		it.effect(`${name}: a declaration of the same name is refused as already declared, in either file`, () =>
			withDir("okfit-names-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "okfit.toml": `${PROJECT}${table("other")}`, "okfit.local.toml": table(name) });
					const resolved = yield* resolvedAt(dir);
					const error = yield* validateDeclaration({
						resolved,
						declaration: {
							name,
							repo: "acme/x",
							url: Option.none(),
							path: "z",
							kind: "clone",
							branch: Option.none(),
							bundles: Option.none(),
							sparse: Option.none(),
							access: Option.none(),
							purpose: Option.none(),
						},
						local: false,
					}).pipe(Effect.provide(Layer.mergeAll(recordingMounts().layer, GitAndPlatform)), Effect.flip);
					assert.instanceOf(error, DeclareCheckoutError);
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "name-exists");
				}),
			),
		);
	}

	it.effect(
		"an unlisted name is still unknown, `constructor` included (an own-key lookup, never the Object member)",
		() =>
			withDir("okfit-names-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "okfit.toml": `${PROJECT}${table("other")}` });
					const set = yield* setAt(dir);
					const error = yield* inspectCheckouts(set, { fetch: false, names: ["constructor"] }).pipe(
						Effect.provide(Layer.mergeAll(recordingMounts().layer, GitAndPlatform)),
						Effect.flip,
					);
					assert.strictEqual((error as { _tag: string })._tag, "UnknownCheckoutError");
				}),
			),
	);
});
