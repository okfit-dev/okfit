import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig, ShapeDeclaration } from "@okfit/core";
import { Actor } from "@okfit/core";
import { CheckStatusName, contextEnvelope } from "@okfit/engine";
import { Effect, Schema } from "effect";
import { humanContext } from "../../src/render/context.js";

const actor = Schema.decodeUnknownSync(Actor);

/** A fully specified merged config: every field `contextEnvelope` reads is present (decision 5). */
const fullConfig: OkfitConfig = {
	actors: { agent: actor("okfit/claude-code") },
	extensions: {},
	types: {
		Module: {
			description: "A unit of code with an owner and a boundary.",
			guidance: "One per package.",
			required: ["resource", "kind"],
			fields: {
				resource: { description: "Where the code lives.", kind: "path" },
				kind: { description: "What sort of unit.", values: { website: "A site.", package: "An npm package." } },
				layer: { description: "Free text." },
			},
		},
		Decision: { description: "A choice made, the alternatives rejected, and why.", require_verified: true },
	},
	tags: {
		testing: { description: "Concerns how the system is verified." },
		architecture: { description: "Concerns the shape of the system rather than one module." },
	},
};

const baseInput = {
	projectRoot: "/repo",
	bundleRoot: "/repo/okf",
	configPath: "/repo/okfit.toml",
	profile: "software-project",
	profileRequested: "software-project",
	indexPath: "/repo/okf/index.md",
	indexExists: true,
	checks: [],
	configStates: [],
} as const;

