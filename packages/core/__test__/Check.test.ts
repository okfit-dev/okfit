import { assert, describe, it } from "@effect/vitest";
import { DateTime, Duration, Effect, FileSystem, Path } from "effect";
import { Digest } from "effect/crypto";
import type { AnyCheck, CheckReads, Check as CheckType, MemoizedInput, OpaqueInput } from "../src/Check.js";
import { Check } from "../src/Check.js";
import { isLintCode } from "../src/Diagnostic.js";
import type { MarkdownFile } from "../src/Facts.js";
import { Facts } from "../src/Facts.js";
import { DiskFacts, GitFacts } from "../src/OutsideFacts.js";

const base = {
	id: "x",
	source: "core.lint",
	scope: "document",
	status: "implemented",
	reads: {},
	run: () => Effect.succeed([]),
} as const;

describe("Check.make", () => {
	it("refuses an empty code list", () => {
		assert.throws(() => Check.make({ ...base, codes: [], kind: "memoized" }), /code/);
	});

	it("refuses an unknown unnamespaced code", () => {
		assert.throws(() => Check.make({ ...base, codes: ["not-a-code"], kind: "memoized" }), /not-a-code/);
	});

	it("accepts a lint code and a conformance code", () => {
		const made = Check.make({
			...base,
			codes: ["broken-links", "frontmatter-unclosed"],
			kind: "memoized",
		});
		assert.deepStrictEqual(made.codes, ["broken-links", "frontmatter-unclosed"]);
	});

	it("accepts a plugin's code", () => {
		const made = Check.make({
			...base,
			id: "recipes/photos",
			source: "profile",
			codes: ["recipes/missing-photo"],
			kind: "memoized",
		});
		assert.deepStrictEqual(made.codes, ["recipes/missing-photo"]);
		const mixed = Check.make({ ...base, codes: ["broken-links", "okfit/example"], kind: "opaque" });
		assert.deepStrictEqual(mixed.codes, ["broken-links", "okfit/example"]);
	});

	it("refuses the five spellings that were once bare profile codes", () => {
		for (const code of [
			"project-missing",
			"project-multiple",
			"project-not-at-root",
			"publication-drift",
			"publication-orphan",
		]) {
			assert.throws(
				() => Check.make({ ...base, source: "profile", codes: [code], kind: "memoized" }),
				new RegExp(code),
			);
		}
	});

	it("still refuses a bare namespace, a malformed namespaced code and any other bare code", () => {
		for (const code of ["recipes", "Recipes/missing-photo", "recipes/", "recipes/a/b", "recipes/Photo"]) {
			assert.throws(() => Check.make({ ...base, codes: [code], kind: "memoized" }), new RegExp(code));
		}
	});

	it("refuses a code in a reserved namespace no core family uses", () => {
		for (const code of ["markdown/default", "style/avoid", "security/leak", "core/x", "none/x", "stale/x"]) {
			assert.throws(() => Check.make({ ...base, codes: [code], kind: "memoized" }), new RegExp(code));
		}
	});

	it("accepts a code of the plugin okfit ships, which no declared plugin can have the name of", () => {
		assert.deepStrictEqual(Check.make({ ...base, codes: ["okfit/x"], kind: "memoized" }).codes, ["okfit/x"]);
	});

	it("accepts a core-owned family's code under the family's source", () => {
		const made = Check.make({ ...base, source: "markdown", codes: ["markdown/line-length"], kind: "memoized" });
		assert.deepStrictEqual([made.source, made.codes], ["markdown", ["markdown/line-length"]]);
	});

	it("a memoized check may require the engine's Digest and no other service", () => {
		const digesting = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			run: () =>
				Effect.gen(function* () {
					yield* Digest.Digest;
					return [];
				}),
		});
		assert.strictEqual(digesting.kind, "memoized");
		// The path service is pure and fixed for the life of the engine, so it needs no declaration.
		const joining = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			run: () =>
				Effect.gen(function* () {
					yield* Path.Path;
					return [];
				}),
		});
		assert.strictEqual(joining.kind, "memoized");
		// An opaque check reads what the engine cannot see, so it may require any service.
		const reading = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "opaque",
			run: () =>
				Effect.gen(function* () {
					yield* FileSystem.FileSystem;
					return [];
				}),
		});
		assert.strictEqual(reading.kind, "opaque");
		const declare = () =>
			Check.make({
				...base,
				codes: ["broken-links"],
				// @ts-expect-error a memoized check cannot require the file system: its result would be reused after the disk moved
				kind: "memoized",
				run: () =>
					Effect.gen(function* () {
						yield* FileSystem.FileSystem;
						return [];
					}),
			});
		assert.isFunction(declare);
	});

	it("a memoized check may require the Path service, which keeps every check free of node:path", () => {
		const joining = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			run: () =>
				Effect.gen(function* () {
					const path = yield* Path.Path;
					path.join("a", "b");
					return [];
				}),
		});
		assert.strictEqual(joining.kind, "memoized");
		// The cap holds for what `Path` is not: no outside state is served without a declaration.
		const declare = () =>
			Check.make({
				...base,
				codes: ["broken-links"],
				// @ts-expect-error Path joined the allowed set, not the file system beside it
				kind: "memoized",
				run: () =>
					Effect.gen(function* () {
						yield* Path.Path;
						yield* FileSystem.FileSystem;
						return [];
					}),
			});
		assert.isFunction(declare);
	});

	describe("requires", () => {
		it("a memoized check that declares git or disk may use GitFacts or DiskFacts", () => {
			const git = Check.make({
				...base,
				codes: ["broken-links"],
				kind: "memoized",
				requires: ["git"],
				run: () =>
					Effect.gen(function* () {
						yield* GitFacts;
						return [];
					}),
			});
			assert.deepStrictEqual(git.requires, ["git"]);
			const both = Check.make({
				...base,
				codes: ["broken-links"],
				kind: "memoized",
				requires: ["git", "disk"],
				run: () =>
					Effect.gen(function* () {
						yield* GitFacts;
						yield* DiskFacts;
						yield* Digest.Digest;
						return [];
					}),
			});
			assert.deepStrictEqual(both.requires, ["git", "disk"]);
			// Declaring more than it uses is allowed: the declaration is what the runner records, not a proof of use.
			const idle = Check.make({ ...base, codes: ["broken-links"], kind: "memoized", requires: ["disk"] });
			assert.deepStrictEqual(idle.requires, ["disk"]);
			assert.isUndefined(Check.make({ ...base, codes: ["broken-links"], kind: "memoized" }).requires);
		});

		it("a memoized check that uses GitFacts or DiskFacts without declaring it does not compile", () => {
			const undeclared = () =>
				Check.make({
					...base,
					codes: ["broken-links"],
					// @ts-expect-error GitFacts is outside state: a check that reads it declares `requires: ["git"]`
					kind: "memoized",
					run: () =>
						Effect.gen(function* () {
							yield* GitFacts;
							return [];
						}),
				});
			assert.isFunction(undeclared);
			const wrongOne = () =>
				Check.make({
					...base,
					codes: ["broken-links"],
					// @ts-expect-error DiskFacts needs `requires: ["disk"]`, and only "git" is declared
					kind: "memoized",
					// @ts-expect-error the overload for a memoized check refused it above, so `requires` is checked against the opaque one
					requires: ["git"],
					run: () =>
						Effect.gen(function* () {
							yield* DiskFacts;
							return [];
						}),
				});
			assert.isFunction(wrongOne);
		});

		it("an opaque check declares no requires, and an unknown state is refused", () => {
			assert.throws(
				() =>
					// @ts-expect-error an opaque check reads what the engine cannot see, so it declares nothing
					Check.make({ ...base, codes: ["broken-links"], kind: "opaque", requires: ["git"] }),
				/opaque/,
			);
			assert.throws(
				() =>
					// @ts-expect-error "net" is not outside state the engine serves
					Check.make({ ...base, codes: ["broken-links"], kind: "memoized", requires: ["net"] }),
				/net/,
			);
		});
	});

	it("a memoized check cannot declare refresh", () => {
		const declare = () =>
			// @ts-expect-error a memoized check has no refresh policy
			Check.make({ ...base, codes: ["broken-links"], kind: "memoized", refresh: { maxAge: Duration.hours(1) } });
		assert.throws(declare, /memoized/);
	});

	it("an opaque check may declare refresh, as maxAge or as a policy over facts", () => {
		const byAge = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "opaque",
			refresh: { maxAge: Duration.hours(6) },
		});
		assert.isDefined(byAge.refresh);
		const byPolicy = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "opaque",
			refresh: { reads: {}, check: () => Check.reuse("offline") },
		});
		assert.isDefined(byPolicy.refresh);
	});

	it("a document-scope check may read a bundle-scope fact; a set-scope check may read a bundle-scope fact; a bundle- or set-scope check may not read a document-scope fact", () => {
		const document = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			reads: { document: Facts.Document, targets: Facts.LinkTargets },
		});
		assert.strictEqual(document.scope, "document");
		assert.throws(
			() =>
				Check.make({
					...base,
					scope: "bundle",
					codes: ["broken-links"],
					kind: "memoized",
					reads: { document: Facts.Document },
				}),
			/document/,
		);
		const set = Check.make({
			...base,
			scope: "set",
			codes: ["broken-links"],
			kind: "memoized",
			reads: { bundle: Facts.Bundle },
		});
		assert.strictEqual(set.scope, "set");
		assert.throws(
			() =>
				Check.make({
					...base,
					scope: "set",
					codes: ["broken-links"],
					kind: "memoized",
					reads: { document: Facts.Document },
				}),
			/document/,
		);
	});

	it("Facts.Markdown is one document's text and parse: a document-scope check reads it, a wider one may not", () => {
		const made = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			reads: { markdown: Facts.Markdown },
			run: ({ values }) => {
				// Type-level: the value is a file's text and parse, or nothing.
				const held: MarkdownFile | undefined = values.markdown;
				assert.isUndefined(held?.document);
				return Effect.succeed([]);
			},
		});
		assert.strictEqual(made.reads.markdown, Facts.Markdown);
		assert.strictEqual(Facts.Markdown.name, "Markdown");
		assert.throws(
			() =>
				Check.make({
					...base,
					scope: "bundle",
					codes: ["broken-links"],
					kind: "memoized",
					reads: { markdown: Facts.Markdown },
				}),
			/Markdown|markdown/,
		);
	});

	it("types a run's values from its reads", () => {
		const made = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			reads: { document: Facts.Document, targets: Facts.LinkTargets },
			run: ({ values }) => Effect.succeed(values.document.file === "" || values.targets.rootFallback ? [] : []),
		});
		const registry: ReadonlyArray<AnyCheck> = [made];
		assert.strictEqual(registry.length, 1);
		const typed: CheckType<
			{ readonly document: typeof Facts.Document; readonly targets: typeof Facts.LinkTargets },
			never
		> = made;
		assert.strictEqual(typed.id, "x");
	});

	it("takes an unavailable status only with a reason, and never the front end's marker", () => {
		const made = Check.make({
			...base,
			codes: ["broken-links"],
			kind: "memoized",
			status: { unavailable: "no scanner for this platform" },
		});
		assert.deepStrictEqual(made.status, { unavailable: "no scanner for this platform" });
		for (const reason of ["", " \n", "\u200b\u001b"]) {
			assert.throws(
				() => Check.make({ ...base, codes: ["broken-links"], kind: "memoized", status: { unavailable: reason } }),
				/unavailable and gives no reason/,
			);
		}
		assert.throws(
			() => Check.make({ ...base, codes: ["broken-links"], kind: "memoized", status: "disabled-by-front-end" }),
			/disabled-by-front-end/,
		);
	});
});

