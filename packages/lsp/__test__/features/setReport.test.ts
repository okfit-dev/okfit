import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Diagnostic, DiagnosticRange } from "@okfit/core";
import type { RenderedDiagnostic } from "@okfit/engine";
import { Effect, Layer, Option, Path, PlatformError } from "effect";
import { setReportFor } from "../../src/features/setReport.js";
import type { SetResolution } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { copyFixtureProject } from "../utils/fixture.js";
import type { Published } from "../utils/harness.js";
import { testPlatform } from "../utils/platform.js";
import { makeSetHarness } from "../utils/setHarness.js";
import { entryAt, setOf } from "../utils/sets.js";
import { acquireTempDir } from "../utils/tempDir.js";

const issue = (file: string, message: string, code = "bundle-config-invalid" as const) =>
	Diagnostic.make({ file, code, severity: "error", message });

const resolved = (issues: ReadonlyArray<Diagnostic>, invalidIssues: ReadonlyArray<Diagnostic> = []): SetResolution => {
	const base = setOf([
		entryAt("/p/okf", { name: "okf" }),
		entryAt("/p/mounts/broken", { name: "broken", state: "invalid", issues: invalidIssues }),
	]);
	return {
		_tag: "Resolved",
		set: {
			...base,
			issues,
			sources: [{ path: "/p/.config/okfit.toml", tier: "project" }],
		},
	};
};