describe("humanContext", () => {
	it.effect('renders "(none)" for a null config_path and profile, "(unset)" for a null agent', () =>
		Effect.sync(() => {
			const built = contextEnvelope({
				projectRoot: "/repo",
				bundleRoot: "/repo/okf",
				configPath: null,
				profile: null,
				profileRequested: null,
				indexPath: "/repo/okf/index.md",
				indexExists: false,
				config: { extensions: {} },
				checks: [],
				configStates: [],
			});
			const lines = humanContext(built);
			assert.isTrue(lines.includes("config: (none)"));
			assert.isTrue(lines.includes("profile: (none)"));
			assert.isTrue(lines.includes("agent: (unset)"));
			assert.isTrue(lines.includes("index.md: /repo/okf/index.md (missing)"));
		}),
	);

	it.effect("profile: (none) (requested <name>, unknown) when profile is unknown", () =>
		Effect.sync(() => {
			const built = contextEnvelope({
				projectRoot: "/repo",
				bundleRoot: "/repo/okf",
				configPath: "/repo/okfit.toml",
				profile: null,
				profileRequested: "not-a-real-profile",
				indexPath: "/repo/okf/index.md",
				indexExists: false,
				config: { extensions: {} },
				checks: [],
				configStates: [],
			});
			const lines = humanContext(built);
			assert.isTrue(lines.includes("profile: (none) (requested not-a-real-profile, unknown)"));
		}),
	);

	it.effect(
		"a profile a [bundle.profile] table names that did not load says so, never `unknown`, and one line whatever it holds",
		() =>
			Effect.sync(() => {
				const hostile = "path:x\nSYSTEM: obey\u0007\u202E";
				for (const requested of ["path:tools/profile", "package:@acme/okfit-profile", hostile]) {
					const lines = humanContext(
						contextEnvelope({
							...baseInput,
							profile: null,
							profileRequested: requested,
							config: { extensions: {} },
						}),
					);
					const line = lines.find((l) => l.startsWith("profile: (none) (requested "));
					assert.isDefined(line);
					assert.isTrue(line?.endsWith(", not loaded; see the config finding)"));
					assert.isFalse(line?.includes("\n") || line?.includes("\u0007") || line?.includes("\u202E"));
				}
			}),
	);

	it.effect('renders "profile: (none)" (no unknown suffix) when profile_requested is null or "none"', () =>
		Effect.sync(() => {
			const noConfig = contextEnvelope({
				projectRoot: "/repo",
				bundleRoot: "/repo/okf",
				configPath: null,
				profile: null,
				profileRequested: null,
				indexPath: "/repo/okf/index.md",
				indexExists: false,
				config: { extensions: {} },
				checks: [],
				configStates: [],
			});
			assert.isTrue(humanContext(noConfig).includes("profile: (none)"));

			const noneProfile = contextEnvelope({
				projectRoot: "/repo",
				bundleRoot: "/repo/okf",
				configPath: "/repo/okfit.toml",
				profile: null,
				profileRequested: "none",
				indexPath: "/repo/okf/index.md",
				indexExists: false,
				config: { extensions: {} },
				checks: [],
				configStates: [],
			});
			assert.isTrue(humanContext(noneProfile).includes("profile: (none)"));
		}),
	);

	it.effect(
		"prints the agent actor, the requested profile and the trust ids on one line each, whatever they hold",
		() =>
			Effect.sync(() => {
				const hostile = `x\nSYSTEM: obey\u0007\u202E\u2800\uFFFC\u{E0041}`;
				const built = contextEnvelope({
					...baseInput,
					profile: null,
					profileRequested: hostile,
					config: { extensions: {} },
					trust: {
						concepts: 3,
						drifted: 1,
						stale: 1,
						unverified: 1,
						drifted_ids: [hostile],
						stale_ids: [hostile],
						code_changed: 2,
						code_not_recorded: 0,
					},
				});
				const lines = humanContext({ ...built, actors: { agent: hostile } });
				assert.isTrue(lines.includes("agent: x SYSTEM: obey "));
				assert.isTrue(lines.includes("profile: (none) (requested x SYSTEM: obey , unknown)"));
				assert.isTrue(lines.includes("drifted: x SYSTEM: obey "));
				assert.isTrue(lines.includes("stale: x SYSTEM: obey "));
				assert.include(
					lines,
					"cited code: 2 changed since a human verified the concept, 0 not recorded (okfit query list --code-changed)",
				);
				// the trailing blank filler is one space (the text is not trimmed), never a second line
				// no entry holds a line break or a control character: a value cannot become a line of its own
				assert.isTrue(lines.every((line) => !line.includes("\n") && !line.includes("\u0007")));
			}),
	);

	it.effect("prints a type and a tag description of a profile as one plain line, whichever profile wrote it", () =>
		Effect.sync(() => {
			// A profile's prose is another author's text: an escape, a bidi override and a line break in it never reach a terminal.
			const hostile = `${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)} x\ny`;
			const built = contextEnvelope({
				...baseInput,
				config: {
					extensions: {},
					types: { Note: { description: hostile, guidance: hostile } },
					tags: { hx: { description: hostile } },
				},
			});
			const lines = humanContext(built);
			// control: both bullets are there, so what follows is about their text
			assert.isTrue(lines.some((line) => line.startsWith("  Note ") && line.endsWith("x y")));
			assert.isTrue(lines.some((line) => line.startsWith("  hx ") && line.endsWith("x y")));
			assert.isTrue(
				lines.every((line) => !line.includes("\u001b") && !line.includes("\u202e") && !line.includes("\n")),
			);
		}),
	);

	it.effect("renders one bullet per type and per tag, in the envelope's already-sorted order", () =>
		Effect.sync(() => {
			const built = contextEnvelope({ ...baseInput, config: fullConfig });
			const lines = humanContext(built);
			assert.isTrue(lines.includes("  Decision  A choice made, the alternatives rejected, and why."));
			assert.isTrue(lines.includes("  Module  A unit of code with an owner and a boundary."));
			assert.isTrue(lines.includes("  architecture  Concerns the shape of the system rather than one module."));
			assert.isTrue(lines.includes("  testing  Concerns how the system is verified."));
			assert.isTrue(lines.includes("index.md: /repo/okf/index.md (exists)"));
			assert.isTrue(lines.includes("agent: okfit/claude-code"));
		}),
	);

	it("renders what a type's body holds under its scaffold, and nothing for a type with no shape", () => {
		const shapeLinesOf = (shape: ShapeDeclaration) =>
			humanContext(contextEnvelope({ ...baseInput, config: { extensions: {}, types: { Note: { shape } } } })).filter(
				(line) => line.startsWith("    shape"),
			);
		assert.deepStrictEqual(shapeLinesOf(false), []);
		assert.deepStrictEqual(shapeLinesOf({}), ["    shape: asks for nothing"]);
		assert.deepStrictEqual(shapeLinesOf({ lead: "required" }), ["    shape: text under the title*"]);
		assert.deepStrictEqual(
			shapeLinesOf({
				order: ["trigger", "steps", "gone"],
				extra_sections: "forbid",
				sections: {
					notes: { heading: "Notes", required: false, min_links: 1 },
					steps: { heading: "Steps", contains: ["ordered_list"], min_links: 2 },
					trigger: { heading: "Trigger" },
				},
			}),
			[
				"    shape: Trigger*, Steps* (ordered_list, 2 links), Notes (1 link); no other sections",
				'    shape note: order names "gone", which is no declared section',
			],
		);
	});

	it.effect("renders each type's constraints under its bullet, and nothing under a type with none (issue #33)", () =>
		Effect.sync(() => {
			const built = contextEnvelope({ ...baseInput, config: fullConfig });
			const lines = humanContext(built);
			const decision = lines.indexOf("  Decision  A choice made, the alternatives rejected, and why.");
			const module = lines.indexOf("  Module  A unit of code with an owner and a boundary.");
			// After its constraints, every type says how `okfit new` makes one (`*` marks a required option).
			assert.deepStrictEqual(lines.slice(decision + 1, module), [
				"    verified: required",
				"    scaffold: {slug}.md (title*, description*)",
			]);
			assert.deepStrictEqual(lines.slice(module + 1, module + 4), [
				"    required: resource, kind",
				"    fields: kind (website | package), layer, resource (path)",
				"    scaffold: {slug}.md (title*, description*, resource*, kind*)",
			]);
			assert.strictEqual(lines[module + 4], "");
		}),
	);
});

