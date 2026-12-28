import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Duration, Effect, Schema, SchemaIssue } from "effect";
import type { LintCode } from "../src/Diagnostic.js";
import { LintCode as LintCodeSchema } from "../src/Diagnostic.js";
import { Access, LintLevel, OkfitConfig, StaleAfterDuration } from "../src/OkfitConfig.js";
import { Reference } from "../src/Reference.js";
import { specExampleToml } from "./utils/configFixtures.js";

const decodeDuration = Schema.decodeUnknownSync(StaleAfterDuration);
const encodeDuration = Schema.encodeSync(StaleAfterDuration);
const decodeConfig = Schema.decodeUnknownSync(OkfitConfig);
const encodeConfig = Schema.encodeSync(OkfitConfig);
const same = (actual: Duration.Duration, expected: Duration.Duration): void =>
	assert.isTrue(Duration.equals(actual, expected), `${Duration.toMillis(actual)} !== ${Duration.toMillis(expected)}`);

describe("StaleAfterDuration", () => {
	it("decodes the short grammar h|d|w and Effect's '<n> <unit>' grammar", () => {
		same(decodeDuration("90d"), Duration.days(90));
		same(decodeDuration("12h"), Duration.hours(12));
		same(decodeDuration("2w"), Duration.weeks(2));
		same(decodeDuration("0d"), Duration.zero);
		same(decodeDuration("90 days"), Duration.days(90));
		same(decodeDuration("1.5 hours"), Duration.minutes(90));
		same(decodeDuration("3 weeks"), Duration.weeks(3));
	});
	it("rejects every other spelling", () => {
		for (const bad of ["90", "90m", "-1d", "", "Infinity", "90 d", "1d2h", " 90d"]) {
			assert.throws(() => decodeDuration(bad), undefined, undefined, `expected ${JSON.stringify(bad)} to fail`);
		}
	});
	it("encodes to the shortest exact short form, else millis, and round-trips", () => {
		assert.strictEqual(encodeDuration(Duration.days(90)), "90d");
		assert.strictEqual(encodeDuration(Duration.days(14)), "2w");
		assert.strictEqual(encodeDuration(Duration.hours(36)), "36h");
		assert.strictEqual(encodeDuration(Duration.zero), "0d");
		assert.strictEqual(encodeDuration(Duration.minutes(90)), "5400000 millis");
		same(decodeDuration(encodeDuration(Duration.minutes(90))), Duration.minutes(90));
	});
});

describe("LintLevel", () => {
	it("admits off, info, warn, error", () => {
		const decode = Schema.decodeUnknownSync(LintLevel);
		assert.deepStrictEqual(
			["off", "info", "warn", "error"].map((value) => decode(value)),
			["off", "info", "warn", "error"],
		);
		assert.throws(() => decode("warning"));
	});
});

