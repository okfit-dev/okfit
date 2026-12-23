/**
 * @module-tag e2e
 */

// A checkout is another repository's content (final review C1): a bundle directory in it that is a link out of the
// checkout must not be read, listed, queried, validated, graphed, summarised or written by any command. The built bin
// runs the reviewer's reproduction and the outside directory is compared byte for byte before and after.

import { chmod, mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { LEAK, battery, escapeScenario, snapshot } from "./utils/escape.js";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo } from "./utils/repo.js";
import { OWN_CONFIG, note } from "./utils/set.js";

/**
 * The reviewer's reproduction: the checkout's `kit` is a link to a directory beside the project, read-write. With
 * `own: false` the project has no `[bundle]` of its own, so the escaping bundle is the only one it declares.
 */
const scenario = (options?: { readonly own?: boolean; readonly narrowing?: boolean }) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		const outside = join(dirname(sandbox.cwd), "secret");
		yield* Effect.promise(async () => {
			await writeSeedInto(sandbox.cwd, {
				"okfit.toml": [
					'repo = "acme/app"',
					...(options?.own === false ? ['profile = "none"'] : ["", "[bundle]", 'path = "okf"', 'profile = "none"']),
					"",
					"[checkouts.shared]",
					'repo = "acme/shared"',
					'path = "bundles/shared"',
					'access = "read-write"',
					...(options?.narrowing === true
						? ["", "[bundles.kit]", 'path = "bundles/shared/kit"']
						: ['bundles = ["kit"]']),
					"",
				].join("\n"),
				...(options?.own === false ? {} : { "okf/index.md": "# Index\n", "okf/idea.md": note() }),
				"bundles/shared/README.md": "# A checkout\n",
				// the narrowing entry's checkout has a root config that does not parse, so nothing consumes the entry
				...(options?.narrowing === true ? { "bundles/shared/okfit.toml": "[bundle_set\n" } : {}),
			});
			await writeSeedInto(outside, {
				"okfit.toml": OWN_CONFIG,
				"index.md": "# Index\n",
				"leak.md": note(`description: ${LEAK}\n`),
			});
			await symlink("../../../secret", join(sandbox.cwd, "bundles", "shared", "kit"));
			await initRepo(sandbox.cwd, sandbox.env);
			await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
		});
		return {
			sandbox,
			outside,
			run: (args: ReadonlyArray<string>) => runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform)),
		};
	}).pipe(Effect.provide(TestPlatform));