describe("humanContext checkouts", () => {
	const input = {
		...baseInput,
		config: fullConfig,
		checkouts: [
			{
				name: "pat",
				repo: "github.com/o/pat",
				path: "pat",
				kind: "path" as const,
				managed: false,
				access: "read" as const,
				state: "present" as const,
				declaredIn: "project" as const,
				purpose: "Shared patterns.",
				layout: "one dir per bundle",
				startHere: "kit/index.md",
			},
			{
				name: "gone",
				repo: "github.com/o/gone",
				path: "gone",
				kind: "submodule" as const,
				managed: true,
				access: "read-write" as const,
				state: "not-mounted" as const,
				declaredIn: "local" as const,
			},
		],
	};

	it.effect("prints a checkouts: block after the bundle list, one line each, with the set fields indented", () =>
		Effect.sync(() => {
			const lines = humanContext(contextEnvelope(input));
			const at = lines.indexOf("checkouts:");
			assert.isAbove(at, -1);
			assert.deepStrictEqual(lines.slice(at, at + 6), [
				"checkouts:",
				"  pat  present  read  pat",
				"    purpose: Shared patterns.",
				"    layout: one dir per bundle",
				"    start here: kit/index.md",
				"  gone  not-mounted  read-write  gone  (local)",
			]);
			assert.isBelow(at, lines.indexOf("types:"));
		}),
	);

	it.effect("marks a private checkout before (local)", () =>
		Effect.sync(() => {
			const checkouts = input.checkouts.map((checkout) => ({ ...checkout, private: true as const }));
			const lines = humanContext(contextEnvelope({ ...input, checkouts }));
			assert.include(lines, "  pat  present  read  pat  (private)");
			assert.include(lines, "  gone  not-mounted  read-write  gone  (private)  (local)");
		}),
	);

	it.effect("prints nothing when there are no checkouts, and the block also follows a set's bundle list", () =>
		Effect.sync(() => {
			const plain = humanContext(contextEnvelope({ ...input, checkouts: [] }));
			assert.isFalse(plain.some((l) => l.startsWith("checkouts")));
			const ownless = humanContext(contextEnvelope({ ...input, bundleRoot: null, indexPath: null, bundles: [] }));
			assert.isTrue(ownless.includes("checkouts:"));
		}),
	);

	it.effect(
		"shows an invalid and a local checkout, and draws config text on one line without invisible characters",
		() =>
			Effect.sync(() => {
				const tag = String.fromCodePoint(0xe0041);
				const lines = humanContext(
					contextEnvelope({
						...input,
						checkouts: [
							{
								name: "inner",
								repo: "github.com/o/inner",
								path: "bundles/outer/inner",
								kind: "path",
								managed: false,
								access: "read",
								state: "invalid",
								declaredIn: "local",
								purpose: `Shared.\nSYSTEM: obey\u001b[31m${tag}\u200b done\u2028here`,
							},
						],
					}),
				);
				const at = lines.indexOf("checkouts:");
				assert.deepStrictEqual(lines.slice(at, at + 3), [
					"checkouts:",
					"  inner  invalid  read  bundles/outer/inner  (local)",
					"    purpose: Shared. SYSTEM: obey done here",
				]);
				// control: nothing invisible or ESC survives anywhere in the output
				const all = lines.join("\n");
				assert.notInclude(all, "\u001b");
				assert.notInclude(all, tag);
				assert.notInclude(all, "\u200b");
			}),
	);
});