describe("OkfitConfig", () => {
	it.effect("decodes the spec 4.2 example verbatim and encodes it back", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse(specExampleToml));
			assert.strictEqual(config.okf_version, "0.2");
			assert.deepStrictEqual(config.bundle, { path: "okf", profile: "software-project" });
			assert.deepStrictEqual(config.concepts, { required: ["title", "description"], tags: { required: [] } });
			same(config.lifecycle!.default_stale_after!, Duration.days(90));
			assert.deepStrictEqual(config.actors, {
				agent: "okfit/claude-code",
				humans: ["human:spencer"],
			} as unknown as typeof config.actors);
			assert.deepStrictEqual(config.lint, { broken_links: "warn", missing_index: "warn", unknown_type: "error" });
			assert.deepStrictEqual(config.types!.Module!.required, ["resource", "kind"]);
			assert.strictEqual(
				config.types!.Module!.fields!.kind!.values!.workspace,
				"The monorepo root: tooling, CI, release, shared config.",
			);
			assert.strictEqual(config.types!.Decision!.require_verified, true);
			assert.strictEqual(
				config.tags!.architecture!.description,
				"Concerns the shape of the system rather than one module.",
			);
			assert.deepStrictEqual({ ...config.extensions }, {});
			const encoded = encodeConfig(config) as { lifecycle: { default_stale_after: string } };
			assert.strictEqual(encoded.lifecycle.default_stale_after, "90d");
		}),
	);
	it.effect("preserves unknown top-level keys in extensions and flattens them on encode", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse('okf_version = "0.2"\nspam = "x"\n\n[foo]\nbar = 1\n'));
			assert.deepStrictEqual({ ...config.extensions }, { spam: "x", foo: { bar: 1 } });
			assert.strictEqual(config.okf_version, "0.2");
			const encoded = encodeConfig(config);
			assert.deepStrictEqual(encoded, { spam: "x", foo: { bar: 1 }, okf_version: "0.2" });
			assert.isFalse("extensions" in encoded);
			assert.throws(() => decodeConfig({ actors: { agent: "not an actor" } }));
		}),
	);
	it("a file config okf_version still merges over DEFAULTS", () => {
		const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, { okf_version: "0.3", extensions: {} });
		assert.strictEqual(merged.okf_version, "0.3");
		// control: without the file key nothing is merged in
		assert.isUndefined(OkfitConfig.merge(OkfitConfig.DEFAULTS, { extensions: {} }).okf_version);
	});
	it("rejects an uncompilable [bundle] non_concepts glob at decode, naming the key; a valid list decodes", () => {
		assert.deepStrictEqual(decodeConfig({ bundle: { non_concepts: ["**/README.md"] } }).bundle?.non_concepts, [
			"**/README.md",
		]);
		assert.throws(
			() => decodeConfig({ bundle: { non_concepts: ["**/README.md", "[[:alpha:]]{0..99}{0..99}"] } }),
			/valid glob pattern[\s\S]*\["non_concepts"\]/,
		);
	}, 30_000);
	it("DEFAULTS carries the spec 4.2 and D-34 values", () => {
		const d = OkfitConfig.DEFAULTS;
		// R4: the bundle's own declaration decides how it is read, so no default is stamped on it
		assert.isFalse("okf_version" in d);
		assert.deepStrictEqual(d.bundle, { path: "okf", profile: "software-project" });
		assert.deepStrictEqual(d.concepts, { required: [], tags: { required: [] } });
		same(d.lifecycle!.default_stale_after!, Duration.days(90));
		assert.deepStrictEqual([d.actors, d.types, d.tags, d.extensions], [{ humans: [] }, {}, {}, {}]);
		assert.deepStrictEqual(
			[d.lint!.broken_links, d.lint!.unknown_type, d.lint!.legacy_timestamp, Object.keys(d.lint!).length],
			["warn", "error", "info", 78],
		);
		assert.strictEqual(d.lint!.computation_missing, "warn");
		assert.strictEqual(d.lint!.generated_at_future, "warn");
		assert.strictEqual(d.lint!.config_okf_version_stale, "warn");
		assert.strictEqual(d.lint!.scaffold_invalid, "warn");
		assert.strictEqual(d.lint!.override_unmatched, "warn");
		assert.strictEqual(d.lint!.path_hidden_character, "warn");
		assert.strictEqual(d.lint!.style_avoid, "off");
		assert.strictEqual(d.lint!.style_sentence_length, "off");
		assert.strictEqual(d.lint!.hard_wrapped_paragraph, "off");
		assert.strictEqual(d.lint!.cited_concept_missing, "off");
		assert.deepStrictEqual([d.lint!.suppression_unused, d.lint!.suppression_invalid], ["warn", "warn"]);
		assert.strictEqual(d.lint!.secret_detected, "error");
	});
	it("merge: DEFAULTS < profile < file, arrays replace, tables merge, inputs untouched", () => {
		const profile: OkfitConfig = {
			concepts: { required: ["title", "description"] },
			lint: { broken_links: "error" },
			types: { Module: { description: "profile", fields: { kind: { description: "k", values: { a: "A" } } } } },
			extensions: {},
		};
		const file: OkfitConfig = {
			concepts: { required: ["title"] },
			lint: { missing_index: "off" },
			types: { Module: { fields: { kind: { description: "k", values: { b: "B" } } } } },
			extensions: { foo: 1 },
		};
		const merged = OkfitConfig.merge(OkfitConfig.merge(OkfitConfig.DEFAULTS, profile), file);
		assert.deepStrictEqual(merged.concepts, { required: ["title"], tags: { required: [] } });
		assert.deepStrictEqual(
			[merged.lint!.broken_links, merged.lint!.missing_index, merged.lint!.unknown_type],
			["error", "off", "error"],
		);
		assert.strictEqual(merged.types!.Module!.description, "profile");
		assert.deepStrictEqual(merged.types!.Module!.fields!.kind!.values, { a: "A", b: "B" });
		assert.deepStrictEqual(merged.extensions, { foo: 1 });
		assert.strictEqual(merged.bundle!.path, "okf");
		assert.deepStrictEqual(OkfitConfig.DEFAULTS.concepts, { required: [], tags: { required: [] } });
		assert.deepStrictEqual(profile.concepts, { required: ["title", "description"] });
	});
	it("merge: replaces Duration values wholesale and keeps __proto__ as an own key, never a prototype", () => {
		const override = JSON.parse('{"lifecycle":{},"__proto__":{"polluted":true},"extensions":{}}');
		override.lifecycle.default_stale_after = Duration.days(7);
		const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, override as OkfitConfig);
		same(merged.lifecycle!.default_stale_after!, Duration.days(7));
		assert.isFalse("polluted" in merged);
		assert.strictEqual(Object.getPrototypeOf(merged), Object.prototype);
		assert.deepStrictEqual(Object.getOwnPropertyDescriptor(merged, "__proto__")?.value, { polluted: true });
		assert.isUndefined(({} as Record<string, unknown>).polluted);
	});
	it("keeps an unknown top-level key named like a prototype key, so the unknown-key warning sees it", () => {
		const own = (key: string, value: unknown) => {
			const extensions: Record<string, unknown> = {};
			Object.defineProperty(extensions, key, { value, enumerable: true, configurable: true, writable: true });
			return { extensions } as unknown as OkfitConfig;
		};
		for (const key of ["constructor", "prototype", "__proto__"]) {
			const fromOverride = OkfitConfig.merge(OkfitConfig.DEFAULTS, own(key, { y: 1 }));
			assert.deepStrictEqual(Object.keys(fromOverride.extensions), [key], key);
			assert.deepStrictEqual(Object.getOwnPropertyDescriptor(fromOverride.extensions, key)?.value, { y: 1 });
			const fromBase = OkfitConfig.merge(own(key, { y: 2 }), { extensions: {} } as OkfitConfig);
			assert.deepStrictEqual(Object.keys(fromBase.extensions), [key], key);
			assert.strictEqual(Object.getPrototypeOf(fromBase.extensions), Object.prototype, "no prototype was changed");
		}
		// a partial overlay with no `extensions` at all merges as it did
		assert.isDefined(OkfitConfig.merge(OkfitConfig.DEFAULTS, {} as OkfitConfig));
		assert.isDefined(OkfitConfig.merge({} as OkfitConfig, {} as OkfitConfig));
		// control: an ordinary unknown key was never in danger
		assert.deepStrictEqual(Object.keys(OkfitConfig.merge(OkfitConfig.DEFAULTS, own("extra_section", 1)).extensions), [
			"extra_section",
		]);
	});
	it("severityFor maps levels, applies D-34 defaults, and turns unknown-type off without types", () => {
		const d = OkfitConfig.DEFAULTS;
		assert.strictEqual(OkfitConfig.severityFor(d, "broken-links"), "warning");
		assert.strictEqual(OkfitConfig.severityFor(d, "family-invalid"), "error");
		assert.strictEqual(OkfitConfig.severityFor(d, "legacy-timestamp"), "info");
		assert.strictEqual(OkfitConfig.severityFor(d, "config-unknown-key"), "warning");
		assert.strictEqual(OkfitConfig.severityFor(d, "generated-at-drift"), "warning");
		assert.strictEqual(
			OkfitConfig.severityFor({ lint: { generated_at_drift: "error" }, extensions: {} }, "generated-at-drift"),
			"error",
		);
		assert.strictEqual(OkfitConfig.severityFor({ extensions: {} }, "broken-links"), "warning");
		assert.strictEqual(
			OkfitConfig.severityFor({ lint: { broken_links: "off" }, extensions: {} }, "broken-links"),
			"off",
		);
		assert.strictEqual(OkfitConfig.severityFor({ lint: { stale: "error" }, extensions: {} }, "stale"), "error");
		assert.strictEqual(OkfitConfig.severityFor(d, "unknown-type"), "off");
		assert.strictEqual(
			OkfitConfig.severityFor({ lint: { unknown_type: "warn" }, extensions: {} }, "unknown-type"),
			"off",
		);
		const typed: OkfitConfig = { types: { Module: {} }, extensions: {} };
		assert.strictEqual(OkfitConfig.severityFor(typed, "unknown-type"), "error");
		assert.strictEqual(
			OkfitConfig.severityFor({ ...typed, lint: { unknown_type: "warn" } }, "unknown-type"),
			"warning",
		);
	});

	it("defaults the docs-surface lint", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "surface-unmatched"), "warning");
	});

	it("resource-changed defaults to info: a signal beside drift, not drift", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "resource-changed"), "info");
	});

	it("verified-drift defaults to warning", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "verified-drift"), "warning");
	});

	it("actor-email and verified-actor-unknown default to warning", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "actor-email"), "warning");
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "verified-actor-unknown"), "warning");
	});
	it("actors.humans accepts globs", () => {
		const config = Schema.decodeUnknownSync(OkfitConfig)({ actors: { humans: ["human:spencer", "human:team-*"] } });
		assert.deepStrictEqual<ReadonlyArray<string> | undefined>(config.actors?.humans, ["human:spencer", "human:team-*"]);
	});
});