describe("a checkout's bundle directory that links out of the checkout", () => {
	it.effect("is never read, listed, queried, validated, graphed or written, and shows as invalid", () =>
		Effect.gen(function* () {
			const { outside, run } = yield* scenario();
			const before = yield* Effect.promise(() => snapshot(outside));

			const runs = {
				list: yield* run(["query", "list", "--format", "json"]),
				listKit: yield* run(["query", "list", "--bundle", "kit", "--format", "json"]),
				validate: yield* run(["validate"]),
				validateJson: yield* run(["validate", "--format", "json"]),
				graph: yield* run(["graph", "--format", "json"]),
				context: yield* run(["context", "--format", "json"]),
				sync: yield* run(["sync"]),
				syncKit: yield* run(["sync", "--bundle", "kit"]),
				syncJson: yield* run(["sync", "--format", "json"]),
			};

			for (const [name, result] of Object.entries(runs)) {
				assert.notInclude(result.stdout, LEAK, `${name} stdout`);
				assert.notInclude(result.stderr, LEAK, `${name} stderr`);
				assert.notInclude(result.stdout, "leak.md", `${name} stdout names the outside file`);
			}
			// not one byte under the outside directory changed, and nothing was added to it
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);

			// the bundle is invalid and carries exactly one finding, whose severity (error) gives validate's exit code
			const validate = JSON.parse(runs.validateJson.stdout) as {
				readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
				readonly diagnostics: ReadonlyArray<{
					readonly code: string;
					readonly severity: string;
					readonly message: string;
				}>;
			};
			assert.deepStrictEqual(
				validate.bundles.map((b) => [b.name, b.state]),
				[
					["okf", "present"],
					["kit", "invalid"],
				],
			);
			const escapes = validate.diagnostics.filter((d) => d.code === "bundle-config-invalid");
			assert.strictEqual(escapes.length, 1);
			assert.strictEqual(escapes[0]?.severity, "error");
			assert.include(escapes[0]?.message, 'bundle "kit" of checkout "shared"');
			assert.include(escapes[0]?.message, "leaves the checkout");
			assert.strictEqual(runs.validateJson.exitCode, 1, runs.validateJson.stderr);
			assert.strictEqual(runs.validate.exitCode, 1, runs.validate.stderr);
			assert.include(runs.validate.stdout, "leaves the checkout");

			// sync says why it skipped the invalid bundle, on stderr, and exits with the finding's code (error: 1)
			for (const name of ["syncKit", "sync", "syncJson"] as const) {
				assert.strictEqual(runs[name].exitCode, 1, `${name}: ${runs[name].stderr}`);
				assert.include(runs[name].stderr, "bundle-config-invalid", name);
				assert.include(runs[name].stderr, 'bundle "kit" of checkout "shared"', name);
			}
			assert.doesNotThrow(() => JSON.parse(runs.syncJson.stdout));

			// the own bundle still answers, and the invalid one lists no concepts
			const list = JSON.parse(runs.list.stdout) as { readonly items: ReadonlyArray<{ readonly id: string }> };
			assert.deepStrictEqual(
				list.items.map((c) => c.id),
				["idea"],
			);
			// naming the invalid bundle lists nothing from it
			const kitList = JSON.parse(runs.listKit.stdout) as { readonly items?: ReadonlyArray<unknown> };
			assert.deepStrictEqual(kitList.items ?? [], []);
			const context = JSON.parse(runs.context.stdout) as {
				readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
			};
			assert.strictEqual(context.bundles.find((b) => b.name === "kit")?.state, "invalid");
		}),
	);

	it.effect("context never stats or loads it: no index, no trust, nothing from the outside, named or not", () =>
		Effect.gen(function* () {
			const { outside, run } = yield* scenario();
			const before = yield* Effect.promise(() => snapshot(outside));
			for (const args of [
				["context", "--bundle", "kit"],
				["context", "--bundle", "kit", "--trust"],
			]) {
				const json = yield* run([...args, "--format", "json"]);
				// named, the invalid bundle exits with its finding's code (error: 1), and says why on stderr
				assert.strictEqual(json.exitCode, 1, `${args.join(" ")}: ${json.stderr}`);
				assert.include(json.stderr, "leaves the checkout");
				const envelope = JSON.parse(json.stdout) as {
					readonly index_exists: boolean;
					readonly trust?: unknown;
					readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
					readonly types: ReadonlyArray<unknown>;
				};
				assert.isFalse(envelope.index_exists, args.join(" "));
				assert.isTrue(envelope.trust === undefined || envelope.trust === null, args.join(" "));
				assert.deepStrictEqual(envelope.types, []);
				assert.strictEqual(envelope.bundles.find((b) => b.name === "kit")?.state, "invalid");
				const text = yield* run(args);
				assert.strictEqual(text.exitCode, 1, `${args.join(" ")}: ${text.stderr}`);
				assert.include(text.stdout, "invalid");
				for (const out of [json, text]) {
					assert.notInclude(out.stdout, LEAK);
					assert.notMatch(out.stdout, /(?<!better)leak/i);
					assert.notInclude(out.stderr, LEAK);
				}
			}
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
		}),
	);

	it.effect("context in a project whose only bundle is the escaping one reports no bundle and reads nothing", () =>
		Effect.gen(function* () {
			const { outside, run } = yield* scenario({ own: false });
			const before = yield* Effect.promise(() => snapshot(outside));
			for (const args of [
				["context"],
				["context", "--trust"],
				["context", "--format", "json"],
				["context", "--trust", "--format", "json"],
			]) {
				const result = yield* run(args);
				assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
				assert.notInclude(result.stdout, LEAK);
				assert.notMatch(result.stdout, /(?<!better)leak/i);
				if (args.includes("json")) {
					const envelope = JSON.parse(result.stdout) as {
						readonly index_exists: boolean;
						readonly bundle_root: unknown;
						readonly trust?: unknown;
					};
					assert.isFalse(envelope.index_exists);
					assert.isNull(envelope.bundle_root);
					assert.isTrue(envelope.trust === undefined || envelope.trust === null);
				}
			}
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
		}),
	);

	it.effect("stale, graph, query get, verify and mv on it are a not-loaded report or a refusal, never a read", () =>
		Effect.gen(function* () {
			const { outside, run } = yield* scenario();
			const before = yield* Effect.promise(() => snapshot(outside));
			const reports = {
				stale: yield* run(["stale", "--bundle", "kit"]),
				graph: yield* run(["graph", "--bundle", "kit"]),
				listText: yield* run(["query", "list"]),
			};
			for (const name of ["stale", "graph", "listText"] as const) {
				// named, the invalid bundle exits with its finding's code (error: 1); over every bundle the report exits 0
				assert.strictEqual(reports[name].exitCode, name === "listText" ? 0 : 1, `${name}: ${reports[name].stderr}`);
				assert.include(reports[name].stdout, "invalid", name);
				assert.include(reports[name].stdout, "leaves the checkout", name);
			}
			const refusals = {
				get: yield* run(["query", "get", "leak", "--bundle", "kit"]),
				verify: yield* run(["verify", "--bundle", "kit", "leak"]),
				mv: yield* run(["mv", "--bundle", "kit", "leak", "moved"]),
			};
			for (const [name, result] of Object.entries(refusals)) {
				assert.strictEqual(result.exitCode, 64, `${name}: ${result.stderr}`);
				assert.include(result.stderr, 'bundle "kit" is not mounted here (invalid)', name);
			}
			for (const result of [...Object.values(reports), ...Object.values(refusals)]) {
				assert.notInclude(result.stdout, LEAK);
				assert.notInclude(result.stderr, LEAK);
			}
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
		}),
	);

	it.effect(
		"a [bundles.<n>] naming it inside a read-write checkout, with no access, is not loaded or written either",
		() =>
			Effect.gen(function* () {
				const { outside, run } = yield* scenario({ narrowing: true });
				const before = yield* Effect.promise(() => snapshot(outside));
				const runs = [
					yield* run(["sync"]),
					yield* run(["sync", "--bundle", "kit"]),
					yield* run(["validate"]),
					yield* run(["query", "list", "--format", "json"]),
				];
				for (const result of runs) {
					assert.notInclude(result.stdout, LEAK);
					assert.notInclude(result.stdout, "leak.md");
					assert.notInclude(result.stderr, LEAK);
				}
				assert.include(runs[1]?.stderr ?? "", 'bundle "kit" of checkout "shared"');
				assert.strictEqual(runs[1]?.exitCode, 1);
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
			}),
	);
});