describe("setReportFor", () => {
	it.effect("places a finding on the file it names when that file is under the folder", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const report = setReportFor("/p", resolved([issue("/p/mounts/broken/okfit.toml", "bad")]), path);
			assert.deepStrictEqual([...report.keys()], ["/p/mounts/broken/okfit.toml"]);
			assert.strictEqual(report.get("/p/mounts/broken/okfit.toml")?.[0]?.code, "bundle-config-invalid");
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("places a finding naming a file outside the folder on the consumer's config file", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const report = setReportFor("/p", resolved([issue("/elsewhere/okfit.toml", "bad")]), path);
			assert.deepStrictEqual([...report.keys()], ["/p/.config/okfit.toml"]);
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("adds what the checkouts have left over, with its range only on the file it names", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const range = DiagnosticRange.fromOffset("[checkouts.kb]\n", 1, 12);
			const left = (file: string) =>
				Diagnostic.make({ file, code: "checkout-unsettled", severity: "warning", message: "left over", range });
			const placed = (file: string) => {
				const resolution = resolved([]);
				if (resolution._tag === "Failed") return assert.fail("the set resolved");
				const unsettled = { findings: [left(file)], records: [] };
				const report = setReportFor("/p", { ...resolution, set: { ...resolution.set, unsettled } }, path);
				return [...report].map(([target, [only]]) => [target, only?.range]);
			};
			assert.deepStrictEqual(placed(".config/okfit.local.toml"), [["/p/.config/okfit.local.toml", range]]);
			assert.deepStrictEqual(placed("../okfit.toml"), [["/p/.config/okfit.toml", undefined]]);
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("adds the issues of an invalid bundle, once when the set repeats them", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const same = issue("/p/mounts/broken/okfit.toml", "bad");
			const report = setReportFor("/p", resolved([same], [same, issue("/p/mounts/broken/x.toml", "worse")]), path);
			assert.strictEqual(report.get("/p/mounts/broken/okfit.toml")?.length, 1);
			assert.strictEqual(report.get("/p/mounts/broken/x.toml")?.length, 1);
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("makes a failed resolution one config-invalid error on the config file", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const report = setReportFor(
				"/p",
				{
					_tag: "Failed",
					message: "nested bundle",
					configPath: Option.some("/p/.config/okfit.toml"),
					range: Option.none(),
				},
				path,
			);
			const [only] = report.get("/p/.config/okfit.toml") ?? [];
			assert.strictEqual(only?.code, "config-invalid");
			assert.strictEqual(only?.severity, "error");
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect(
		"puts an unreadable config of a bundle outside the folder on the project's config, and names the file",
		() => {
			let refused = "";
			const refusing = Layer.provideMerge(
				MemoryFileSystem.layerFaulty({
					readFileString: (file: string) =>
						file === refused
							? Effect.fail(
									PlatformError.systemError({
										_tag: "PermissionDenied",
										module: "FileSystem",
										method: "readFileString",
										pathOrDescriptor: file,
									}),
								)
							: undefined,
				}),
				testPlatform(),
			);
			return Effect.gen(function* () {
				const path = yield* Path.Path;
				const { root } = yield* copyFixtureProject();
				const outside = yield* acquireTempDir("okfit-lsp-outside-");
				const config = join(root, ".okfit.toml");
				refused = join(outside, "out", "okfit.toml");
				yield* Effect.promise(async () => {
					await mkdir(join(outside, "out"));
					await writeFile(refused, '[bundle]\npath = "."\nprofile = "none"\n', "utf8");
					await appendFile(config, `\n[bundles.out]\npath = "../${basename(outside)}/out"\n`, "utf8");
				});
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: () => Effect.void,
					onDispose: () => Effect.void,
				});
				yield* registry.setFolders([root]);
				const { resolution } = yield* registry.refreshFolder(root);
				assert.strictEqual(resolution._tag, "Resolved");
				const report = setReportFor(root, resolution, path);
				assert.deepStrictEqual([...report.keys()], [config]);
				const [only] = report.get(config) ?? [];
				assert.strictEqual(only?.code, "bundle-config-invalid");
				assert.include(only?.message ?? "", refused);
			}).pipe(Effect.scoped, Effect.provide(refusing));
		},
	);

	it.effect(
		"puts a rejection of a file outside the folder at the start of the consumer's config, not at its own range",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const rejection = (file: string): RenderedDiagnostic => ({
					source: "core.lint",
					file,
					code: "config-invalid",
					severity: "error",
					message: "not valid TOML",
					range: DiagnosticRange.fromOffset("[a]\nb = 1\n[c\n", 10, 2),
				});
				const outside = "/elsewhere/okfit.toml";
				const inside = "/p/mounts/broken/okfit.toml";
				const base = resolved([]);
				assert.strictEqual(base._tag, "Resolved");
				// The outside file is a source of the set (a user-tier config), so the folder owns its rejection.
				const withOutsideSource: SetResolution =
					base._tag === "Resolved"
						? {
								_tag: "Resolved",
								set: { ...base.set, sources: [...base.set.sources, { path: outside, tier: "user" }] },
							}
						: base;
				const report = setReportFor("/p", withOutsideSource, path, [rejection(outside), rejection(inside)]);

				const [moved] = report.get("/p/.config/okfit.toml") ?? [];
				assert.strictEqual(moved?.code, "config-invalid");
				assert.strictEqual(moved?.message, "not valid TOML");
				assert.isUndefined(moved?.range, "the range is the other file's: the consumer's config gets the file start");
				// Positive control: a rejection under the folder keeps the engine's range on its own file.
				const [own] = report.get(inside) ?? [];
				assert.strictEqual(own?.range?.line, 2);
			}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("cleans a message to one plain line without bidi controls", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const report = setReportFor("/p", resolved([issue("/p/a.toml", "one\ntwo ‮three")]), path);
			const message = report.get("/p/a.toml")?.[0]?.message ?? "";
			assert.strictEqual(message, "one two three");
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("cleans the message of a rejection to the same one plain line as an issue's", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			// Built from code points: a typed escape can be turned into the literal character on the way to disk.
			const hostile = [
				"line one",
				String.fromCodePoint(0x0a),
				"line two ",
				String.fromCodePoint(0x202e),
				"reversed ",
				String.fromCodePoint(0x1b),
				"[31mred",
				String.fromCodePoint(0x1b),
				"[0m ",
				"x".repeat(5000),
			].join("");
			const rejection: RenderedDiagnostic = {
				source: "core.lint",
				file: "/p/mounts/broken/okfit.toml",
				code: "config-invalid",
				severity: "error",
				message: hostile,
			};
			const viaRejection = setReportFor("/p", resolved([]), path, [rejection]).get(rejection.file)?.[0]?.message ?? "";
			const viaIssue =
				setReportFor("/p", resolved([issue(rejection.file, hostile)]), path).get(rejection.file)?.[0]?.message ?? "";
			assert.isAbove(viaRejection.length, 0);
			assert.strictEqual(viaRejection, viaIssue);
			// One plain line: no break, no control, no bidi control, and the cap holds.
			for (const char of viaRejection) {
				const code = char.codePointAt(0) ?? 0;
				assert.isTrue(code > 0x1f && code !== 0x7f && code !== 0x202e, `U+${code.toString(16)} survived the cleaning`);
			}
			assert.isAtMost(viaRejection.length, 2000);
			assert.include(viaRejection, "line one line two reversed");
		}).pipe(Effect.provide(Path.layer)),
	);

	it.effect("keeps a finding no file can carry under the empty key", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const base = resolved([issue("/elsewhere/okfit.toml", "bad")]);
			const set = base._tag === "Resolved" ? { ...base.set, sources: [] } : undefined;
			assert.isDefined(set);
			const report = setReportFor("/p", { _tag: "Resolved", set: set as never }, path);
			assert.deepStrictEqual([...report.keys()], [""]);
		}).pipe(Effect.provide(Path.layer)),
	);
});