describe("[bundle] non_concepts glob strictness (#485)", () => {
	const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
	const decodeIssues = (glob: string) => {
		const result = Schema.decodeUnknownResult(OkfitConfig)({ bundle: { non_concepts: [glob] } });
		assert.isTrue(result._tag === "Failure", `expected ${JSON.stringify(glob)} to be rejected`);
		return result._tag === "Failure" ? formatIssues(result.failure.issue).issues : [];
	};
	const globsOf = (...globs: string[]) => decodeConfig({ bundle: { non_concepts: globs } }).bundle?.non_concepts;

	it("[a- is rejected", () => {
		const [issue] = decodeIssues("[a-");
		assert.deepStrictEqual(issue?.path, ["bundle", "non_concepts", 0]);
		assert.strictEqual(
			issue?.message,
			'Expected a valid glob pattern, got "[a-": "[" opens a character class that never closes; to match a literal bracket write \'\\[\' in single quotes or "\\\\[" in double quotes',
		);
	});
	it("{x is rejected", () => {
		const [issue] = decodeIssues("{x");
		assert.deepStrictEqual(issue?.path, ["bundle", "non_concepts", 0]);
		assert.strictEqual(
			issue?.message,
			'Expected a valid glob pattern, got "{x": "{" opens a brace group that never closes; to match a literal brace write \'\\{\' in single quotes or "\\\\{" in double quotes',
		);
	});
	it("a nested group missing its outer close is rejected", () => {
		assert.lengthOf(decodeIssues("{a,{b,c}"), 1);
	});
	it("a/[ab]/*.md and **/{README,AGENTS}.md decode", () => {
		assert.deepStrictEqual(globsOf("a/[ab]/*.md", "**/{README,AGENTS}.md"), ["a/[ab]/*.md", "**/{README,AGENTS}.md"]);
	});
	it("a nested {a,{b,c}} decodes", () => {
		assert.deepStrictEqual(globsOf("{a,{b,c}}"), ["{a,{b,c}}"]);
	});
	it("an escaped \\[ decodes", () => {
		assert.deepStrictEqual(globsOf("\\[a-", "\\{x"), ["\\[a-", "\\{x"]);
	});
	it("a ] or } with no opener decodes", () => {
		assert.deepStrictEqual(globsOf("a]b", "a}b"), ["a]b", "a}b"]);
	});
	it("a [ inside a closed class, [[], decodes", () => {
		assert.deepStrictEqual(globsOf("[[]"), ["[[]"]);
	});
	it("a { inside a closed class, [{], decodes", () => {
		assert.deepStrictEqual(globsOf("[{]"), ["[{]"]);
	});
	it("a ] first in a class is a member: []a] decodes, [] and []a do not", () => {
		assert.deepStrictEqual(globsOf("[]a]"), ["[]a]"]);
		assert.lengthOf(decodeIssues("[]"), 1);
		assert.lengthOf(decodeIssues("[]a"), 1);
	});
	it("a leading ! or ^ is not a class member: [!]a] and [^]] decode, [!] and [^] do not", () => {
		assert.deepStrictEqual(globsOf("[!]a]", "[^]]"), ["[!]a]", "[^]]"]);
		assert.lengthOf(decodeIssues("[!]"), 1);
		assert.lengthOf(decodeIssues("[^]"), 1);
	});
	it("a POSIX [:name:] inside a class is one unit: [[:alpha:]] decodes, [[:alpha:] does not", () => {
		assert.deepStrictEqual(globsOf("[[:alpha:]]"), ["[[:alpha:]]"]);
		assert.lengthOf(decodeIssues("[[:alpha:]"), 1);
	});
	it("an escaped backslash does not escape the bracket after it: \\\\[ is rejected", () => {
		assert.lengthOf(decodeIssues("\\\\["), 1);
	});
	it("a trailing backslash compiles, so it decodes", () => {
		assert.deepStrictEqual(globsOf("a\\"), ["a\\"]);
	});
});