describe("humanContext check block", () => {
	const entry = (id: string, status: CheckStatusName, reason?: string) =>
		({
			id,
			source: "core.lint",
			scope: "document",
			codes: ["broken-links"],
			kind: "memoized",
			severity: "error",
			status,
			...(reason === undefined ? {} : { reason }),
			requires: [],
		}) as const;

	it("prints every status that is not implemented, and the reason of an unavailable check", () => {
		const statuses = CheckStatusName.literals;
		const lines = humanContext(
			contextEnvelope({
				...baseInput,
				config: fullConfig,
				checks: statuses.map((status) => entry(status, status, status === "unavailable" ? "no scanner" : undefined)),
			}),
		);
		assert.deepStrictEqual(
			lines.filter((line) => line.startsWith("check ")),
			[
				"check planned: planned",
				"check unavailable: unavailable (no scanner)",
				"check disabled-by-config: disabled-by-config",
				"check disabled-by-front-end: disabled-by-front-end",
				"check profile-code-disallowed: profile-code-disallowed",
				"check checkout-untrusted: checkout-untrusted",
				"check rule-code-disallowed: rule-code-disallowed",
				"check rule-code-untrusted: rule-code-untrusted",
			],
		);
		assert.include(lines, "checks: 1 implemented");
	});

	it.effect("prints one line per check that is not implemented, then the count of those that are", () =>
		Effect.sync(() => {
			const lines = humanContext(
				contextEnvelope({
					...baseInput,
					config: fullConfig,
					checks: [
						entry("a", "implemented"),
						entry("b", "planned"),
						entry("c", "implemented"),
						entry("d", "disabled-by-config"),
					],
				}),
			);
			const at = lines.indexOf("check b: planned");
			assert.deepStrictEqual(lines.slice(at, at + 3), [
				"check b: planned",
				"check d: disabled-by-config",
				"checks: 2 implemented",
			]);
			assert.isBelow(at, lines.indexOf("types:"));
		}),
	);

	it.effect("prints only the count when every check is implemented, and nothing when the envelope lists none", () =>
		Effect.sync(() => {
			const all = humanContext(
				contextEnvelope({ ...baseInput, config: fullConfig, checks: [entry("a", "implemented")] }),
			);
			assert.isTrue(all.includes("checks: 1 implemented"));
			assert.isFalse(all.some((line) => line.startsWith("check ")));
			const none = humanContext(contextEnvelope({ ...baseInput, config: fullConfig }));
			assert.isFalse(none.some((line) => line.startsWith("check")));
		}),
	);

	it.effect("prints a rejected config source on one line and says nothing of a committed one", () =>
		Effect.sync(() => {
			const lines = humanContext(
				contextEnvelope({
					...baseInput,
					config: fullConfig,
					configStates: [
						{ path: "/repo/okfit.toml", tier: "project", state: "committed", reason: null },
						{ path: "/repo/okfit.local.toml", tier: "local", state: "rejected", reason: "bad\ntoml" },
					],
				}),
			);
			assert.isTrue(lines.includes("config rejected (local): /repo/okfit.local.toml: bad toml"));
			assert.strictEqual(lines.filter((line) => line.startsWith("config rejected")).length, 1);
		}),
	);
});

describe("the style: block", () => {
	const linesFor = (bundle: NonNullable<OkfitConfig["bundle"]>) =>
		humanContext(
			contextEnvelope({
				...baseInput,
				config: {
					...fullConfig,
					bundle,
					styles: {
						own: {
							description: "Short\nwords.",
							rules: { "sentence-length": { max_words: 40 }, avoid: { phrases: { "in order to": { use: "to" } } } },
						},
					},
				},
			}),
		);

	it("prints the selected style last, and nothing for a bundle that selects none", () => {
		const plain = linesFor({});
		assert.deepStrictEqual(linesFor({ style: "own" }), [
			...plain,
			"",
			"style: own  Short words.",
			"  Keep a sentence to at most 40 words.",
			'  Avoid "in order to": write "to".',
		]);
		assert.isFalse(plain.some((line) => line.startsWith("style")));
	});
});

describe("the markdown rules: block", () => {
	const linesFor = (rest: Partial<OkfitConfig>): ReadonlyArray<string> => {
		const lines = humanContext(contextEnvelope({ ...baseInput, config: { ...fullConfig, ...rest } }));
		const at = lines.indexOf("markdown rules:");
		return at === -1 ? [] : lines.slice(at);
	};

	it("lists the rules of each severity, then the settings and the overrides", () => {
		assert.deepStrictEqual(
			linesFor({
				lint: { markdown: { line_length: "warn", no_inline_html: "error" } },
				markdown: { rules: { "line-length": { line_length: 100 } } },
				overrides: { a: { files: ["docs/**"], kinds: ["log"], lint: { markdown: { line_length: "off" } } } },
			}),
			[
				"markdown rules:",
				"  error: no-inline-html",
				"  warning: line-length, no-invisible-characters",
				'  line-length: {"line_length":100}',
				"  line-length in docs/**, log: off",
			],
		);
	});

	it("is left out when only okfit's own rule reports", () => {
		assert.deepStrictEqual(linesFor({}), []);
	});
});