const BROKEN = "mounts/notes/broken/okfit.toml";
const CONFIG = ".config/okfit.toml";
const ORDERS = "mounts/notes/api/endpoints/orders.md";

const codesOn = (published: Published): ReadonlyArray<string> => published.diagnostics.map((d) => String(d.code));

describe("the set report through the server", () => {
	it.live("publishes the finding of a bundle whose config does not parse on the file it names", () =>
		Effect.gen(function* () {
			const h = yield* makeSetHarness;
			yield* h.open(ORDERS);
			const published = yield* h.drainUntil((p) => codesOn(p).includes("bundle-config-invalid"), "20 seconds");
			assert.strictEqual(published.uri, h.uriOf(BROKEN));
		}).pipe(Effect.scoped),
	);

	it.live(
		"an unresolvable set is one error on the config file, and fixing it clears it",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				yield* h.open(ORDERS);
				yield* h.drainUntil((p) => codesOn(p).includes("bundle-config-invalid"), "20 seconds");
				const good = yield* Effect.promise(() => readFile(join(h.root, CONFIG), "utf8"));
				yield* Effect.promise(() => writeFile(join(h.root, CONFIG), "[bundle\nbroken = ", "utf8"));
				yield* h.watch(CONFIG);
				const failed = yield* h.drainUntil((p) => codesOn(p).includes("config-invalid"), "20 seconds");
				assert.strictEqual(failed.uri, h.uriOf(CONFIG));
				yield* Effect.promise(() => writeFile(join(h.root, CONFIG), good, "utf8"));
				yield* h.watch(CONFIG);
				const cleared = yield* h.drainUntil(
					(p) => p.uri === h.uriOf(CONFIG) && p.diagnostics.length === 0,
					"20 seconds",
				);
				assert.deepStrictEqual(cleared.diagnostics, []);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live("removing the workspace folder empties every set-report URI", () =>
		Effect.gen(function* () {
			const h = yield* makeSetHarness;
			yield* h.open(ORDERS);
			yield* h.drainUntil((p) => codesOn(p).includes("bundle-config-invalid"), "20 seconds");
			yield* h.removeFolder;
			const cleared = yield* h.drainUntil((p) => p.uri === h.uriOf(BROKEN) && p.diagnostics.length === 0, "20 seconds");
			assert.deepStrictEqual(cleared.diagnostics, []);
		}).pipe(Effect.scoped),
	);
});