describe("multi-bundle config keys", () => {
	const consumerToml = `
[bundle]
path = "okf"
profile = "software-project"

[checkouts.shared]
repo = "savvy-web/okf-sandbox"
path = "bundles/shared"
kind = "submodule"
bundles = ["patterns", "kit"]
access = "read-write"
purpose = "Patterns shared across repositories."

[checkouts.company]
repo = "savvy-web/company"
path = ".repos/company"
kind = "submodule"
access = "read"
`;
	const rootToml = `
[contribute]
flow = "pull-request"
branch = "okf/{topic}"
merge = "auto-squash"
signed = true
needs_approval = [".github/**", "**/okfit.toml"]

[bundle_set]
discover = ["*/okfit.toml"]
`;

	it.effect("takes read, and nothing else, as [bundle] access", () =>
		Effect.gen(function* () {
			assert.strictEqual(decodeConfig(yield* Toml.parse('[bundle]\naccess = "read"\n')).bundle?.access, "read");
			assert.isUndefined(decodeConfig(yield* Toml.parse('[bundle]\npath = "okf"\n')).bundle?.access);
			for (const value of ['"read-write"', '"none"', "true"]) {
				const document = yield* Toml.parse(`[bundle]\naccess = ${value}\n`);
				assert.throws(() => decodeConfig(document), /"read"/);
			}
		}),
	);

	it.effect("decodes the spec's consumer example", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse(consumerToml));
			assert.deepStrictEqual(config.bundle, { path: "okf", profile: "software-project" });
			assert.deepStrictEqual(config.checkouts?.shared?.bundles, ["patterns", "kit"]);
			assert.strictEqual(config.checkouts?.shared?.access, "read-write");
			assert.strictEqual(config.checkouts?.shared?.kind, "submodule");
			assert.strictEqual(config.checkouts?.shared?.purpose, "Patterns shared across repositories.");
			assert.strictEqual(config.checkouts?.company?.access, "read");
			assert.strictEqual(config.checkouts?.company?.bundles, undefined);
			assert.deepStrictEqual(Object.keys(config.checkouts ?? {}), ["shared", "company"]);
		}),
	);

	it.effect("decodes a bundle's own references, a name, bundles and a repo", () =>
		Effect.gen(function* () {
			const config = decodeConfig(
				yield* Toml.parse(`
repo = "https://github.com/savvy-web/okf-sandbox.git"

[bundle]
path = "."
name = "patterns"

[bundles.extra]
path = "../extra"
access = "read"

[references.company]
repo = "savvy-web/company"

[references.kit]
repo = "savvy-web/okf-sandbox"
path = "kit"
`),
			);
			assert.strictEqual(config.repo, "https://github.com/savvy-web/okf-sandbox.git");
			assert.strictEqual(config.bundle?.name, "patterns");
			assert.deepStrictEqual(config.bundles, { extra: { path: "../extra", access: "read" } });
			assert.deepStrictEqual(config.references, {
				company: { repo: "savvy-web/company" },
				kit: { repo: "savvy-web/okf-sandbox", path: "kit" },
			});
		}),
	);

	it.effect("decodes a knowledge repository root config", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse(rootToml));
			assert.deepStrictEqual(config.contribute, {
				flow: "pull-request",
				branch: "okf/{topic}",
				merge: "auto-squash",
				signed: true,
				needs_approval: [".github/**", "**/okfit.toml"],
			});
			assert.deepStrictEqual(config.bundle_set, { discover: ["*/okfit.toml"] });
			assert.strictEqual(config.bundle, undefined);
		}),
	);

	it("rejects a reference named for a real scheme, naming it", () => {
		assert.throws(() => decodeConfig({ references: { http: { repo: "a/b" } } }), /http/);
		assert.throws(() => decodeConfig({ references: { Company: { repo: "a/b" } } }), /Company/);
		assert.throws(() => decodeConfig({ references: { c: { repo: "a/b" } } }));
		assert.deepStrictEqual(decodeConfig({ references: { company: { repo: "a/b" } } }).references, {
			company: { repo: "a/b" },
		});
	});

	it("rejects control characters in every path key, and accepts ordinary paths", () => {
		const bad = ["a\nb", "a\rb", "a\u001bb", "a\u0000b", "a\u007fb", "a\u0085b", "a\u009fb", "a\u2028b", "a\u2029b"];
		const keys: ReadonlyArray<readonly [string, (path: string) => unknown]> = [
			["[bundle] path", (path) => ({ bundle: { path } })],
			["[bundles.<n>] path", (path) => ({ bundles: { kit: { path } } })],
			["[checkouts.<n>] path", (path) => ({ checkouts: { kit: { repo: "a/b", path } } })],
			["[references.<n>] path", (path) => ({ references: { kit: { repo: "a/b", path } } })],
		];
		for (const [label, build] of keys) {
			for (const path of bad) {
				assert.throws(() => decodeConfig(build(path)), /control character/, `${label} ${JSON.stringify(path)}`);
			}
			// control: an ordinary path, one with a space, and one with non-ASCII text still decode
			for (const path of ["okf", "my notes/okf", "caf\u00e9/\u4e2d", ".repos/company"]) {
				assert.doesNotThrow(() => decodeConfig(build(path)), `${label} ${JSON.stringify(path)}`);
			}
		}
	});

	it("rejects a reference path that is not a relative directory inside the repository, naming it", () => {
		for (const path of ["../x", "/abs", "/", "a/../b", "a/./b", ".", "..", "a\\b", "C:/x", "c:x", "a\u0000b", "  "]) {
			assert.throws(
				() => decodeConfig({ references: { kit: { repo: "a/b", path } } }),
				/relative directory inside the repository/,
				JSON.stringify(path),
			);
		}
		for (const path of ["kit", "packages/api", "a.b/c-d", ".hidden/x"]) {
			assert.strictEqual(decodeConfig({ references: { kit: { repo: "a/b", path } } }).references?.kit?.path, path);
		}
		// path stays optional
		assert.deepStrictEqual(decodeConfig({ references: { kit: { repo: "a/b" } } }).references, { kit: { repo: "a/b" } });
	});

	it("applies the name pattern to bundle and checkout names too", () => {
		assert.throws(() => decodeConfig({ bundles: { Bad_Name: { path: "x" } } }), /Bad_Name/);
		assert.throws(() => decodeConfig({ checkouts: { git: { repo: "a/b", path: "x" } } }), /git/);
		assert.throws(() => decodeConfig({ bundle: { name: "Not Valid" } }), /name/);
		assert.strictEqual(decodeConfig({ bundle: { name: "patterns" } }).bundle?.name, "patterns");
	});

	it("rejects a bundle, checkout or reference name that holds a control, bidi or TAG character, anywhere in it (#581)", () => {
		// The MCP server returns a declared bundle's name as it stands: this is why it needs no cleaning. Every character of
		// the hidden classes (C0 and C1 controls, the line and paragraph separators, bidi controls, the TAG block) goes in
		// the first, a middle and the last position of each of the five places a name is written.
		const cp = (code: number): string => String.fromCodePoint(code);
		const range = (from: number, to: number): ReadonlyArray<string> =>
			Array.from({ length: to - from + 1 }, (_, index) => cp(from + index));
		const hostile = [
			...range(0x00, 0x1f),
			...range(0x7f, 0x9f),
			...range(0x2028, 0x2029),
			cp(0x61c),
			...range(0x200e, 0x200f),
			...range(0x202a, 0x202e),
			...range(0x2066, 0x2069),
			...range(0xe0000, 0xe007f),
		];
		const places: ReadonlyArray<readonly [string, (name: string) => unknown]> = [
			['["bundles"]', (name) => decodeConfig({ bundles: { [name]: { path: "x" } } })],
			['["checkouts"]', (name) => decodeConfig({ checkouts: { [name]: { repo: "a/b", path: "x" } } })],
			['["bundle"]["name"]', (name) => decodeConfig({ bundle: { name } })],
			['["references"]', (name) => decodeConfig({ references: { [name]: { repo: "a/b" } } })],
			// the fifth: a name a checkout lists in its `bundles` (a `ReferenceName`), which the message reaches by index
			[
				'["kit"]["bundles"][0]',
				(name) => decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x", bundles: [name] } } }),
			],
		];
		// What the schema says when the name rule is what refused: its own pattern, then where.
		const rule = `Expected a string matching the RegExp ${Reference.NAME_PATTERN.source}`;
		const refusal = (decode: (name: string) => unknown, name: string): string => {
			try {
				decode(name);
			} catch (error) {
				return String(error);
			}
			return "";
		};
		for (const [where, decode] of places) {
			// control: an ordinary name decodes in this place, so a refusal below is the hidden character's
			assert.doesNotThrow(() => decode("okf"), undefined, undefined, where);
			for (const char of hostile) {
				for (const name of [`${char}okf`, `o${char}kf`, `okf${char}`]) {
					const label = `${where} ${JSON.stringify(name)}`;
					// the name rule itself refuses it, so the refusal below is that rule's and no other
					assert.isFalse(Reference.NAME_PATTERN.test(name), label);
					const message = refusal(decode, name);
					assert.include(message, rule, label);
					assert.include(message, where, label);
				}
			}
		}
	});

	it("rejects access outside read and read-write", () => {
		assert.throws(() => decodeConfig({ bundles: { kit: { path: "x", access: "write" } } }), /access/);
		assert.throws(() => decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x", access: "rw" } } }), /access/);
		assert.strictEqual(Schema.decodeUnknownSync(Access)("read"), "read");
		assert.strictEqual(Schema.decodeUnknownSync(Access)("read-write"), "read-write");
	});

	it("a repo that does not normalise lists every accepted form and the dotted-owner rule", () => {
		assert.throws(
			() => decodeConfig({ repo: "my.group/proj" }),
			/"owner\/name" \(GitHub\), "host\/owner\/name", or an https, ssh or scp URL.*an owner containing a dot needs its host, as in gitlab\.com\/my\.group\/proj/,
		);
		assert.strictEqual(decodeConfig({ repo: "gitlab.com/my.group/proj" }).repo, "gitlab.com/my.group/proj");
	});

	it("accepts valid checkout branch names and refuses each rule's violation, naming the rule", () => {
		const branch = (value: string) => decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x", branch: value } } });
		for (const ok of ["main", "release/1.x", "feature/a-b_c", "@", "HEAD/x", "head", "a\u00a0b"]) {
			assert.strictEqual(branch(ok).checkouts?.kit?.branch, ok);
		}
		const refused: ReadonlyArray<readonly [string, RegExp]> = [
			["", /is empty/],
			["a b", /space or an ASCII control character/],
			["a\u0001b", /ASCII control character/],
			["a..b", /\.\./],
			["-x", /starts with `-`/],
			["a~b", /one of `~ \^ : \? \* \[ \\`/],
			["a^b", /one of `~ \^ : \? \* \[ \\`/],
			["a:b", /one of `~ \^ : \? \* \[ \\`/],
			["a?b", /one of `~ \^ : \? \* \[ \\`/],
			["a*b", /one of `~ \^ : \? \* \[ \\`/],
			["a[b", /one of `~ \^ : \? \* \[ \\`/],
			["a\\b", /one of `~ \^ : \? \* \[ \\`/],
			["/a", /empty/],
			["a/", /empty/],
			["a//b", /empty/],
			[".a", /starting with `\.`/],
			["a/.b", /starting with `\.`/],
			["a/.b/c", /starting with `\.`/],
			["a.", /ends with `\.`/],
			["a.lock", /\.lock/],
			["a.lock/b", /\.lock/],
			["a\u007fb", /control/],
			["a@{b", /@\{/],
			["HEAD", /is `HEAD`/],
		];
		for (const [value, message] of refused) {
			assert.throws(() => branch(value), message, `branch ${JSON.stringify(value)}`);
		}
		assert.strictEqual(
			decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x" } } }).checkouts?.kit?.branch,
			undefined,
		);
	});

	it("accepts a checkout url that is any address git takes and refuses the unsafe ones, each with its own message", () => {
		const url = (value: string) => decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x", url: value } } });
		for (const ok of [
			"git@github.com:owner/name.git",
			"ssh://git@ghe.example.com/o/n.git",
			"https://mirror.example.com/o/n.git",
			"file:///srv/repos/n.git",
			"/srv/repos/n.git",
			"../sibling.git",
			"owner/name",
			"persistent::https://h/o/n",
		]) {
			assert.strictEqual(url(ok).checkouts?.kit?.url, ok);
		}
		const refused: ReadonlyArray<readonly [string, RegExp]> = [
			["", /is empty/],
			["https://h/o\u0001n", /control character/],
			["https://h/o\nn", /control character/],
			["-oProxyCommand=x", /starts with "-"/],
			["ext::sh -c x", /ext::/],
			["EXT::sh -c x", /ext::/],
			["fd::3", /fd::/],
			["Fd::3", /fd::/],
		];
		for (const [value, message] of refused) {
			assert.throws(() => url(value), message, `url ${JSON.stringify(value)}`);
		}
		assert.strictEqual(decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x" } } }).checkouts?.kit?.url, undefined);
	});

	it("rejects an unknown checkout kind, contribute flow and merge", () => {
		assert.throws(() => decodeConfig({ checkouts: { kit: { repo: "a/b", path: "x", kind: "worktree" } } }), /kind/);
		assert.throws(() => decodeConfig({ contribute: { flow: "fork" } }), /flow/);
		assert.throws(() => decodeConfig({ contribute: { merge: "rebase" } }), /merge/);
	});

	it("decodes [submit] sign = true", () => {
		assert.deepStrictEqual(decodeConfig({ submit: { sign: true } }).submit, { sign: true });
		assert.deepStrictEqual(decodeConfig({ submit: {} }).submit, {});
	});

	it('rejects [submit] sign = "yes"', () => {
		assert.throws(() => decodeConfig({ submit: { sign: "yes" } }), /sign/);
	});

	it("decodes [settle] sign_in_background = false and leaves it absent by default", () => {
		assert.deepStrictEqual(decodeConfig({ settle: { sign_in_background: false } }).settle, {
			sign_in_background: false,
		});
		assert.deepStrictEqual(decodeConfig({ settle: {} }).settle, {});
		// absent means true: the table is not in the defaults, so a reader treats undefined as true
		assert.isUndefined(OkfitConfig.DEFAULTS.settle);
		assert.isUndefined(decodeConfig({}).settle);
	});

	it('rejects [settle] sign_in_background = "no"', () => {
		assert.throws(() => decodeConfig({ settle: { sign_in_background: "no" } }), /sign_in_background/);
	});

	it("rejects a repo that does not normalise, at the top level, in a checkout and in a reference", () => {
		assert.throws(() => decodeConfig({ repo: "not a repo" }), /not a repo/);
		assert.throws(() => decodeConfig({ checkouts: { kit: { repo: "nonsense", path: "x" } } }), /nonsense/);
		assert.throws(() => decodeConfig({ references: { kit: { repo: "???" } } }), /\?\?\?/);
		assert.strictEqual(decodeConfig({ repo: "savvy-web/okf-sandbox" }).repo, "savvy-web/okf-sandbox");
	});

	it("requires path on a checkout and a bundle, and repo on a checkout and a reference", () => {
		assert.throws(() => decodeConfig({ checkouts: { kit: { repo: "a/b" } } }), /path/);
		assert.throws(() => decodeConfig({ checkouts: { kit: { path: "x" } } }), /repo/);
		assert.throws(() => decodeConfig({ bundles: { kit: {} } }), /path/);
		assert.throws(() => decodeConfig({ references: { kit: {} } }), /repo/);
		assert.throws(() => decodeConfig({ bundle_set: {} }), /discover/);
	});

	it.effect("none of the new keys land in extensions (so none produce config-unknown-key)", () =>
		Effect.gen(function* () {
			const config = decodeConfig({
				...(yield* Toml.parse(consumerToml) as Effect.Effect<Record<string, unknown>>),
				...(yield* Toml.parse(rootToml) as Effect.Effect<Record<string, unknown>>),
				repo: "savvy-web/x",
				bundles: { extra: { path: "e" } },
				references: { company: { repo: "a/b" } },
			});
			assert.deepStrictEqual(config.extensions, {});
			for (const key of ["repo", "bundles", "bundle_set", "checkouts", "references", "contribute"]) {
				assert.isTrue(key in config, key);
			}
			assert.deepStrictEqual(Object.keys(encodeConfig(config)).sort(), [
				"bundle",
				"bundle_set",
				"bundles",
				"checkouts",
				"contribute",
				"references",
				"repo",
			]);
		}),
	);

	it.effect("an existing config decodes to the same value as before", () =>
		Effect.gen(function* () {
			const existing = `
[bundle]
path = "okf"
profile = "software-project"

[actors]
agent = "okfit/claude-code"
humans = ["human:spencer"]

[lint]
# A new concept-holding directory with no index.md must fail CI, not warn.
missing_index = "error"
`;
			const config = decodeConfig(yield* Toml.parse(existing));
			assert.deepStrictEqual<unknown>(config, {
				bundle: { path: "okf", profile: "software-project" },
				actors: { agent: "okfit/claude-code", humans: ["human:spencer"] },
				lint: { missing_index: "error" },
				extensions: {},
			});
		}),
	);
	it("the new lint codes have the stated default severities", () => {
		const expected = {
			"reference-not-mounted": "info",
			"reference-missing": "warning",
			"reference-undeclared": "warning",
			"reference-local-only": "info",
			"config-misplaced-key": "warning",
			"config-local-tracked": "warning",
			"private-concept-named": "warning",
			"checkout-unsettled": "warning",
			"bundle-config-invalid": "error",
			"profile-unloadable": "error",
			"profile-contract-unsupported": "error",
			"profile-code-skipped": "info",
			"plugin-unloadable": "error",
			"plugin-contract-unsupported": "error",
			"plugin-not-loaded": "info",
			"plugin-definition-clash": "warning",
		} as const;
		for (const [code, severity] of Object.entries(expected)) {
			assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, code as LintCode), severity, code);
			assert.isTrue(LintCodeSchema.literals.includes(code as LintCode), code);
		}
		assert.strictEqual(
			OkfitConfig.severityFor({ lint: { reference_missing: "error" }, extensions: {} }, "reference-missing"),
			"error",
		);
	});

	it("merge: bundles and checkouts merge by key; a checkout's bundles array is replaced", () => {
		const base = decodeConfig({
			bundles: { a1: { path: "a" } },
			checkouts: { shared: { repo: "o/r", path: "p", bundles: ["xx", "yy"], access: "read-write" } },
		});
		const over = decodeConfig({
			bundles: { b1: { path: "b" } },
			checkouts: { shared: { repo: "o/r", path: "p", bundles: ["zz"] }, other: { repo: "o/s", path: "q" } },
		});
		const merged = OkfitConfig.merge(base, over);
		assert.deepStrictEqual(Object.keys(merged.bundles ?? {}).sort(), ["a1", "b1"]);
		assert.deepStrictEqual(merged.checkouts?.shared?.bundles, ["zz"]);
		assert.strictEqual(merged.checkouts?.shared?.access, "read-write");
		assert.deepStrictEqual(Object.keys(merged.checkouts ?? {}).sort(), ["other", "shared"]);
	});
});