// The one rule (boundary-rule.md): a link stored inside a declared checkout may not lead out of it, whoever names the
// path and however it is spelled. Each shape below reaches a git repository beside the project through such a link;
// every command, in text and JSON, prints nothing from it, runs no git there and leaves it byte-identical.
describe("the checkout boundary over every path shape", () => {
	const OWN = ["[bundle]", 'path = "okf"', 'profile = "none"', ""];
	const OWN_FILES = {
		"okf/index.md": "# Index\n",
		"okf/idea.md": note(),
		"bundles/shared/README.md": "# A checkout\n",
	};
	const checkout = (name: string, path: string, access: "read" | "read-write", extra: ReadonlyArray<string> = []) => [
		`[checkouts.${name}]`,
		`repo = "acme/${name}"`,
		`path = "${path}"`,
		`access = "${access}"`,
		...extra,
		"",
	];
	const shapes = {
		// 1: a consumer link to the checkout, then the checkout's own link out
		alias: {
			name: "kit",
			config: [...OWN, ...checkout("shared", "bundles/shared", "read"), "[bundles.kit]", 'path = "alias/kit"', ""],
			links: [
				["alias", "bundles/shared"],
				["bundles/shared/kit", "../../../outside"],
			],
		},
		// 3: an inner checkout whose path is a link stored in the outer checkout
		nested: {
			name: "team",
			config: [
				...OWN,
				...checkout("shared", "bundles/shared", "read"),
				...checkout("inner", "bundles/shared/inner", "read-write", ['bundles = ["team"]']),
			],
			links: [["bundles/shared/inner", "../../../outside"]],
			bundleAt: "team",
		},
		// 5: the consumer's own [bundle] at a checkout's link out
		own: {
			name: "kit",
			config: [
				"[bundle]",
				'path = "bundles/shared/kit"',
				'profile = "none"',
				"",
				...checkout("shared", "bundles/shared", "read-write"),
			],
			links: [["bundles/shared/kit", "../../../outside"]],
		},
		// 9: the consumer's own discovery walk across a checkout's link out
		discover: {
			name: "kit",
			config: [
				...OWN,
				"[bundle_set]",
				'discover = ["bundles/shared/*/okfit.toml"]',
				"",
				...checkout("shared", "bundles/shared", "read-write"),
			],
			links: [["bundles/shared/kit", "../../../outside"]],
		},
	} as const;

	for (const [label, shape] of Object.entries(shapes)) {
		it.effect(
			`${label}: no command reads, prints, runs git in or writes the outside repository`,
			() =>
				Effect.gen(function* () {
					const { outside, run } = yield* escapeScenario({
						config: shape.config.join("\n"),
						files: label === "own" ? { "bundles/shared/README.md": "# A checkout\n" } : OWN_FILES,
						links: shape.links,
						...("bundleAt" in shape ? { bundleAt: shape.bundleAt } : {}),
					});
					const before = yield* Effect.promise(() => snapshot(outside));
					for (const args of battery(shape.name)) {
						const result = yield* run(args);
						const what = `${label}: okfit ${args.join(" ")}`;
						assert.notInclude(result.stdout, LEAK, what);
						assert.notInclude(result.stderr, LEAK, what);
						assert.notInclude(result.stdout, "leak.md", what);
						assert.notInclude(result.stdout, outside, what);
						assert.notStrictEqual(result.exitCode, 3, `${what}: ${result.stderr}`);
					}
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
				}),
			120_000,
		);
	}

	it.effect(
		"alias and own: the bundle shows invalid with the one finding, and naming it exits with that finding's code",
		() =>
			Effect.gen(function* () {
				for (const label of ["alias", "own"] as const) {
					const shape = shapes[label];
					const { run } = yield* escapeScenario({
						config: shape.config.join("\n"),
						files: label === "own" ? { "bundles/shared/README.md": "# A checkout\n" } : OWN_FILES,
						links: shape.links,
					});
					const validate = yield* run(["validate", "--format", "json"]);
					const envelope = JSON.parse(validate.stdout) as {
						readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
						readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
					};
					assert.strictEqual(envelope.bundles.find((b) => b.name === "kit")?.state, "invalid", label);
					const findings = envelope.diagnostics.filter((d) => d.code === "bundle-config-invalid");
					assert.strictEqual(findings.length, 1, label);
					assert.include(findings[0]?.message ?? "", 'checkout "shared"', label);
					assert.include(findings[0]?.message ?? "", "leaves the checkout", label);
					assert.strictEqual(validate.exitCode, 1, label);
					for (const args of [
						["stale", "--bundle", "kit"],
						["graph", "--bundle", "kit"],
						["query", "list", "--bundle", "kit"],
						["context", "--bundle", "kit"],
						["sync", "--bundle", "kit"],
					]) {
						const result = yield* run(args);
						assert.strictEqual(result.exitCode, 1, `${label}: okfit ${args.join(" ")}: ${result.stderr}`);
						assert.include(`${result.stdout}${result.stderr}`, "leaves the checkout", `${label}: ${args.join(" ")}`);
					}
					const syncJson = yield* run(["sync", "--bundle", "kit", "--format", "json"]);
					assert.strictEqual(syncJson.exitCode, 1);
					assert.strictEqual((JSON.parse(syncJson.stdout) as { readonly exit_code: number }).exit_code, 1, label);
				}
			}),
		120_000,
	);

	it.effect(
		"nested: the inner checkout contributes no bundle and the set carries one finding naming both checkouts",
		() =>
			Effect.gen(function* () {
				const shape = shapes.nested;
				const { run } = yield* escapeScenario({
					config: shape.config.join("\n"),
					files: OWN_FILES,
					links: shape.links,
					bundleAt: shape.bundleAt,
				});
				const validate = yield* run(["validate", "--format", "json"]);
				const envelope = JSON.parse(validate.stdout) as {
					readonly bundles: ReadonlyArray<{ readonly name: string }>;
					readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
				};
				assert.deepStrictEqual(
					envelope.bundles.map((b) => b.name),
					["okf"],
				);
				const findings = envelope.diagnostics.filter((d) => d.code === "bundle-config-invalid");
				assert.strictEqual(findings.length, 1);
				assert.include(findings[0]?.message ?? "", 'checkout "inner"');
				assert.include(findings[0]?.message ?? "", 'checkout "shared"');
				assert.strictEqual(validate.exitCode, 1);
			}),
		120_000,
	);

	it.effect(
		"a real bundle reached through the alias, or as the own [bundle], in a read checkout is present and never written",
		() =>
			Effect.gen(function* () {
				for (const config of [
					[...OWN, ...checkout("shared", "bundles/shared", "read"), "[bundles.kit]", 'path = "alias/kit"', ""],
					[
						"[bundle]",
						'path = "bundles/shared/kit"',
						'profile = "none"',
						"",
						...checkout("shared", "bundles/shared", "read"),
					],
				]) {
					const sandbox = yield* Effect.promise(() => makeSandbox("okfit-escape-"));
					const kit = join(sandbox.cwd, "bundles", "shared", "kit");
					yield* Effect.promise(async () => {
						await writeSeedInto(sandbox.cwd, {
							"okfit.toml": config.join("\n"),
							...OWN_FILES,
							"bundles/shared/kit/okfit.toml": OWN_CONFIG,
							"bundles/shared/kit/idea.md": note(),
						});
						await symlink("bundles/shared", join(sandbox.cwd, "alias"));
						await initRepo(sandbox.cwd, sandbox.env);
						await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
					});
					const run = (args: ReadonlyArray<string>) => runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform));
					const before = yield* Effect.promise(() => snapshot(kit));
					const context = JSON.parse((yield* run(["context", "--format", "json"])).stdout) as {
						readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string; readonly access: string }>;
					};
					assert.deepStrictEqual(
						context.bundles.find((b) => b.name === "kit"),
						{ ...context.bundles.find((b) => b.name === "kit"), state: "present", access: "read" },
					);
					const named = yield* run(["sync", "--bundle", "kit"]);
					assert.strictEqual(named.exitCode, 64, named.stderr);
					assert.include(named.stderr, "read-only");
					const all = yield* run(["sync"]);
					assert.strictEqual(all.exitCode, 0, all.stderr);
					assert.include(all.stderr, 'note: skipped bundle "kit": read-only (checkout "shared")');
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(kit)), before);
				}
			}),
		120_000,
	);
});