describe("Check.refresh and Check.reuse", () => {
	it("build the two refresh answers", () => {
		assert.deepStrictEqual(Check.refresh("ttl elapsed"), { _tag: "Refresh", reason: "ttl elapsed" });
		assert.deepStrictEqual(Check.reuse("offline"), { _tag: "Reuse", reason: "offline" });
	});
});

describe("Facts", () => {
	it("names the three core keys with their scopes", () => {
		assert.deepStrictEqual(
			[Facts.Document, Facts.LinkTargets, Facts.Bundle].map((key) => [key._tag, key.name, key.scope]),
			[
				["FactKey", "Document", "document"],
				["FactKey", "LinkTargets", "bundle"],
				["FactKey", "Bundle", "bundle"],
			],
		);
	});

	it("keeps now a DateTime.Utc in a check's input", () => {
		const input: OpaqueInput<CheckReads> = {
			root: "/r",
			file: undefined,
			values: {},
			now: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
		};
		assert.strictEqual(input.root, "/r");
	});
});

describe("the clock and the narrow config facts", () => {
	it("names the seven new keys with their scopes: the clock is set scope, the rest bundle scope", () => {
		assert.deepStrictEqual(
			[
				Facts.Now,
				Facts.TypeRules,
				Facts.Actors,
				Facts.ConfigFile,
				Facts.NonConcepts,
				Facts.Layout,
				Facts.DeclaredVersion,
			].map((key) => [key._tag, key.name, key.scope]),
			[
				["FactKey", "Now", "set"],
				["FactKey", "TypeRules", "bundle"],
				["FactKey", "Actors", "bundle"],
				["FactKey", "ConfigFile", "bundle"],
				["FactKey", "NonConcepts", "bundle"],
				["FactKey", "Layout", "bundle"],
				["FactKey", "DeclaredVersion", "bundle"],
			],
		);
	});

	it("Facts.Now is readable by a bundle-scope check and a document-scope one, and a set-scope one", () => {
		for (const scope of ["document", "bundle", "set"] as const) {
			const made = Check.make({
				...base,
				scope,
				codes: ["generated-at-future"],
				kind: "memoized",
				reads: { now: Facts.Now },
				run: ({ values }) => Effect.succeed(DateTime.toEpochMillis(values.now) < 0 ? [] : []),
			});
			assert.strictEqual(made.scope, scope);
		}
	});

	it("a memoized check's run input has no clock; an opaque one keeps it", () => {
		const declare = () =>
			Check.make({
				...base,
				codes: ["generated-at-future"],
				kind: "memoized",
				// @ts-expect-error a memoized check reruns only when a fact it read changed: it reads the clock as Facts.Now
				run: ({ now }) => Effect.succeed(DateTime.toEpochMillis(now) < 0 ? [] : []),
			});
		assert.isFunction(declare);
		const opaque = Check.make({
			...base,
			codes: ["generated-at-future"],
			kind: "opaque",
			run: ({ now }) => Effect.succeed(DateTime.toEpochMillis(now) < 0 ? [] : []),
		});
		assert.strictEqual(opaque.kind, "opaque");
		// An opaque input is a memoized one and more, so the runner's input serves either kind of check.
		const given: OpaqueInput<CheckReads> = {
			root: "/r",
			file: undefined,
			values: {},
			now: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
		};
		const memoized: MemoizedInput<CheckReads> = given;
		assert.strictEqual(memoized.root, "/r");
	});
});

describe("isLintCode", () => {
	it("is true for a lint code and false for a conformance code, a namespaced one and a non-string", () => {
		assert.isTrue(isLintCode("broken-links"));
		assert.isFalse(isLintCode("frontmatter-unclosed"));
		assert.isFalse(isLintCode("okfit/example"));
		assert.isFalse(isLintCode(undefined));
		assert.isFalse(isLintCode(3));
	});
});