describe("a named bundle that is merely not mounted", () => {
	it.effect(
		"keeps exit 0 with its note on every report command: an absent bundle never changes an exit code",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox("okfit-escape-"));
				yield* Effect.promise(() =>
					writeSeedInto(sandbox.cwd, {
						"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.gone]\npath = "gone"\n',
						"okf/index.md": "# Index\n",
						"okf/idea.md": note(),
					}),
				);
				for (const args of [
					["stale", "--bundle", "gone"],
					["graph", "--bundle", "gone"],
					["query", "list", "--bundle", "gone"],
					["context", "--bundle", "gone"],
					["stale", "--bundle", "gone", "--format", "json"],
					["query", "list", "--bundle", "gone", "--format", "json"],
					["context", "--bundle", "gone", "--format", "json"],
				]) {
					const result = yield* runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform));
					assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
				}
			}),
		120_000,
	);
});

// `okfit init` builds no bundle set, so it places every path it would stat or write by the same rule first (Y1).
describe("okfit init and the checkout boundary", () => {
	const consumer = (access: "read" | "read-write") =>
		[
			"[bundle]",
			'path = "bundles/shared/kit"',
			"",
			"[checkouts.shared]",
			'repo = "acme/shared"',
			'path = "bundles/shared"',
			`access = "${access}"`,
			"",
		].join("\n");
	/** A project whose config sits at a non-standard `cfg/custom.toml` (so the overwrite guard does not see it). */
	const initScenario = (access: "read" | "read-write", kit: "link" | "empty") =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox("okfit-init-"));
			const outside = join(dirname(sandbox.cwd), "outside");
			const project = join(sandbox.cwd, "cfg");
			const checkout = join(project, "bundles", "shared");
			yield* Effect.promise(async () => {
				await writeSeedInto(sandbox.cwd, {
					"cfg/custom.toml": consumer(access),
					"cfg/bundles/shared/README.md": "# A checkout\n",
				});
				await writeSeedInto(outside, { "keep.md": "outside\n" });
				if (kit === "link") await symlink("../../../../outside", join(checkout, "kit"));
				else await mkdir(join(checkout, "kit"));
			});
			return {
				sandbox,
				outside,
				project,
				checkout,
				run: (args: ReadonlyArray<string>) => runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform)),
			};
		}).pipe(Effect.provide(TestPlatform));

	for (const [label, args] of [
		["the config's [bundle] path", ["init", "--config", "cfg/custom.toml"]],
		["--bundle", ["init", "--config", "cfg/custom.toml", "--bundle", "bundles/shared/kit"]],
	] as const) {
		it.effect(`${label} through a checkout's link out is refused, exit 64, and nothing is created anywhere`, () =>
			Effect.gen(function* () {
				const { sandbox, outside, run } = yield* initScenario("read", "link");
				const before = {
					outside: yield* Effect.promise(() => snapshot(outside)),
					project: yield* Effect.promise(() => snapshot(sandbox.cwd)),
				};
				const result = yield* run(args);
				assert.strictEqual(result.exitCode, 64, result.stderr);
				assert.include(result.stderr, 'bundle "kit" of checkout "shared"');
				assert.include(result.stderr, "leaves the checkout");
				assert.include(result.stderr, "so nothing was written");
				assert.notInclude(result.stderr, "was not loaded");
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before.outside);
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(sandbox.cwd)), before.project);
			}),
		);
	}

	it.effect("a real empty bundle directory in a read checkout is refused read-only, exit 64, nothing created", () =>
		Effect.gen(function* () {
			const { sandbox, outside, checkout, run } = yield* initScenario("read", "empty");
			const before = {
				outside: yield* Effect.promise(() => snapshot(outside)),
				checkout: yield* Effect.promise(() => snapshot(checkout)),
				project: yield* Effect.promise(() => snapshot(sandbox.cwd)),
			};
			const result = yield* run(["init", "--config", "cfg/custom.toml"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, 'Bundle "kit" is read-only in this repository. It comes from checkout "shared".');
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before.outside);
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(checkout)), before.checkout);
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(sandbox.cwd)), before.project);
		}),
	);

	it.effect(
		"a real empty bundle directory in a read-write checkout is initialised: the consumer asked and access permits",
		() =>
			Effect.gen(function* () {
				const { outside, checkout, run } = yield* initScenario("read-write", "empty");
				const before = yield* Effect.promise(() => snapshot(outside));
				const result = yield* run(["init", "--config", "cfg/custom.toml"]);
				assert.notStrictEqual(result.exitCode, 64, result.stderr);
				assert.notStrictEqual(result.exitCode, 3, result.stderr);
				assert.isDefined((yield* Effect.promise(() => snapshot(checkout)))["kit/index.md"]);
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
			}),
	);

	it.effect("the control: a bundle directory outside every checkout initialises exactly as without the checkout", () =>
		Effect.gen(function* () {
			const outputs: Array<{ readonly stdout: string; readonly exitCode: number }> = [];
			for (const withCheckout of [false, true]) {
				const sandbox = yield* Effect.promise(() => makeSandbox("okfit-init-"));
				yield* Effect.promise(() =>
					writeSeedInto(sandbox.cwd, {
						"cfg/custom.toml": [
							"[bundle]",
							'path = "okf"',
							"",
							...(withCheckout
								? ["[checkouts.shared]", 'repo = "acme/shared"', 'path = "bundles/shared"', 'access = "read"', ""]
								: []),
						].join("\n"),
						"cfg/bundles/shared/README.md": "# A checkout\n",
					}),
				);
				const result = yield* runOkfit(["init", "--config", "cfg/custom.toml"], sandbox).pipe(
					Effect.provide(TestPlatform),
				);
				assert.notStrictEqual(result.exitCode, 64, result.stderr);
				assert.isDefined((yield* Effect.promise(() => snapshot(join(sandbox.cwd, "cfg", "okf"))))["index.md"]);
				outputs.push({ stdout: result.stdout, exitCode: result.exitCode });
			}
			assert.deepStrictEqual(outputs[1], outputs[0]);
		}),
	);
});

describe("a checkout at or above the project root, and a checkout that makes its content unreadable", () => {
	it.effect('[checkouts.x] path = "." is refused with exit 64 naming the checkout', () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox("okfit-y3-"));
			yield* Effect.promise(() =>
				writeSeedInto(sandbox.cwd, {
					"okfit.toml":
						'[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.whole]\nrepo = "acme/whole"\npath = "."\n',
					"okf/index.md": "# Index\n",
				}),
			);
			for (const args of [["validate"], ["context"], ["sync"]]) {
				const result = yield* runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform));
				assert.strictEqual(result.exitCode, 64, `${args.join(" ")}: ${result.stderr}`);
				assert.include(result.stderr, 'checkout "whole" may not be the project root or contain it');
			}
		}),
	);

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"an unreadable bundle directory inside a checkout is invalid: validate exits by its finding, the rest loads",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* Effect.promise(() => makeSandbox("okfit-y4-"));
				const locked = join(sandbox.cwd, "bundles", "shared", "kit");
				yield* Effect.promise(() =>
					writeSeedInto(sandbox.cwd, {
						"okfit.toml": [
							"[bundle]",
							'path = "okf"',
							'profile = "none"',
							"",
							"[checkouts.shared]",
							'repo = "acme/shared"',
							'path = "bundles/shared"',
							'access = "read-write"',
							'bundles = ["kit", "good"]',
							"",
						].join("\n"),
						"okf/index.md": "# Index\n",
						"okf/idea.md": note(),
						"bundles/shared/kit/okfit.toml": OWN_CONFIG,
						"bundles/shared/good/okfit.toml": OWN_CONFIG,
						"bundles/shared/good/index.md": "# Index\n",
					}),
				);
				yield* Effect.promise(() => chmod(locked, 0));
				const result = yield* runOkfit(["validate", "--format", "json"], sandbox).pipe(
					Effect.provide(TestPlatform),
					Effect.ensuring(Effect.promise(() => chmod(locked, 0o755))),
				);
				assert.strictEqual(result.exitCode, 1, result.stderr);
				const envelope = JSON.parse(result.stdout) as {
					readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
				};
				assert.deepStrictEqual(
					envelope.bundles.map((b) => [b.name, b.state]),
					[
						["okf", "present"],
						["kit", "invalid"],
						["good", "present"],
					],
				);
			}),
	);
});

describe("okfit init: the config's own reading and the targets besides the bundle (Z2, minors)", () => {
	/** A sandbox with `files` under it and an outside directory holding one file, beside it. */
	const sandboxWith = (files: Readonly<Record<string, string>>, links: ReadonlyArray<readonly [string, string]> = []) =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox("okfit-init-"));
			const outside = join(dirname(sandbox.cwd), "outside");
			yield* Effect.promise(async () => {
				await writeSeedInto(sandbox.cwd, files);
				await writeSeedInto(outside, { "keep.md": "outside\n" });
				for (const [link, target] of links) await symlink(target, join(sandbox.cwd, ...link.split("/")));
			});
			const run = (args: ReadonlyArray<string>) => runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform));
			const snap = () =>
				Effect.promise(async () => ({ outside: await snapshot(outside), project: await snapshot(sandbox.cwd) }));
			return { sandbox, run, snap };
		}).pipe(Effect.provide(TestPlatform));

	for (const [label, local] of [
		["bad TOML", "[checkouts.shared\n"],
		["a bad access", '[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\naccess = "sometimes"\n'],
	] as const) {
		it.effect(
			`a local file that cannot be read (${label}) fails init exactly as validate, and nothing is written`,
			() =>
				Effect.gen(function* () {
					const { run, snap } = yield* sandboxWith(
						{
							"cfg/custom.toml": '[bundle]\npath = "bundles/shared/kit"\n',
							"cfg/custom.local.toml": local,
							"cfg/bundles/shared/README.md": "x\n",
						},
						[["cfg/bundles/shared/kit", "../../../../outside"]],
					);
					const before = yield* snap();
					const init = yield* run(["init", "--config", "cfg/custom.toml"]);
					const validate = yield* run(["validate", "--config", "cfg/custom.toml"]);
					assert.notStrictEqual(init.exitCode, 0, init.stderr);
					assert.strictEqual(init.exitCode, validate.exitCode);
					assert.strictEqual(init.stderr, validate.stderr);
					assert.include(init.stderr, "custom.local.toml");
					assert.deepStrictEqual(yield* snap(), before);
				}),
		);
	}

	it.effect("a checkout declared only in the local file still refuses init through its link out", () =>
		Effect.gen(function* () {
			const { run, snap } = yield* sandboxWith(
				{
					"cfg/custom.toml": '[bundle]\npath = "bundles/shared/kit"\n',
					"cfg/custom.local.toml": '[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\n',
					"cfg/bundles/shared/README.md": "x\n",
				},
				[["cfg/bundles/shared/kit", "../../../../outside"]],
			);
			const before = yield* snap();
			const result = yield* run(["init", "--config", "cfg/custom.toml"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, 'bundle "kit" of checkout "shared"');
			assert.deepStrictEqual(yield* snap(), before);
		}),
	);

	it.effect("the config-file target through a checkout's link out is refused, and nothing is written", () =>
		Effect.gen(function* () {
			const { run, snap } = yield* sandboxWith(
				{
					"cfg/custom.toml":
						'[bundle]\npath = "okf"\n\n[checkouts.conf]\nrepo = "acme/conf"\npath = ".config"\naccess = "read-write"\n',
					"cfg/.config/README.md": "x\n",
				},
				[["cfg/.config/okfit.toml", "../../../outside/keep.md"]],
			);
			const before = yield* snap();
			const result = yield* run(["init", "--config", "cfg/custom.toml", "--config-location", ".config/okfit.toml"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, 'goes through a link stored in checkout "conf" that leaves the checkout');
			assert.include(result.stderr, "so nothing was written");
			assert.deepStrictEqual(yield* snap(), before);
		}),
	);

	it.effect("the .gitignore target cannot sit in a checkout: a checkout containing the project root refuses init", () =>
		Effect.gen(function* () {
			const { run, snap } = yield* sandboxWith({
				"cfg/custom.toml": '[bundle]\npath = "okf"\n\n[checkouts.whole]\nrepo = "acme/whole"\npath = "."\n',
			});
			const before = yield* snap();
			const result = yield* run(["init", "--config", "cfg/custom.toml"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, 'checkout "whole" may not be the project root or contain it');
			assert.deepStrictEqual(yield* snap(), before);
		}),
	);

	it.effect("a parent link out with the bundle directory absent is refused; nothing appears outside", () =>
		Effect.gen(function* () {
			const { run, snap } = yield* sandboxWith(
				{
					"cfg/custom.toml":
						'[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\naccess = "read-write"\n',
					"cfg/bundles/shared/README.md": "x\n",
				},
				[["cfg/bundles/shared/groups", "../../../../outside"]],
			);
			const before = yield* snap();
			const result = yield* run(["init", "--config", "cfg/custom.toml", "--bundle", "bundles/shared/groups/new"]);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "leaves the checkout");
			assert.deepStrictEqual(yield* snap(), before);
		}),
	);
});

describe("context reports an invalid own bundle as no loadable bundle", () => {
	it.effect("bundle_root, index_path null and index_exists false, with its state and finding shown", () =>
		Effect.gen(function* () {
			const { run } = yield* escapeScenario({
				config: [
					"[bundle]",
					'path = "bundles/shared/kit"',
					'profile = "none"',
					"",
					"[checkouts.shared]",
					'repo = "acme/shared"',
					'path = "bundles/shared"',
					'access = "read-write"',
					"",
				].join("\n"),
				files: { "bundles/shared/README.md": "# A checkout\n" },
				links: [["bundles/shared/kit", "../../../outside"]],
			});
			const json = yield* run(["context", "--format", "json"]);
			assert.strictEqual(json.exitCode, 0, json.stderr);
			const envelope = JSON.parse(json.stdout) as {
				readonly bundle_root: string | null;
				readonly index_path: string | null;
				readonly index_exists: boolean;
				readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
				readonly diagnostics?: ReadonlyArray<{ readonly bundle?: string; readonly message: string }>;
			};
			assert.isNull(envelope.bundle_root);
			assert.isNull(envelope.index_path);
			assert.isFalse(envelope.index_exists);
			assert.strictEqual(envelope.bundles.find((b) => b.name === "kit")?.state, "invalid");
			assert.strictEqual(envelope.diagnostics?.[0]?.bundle, "kit");
			assert.include(envelope.diagnostics?.[0]?.message ?? "", "leaves the checkout");
			const text = yield* run(["context"]);
			assert.strictEqual(text.exitCode, 0, text.stderr);
			assert.include(text.stdout, 'bundle "kit" is invalid and was not loaded');
			assert.include(text.stdout, "leaves the checkout");
			assert.notInclude(text.stdout, "no bundle of its own");
			assert.notInclude(text.stdout, LEAK);
		}),
	);
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an unreadable reference root (Z3)", () => {
	it.effect("is not mounted, and its note says it cannot be read, not that it is a link out", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox("okfit-z3-"));
			const locked = join(sandbox.cwd, "bundles", "shared", "locked");
			yield* Effect.promise(() =>
				writeSeedInto(sandbox.cwd, {
					"okfit.toml": [
						'repo = "acme/app"',
						"[bundle]",
						'path = "okf"',
						'profile = "none"',
						"",
						"[references.kit]",
						'repo = "acme/shared"',
						'path = "locked/kit"',
						"",
						"[checkouts.shared]",
						'repo = "acme/shared"',
						'path = "bundles/shared"',
						'access = "read-write"',
						"",
					].join("\n"),
					"okf/index.md": "# Index\n",
					"okf/idea.md": note("resource: kit:x.md\n"),
					"bundles/shared/README.md": "x\n",
					"bundles/shared/locked/kit/x.md": "x\n",
				}),
			);
			yield* Effect.promise(() => chmod(locked, 0));
			const result = yield* runOkfit(["validate", "--format", "json"], sandbox).pipe(
				Effect.provide(TestPlatform),
				Effect.ensuring(Effect.promise(() => chmod(locked, 0o755))),
			);
			assert.notStrictEqual(result.exitCode, 3, result.stderr);
			const envelope = JSON.parse(result.stdout) as {
				readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
			};
			const note_ = envelope.diagnostics.find((d) => d.code === "reference-not-mounted");
			assert.include(note_?.message ?? "", "cannot be read");
			assert.notInclude(note_?.message ?? "", "is a link that leaves");
		}),
	);
});
