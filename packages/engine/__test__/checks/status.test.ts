import { assert, describe, it } from "@effect/vitest";
import { CoreChecks, OkfitConfig } from "@okfit/core";
import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import {
	CheckStatusEntry,
	CheckStatusName,
	describeChecks,
	describeChecksOver,
	describeConfigStates,
} from "../../src/checks/status.js";
import type { Rejection, SourceState } from "../../src/engine/configFiles.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NOW, NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { softwareProject } from "../utils/profiles.js";

const DEFAULTS: OkfitConfig = OkfitConfig.DEFAULTS;
const NO_PROFILE = Option.none();
const PUBLICATIONS = "software-project/publications";

/** `NOW` moved on by `minutes`. */
const after = (minutes: number) => DateTime.add(NOW, { minutes });

/** The entry of the check `id`, or a failure that says which one is missing. */
const entryOf = <T extends { readonly id: string }>(entries: ReadonlyArray<T>, id: string): T => {
	const found = entries.find((entry) => entry.id === id);
	if (found === undefined) throw new Error(`no entry for the check "${id}"`);
	return found;
};

describe("describeChecks", () => {
	it("lists every registered check once, in registry order, with the declaration it carries", () => {
		const entries = describeChecks({ config: DEFAULTS, profile: NO_PROFILE });
		assert.deepStrictEqual(
			entries.map((entry) => entry.id),
			BUILTIN_CHECKS.map((check) => check.id),
		);
		for (const [at, check] of BUILTIN_CHECKS.entries()) {
			const entry = entries[at];
			assert.strictEqual(entry?.source, check.source, check.id);
			assert.strictEqual(entry?.scope, check.scope, check.id);
			assert.strictEqual(entry?.kind, check.kind, check.id);
			assert.deepStrictEqual(entry?.codes, check.codes, check.id);
			assert.deepStrictEqual(entry?.requires, check.requires ?? [], check.id);
			assert.isUndefined(entry?.last_run, check.id);
		}
		// The engine's `untracked` lint requires both outside states; the entry says so (a control that the arrays are read).
		assert.deepStrictEqual(entryOf(entries, "untracked"), {
			id: "untracked",
			source: "core.lint",
			scope: "document",
			codes: ["resource-ignored", "resource-untracked"],
			kind: "memoized",
			// Its two codes have different default severities.
			severity: "mixed",
			status: "implemented",
			requires: ["git", "disk"],
		});
	});

	it("does not call a check mixed for an override that applies to no file", () => {
		const severityUnder = (kinds?: ReadonlyArray<"index">) => {
			const overrides = { a: { ...(kinds === undefined ? {} : { kinds }), lint: { broken_links: "error" as const } } };
			const entries = describeChecks({ config: { ...DEFAULTS, overrides }, profile: NO_PROFILE });
			return entryOf(entries, "broken-links").severity;
		};
		assert.strictEqual(severityUnder(), "warning");
		// Control: one that applies to some files does.
		assert.strictEqual(severityUnder(["index"]), "mixed");
	});

	it("lists the shape checks with the literal entries `context` shows: `shape` and `shape-words` implemented", () => {
		const entries = describeChecks({ config: DEFAULTS, profile: NO_PROFILE });
		assert.deepStrictEqual(entryOf(entries, "shape"), {
			id: "shape",
			source: "core.lint",
			scope: "document",
			codes: [
				"shape-section-missing",
				"shape-section-order",
				"shape-section-content",
				"shape-section-unexpected",
				"shape-section-duplicate",
				"shape-lead-missing",
			],
			kind: "memoized",
			// Its six codes have different default severities.
			severity: "mixed",
			status: "implemented",
			requires: [],
		});
		assert.deepStrictEqual(entryOf(entries, "shape-words"), {
			id: "shape-words",
			source: "core.lint",
			scope: "document",
			codes: ["shape-section-words"],
			kind: "memoized",
			severity: "warning",
			status: "implemented",
			requires: [],
		});
		// With every shape code `off` the implemented check is disabled by the config, and `shape-words` has a code of its own.
		const off = describeChecks({
			config: {
				...DEFAULTS,
				lint: {
					...DEFAULTS.lint,
					shape_section_missing: "off",
					shape_section_order: "off",
					shape_section_content: "off",
					shape_section_unexpected: "off",
					shape_section_duplicate: "off",
					shape_lead_missing: "off",
				},
			},
			profile: NO_PROFILE,
		});
		assert.strictEqual(entryOf(off, "shape").status, "disabled-by-config");
		assert.strictEqual(entryOf(off, "shape-words").status, "implemented");
	});

	it.effect("adds the checks of the profile after the built-in ones, and none for a profile that lists none", () =>
		Effect.gen(function* () {
			const software = yield* softwareProject;
			const withProfile = describeChecks({ config: DEFAULTS, profile: Option.some(software) });
			const bare = describeChecks({ config: DEFAULTS, profile: NO_PROFILE });
			assert.deepStrictEqual(
				withProfile.slice(0, bare.length).map((entry) => entry.id),
				bare.map((entry) => entry.id),
			);
			assert.deepStrictEqual(
				withProfile.slice(bare.length).map((entry) => entry.id),
				["software-project/project", PUBLICATIONS],
			);
			assert.isAbove(bare.length, 0);
			assert.strictEqual(entryOf(withProfile, PUBLICATIONS).source, "profile");
		}),
	);

	it("resolves a check's severity from the config's lint table, and marks one whose codes are all off", () => {
		const config: OkfitConfig = { ...DEFAULTS, lint: { ...DEFAULTS.lint, broken_links: "off", missing_index: "info" } };
		const entries = describeChecks({ config, profile: NO_PROFILE });
		assert.strictEqual(entryOf(entries, "broken-links").severity, "off");
		assert.strictEqual(entryOf(entries, "broken-links").status, "disabled-by-config");
		assert.strictEqual(entryOf(entries, "missing-index").severity, "info");
		assert.strictEqual(entryOf(entries, "missing-index").status, "implemented");
		// A control: the same registry under the defaults has the check on.
		const defaults = describeChecks({ config: DEFAULTS, profile: NO_PROFILE });
		assert.strictEqual(entryOf(defaults, "broken-links").status, "implemented");
		assert.notStrictEqual(entryOf(defaults, "broken-links").severity, "off");
	});

	it("reports `mixed` when a check's codes resolve to different severities, and `off` only when all of them do", () => {
		const two = { ...CoreChecks.brokenLinks, id: "two-codes", codes: ["broken-links", "missing-index"] };
		const config = (links: "error" | "off", index: "warn" | "off"): OkfitConfig => ({
			...DEFAULTS,
			lint: { ...DEFAULTS.lint, broken_links: links, missing_index: index },
		});
		const severityUnder = (links: "error" | "off", index: "warn" | "off") =>
			describeChecksOver([two], { config: config(links, index), profile: NO_PROFILE })[0];
		assert.strictEqual(severityUnder("error", "warn")?.severity, "mixed");
		assert.strictEqual(severityUnder("error", "warn")?.status, "implemented");
		// One code on, one off is mixed and still runs; both off is off and disabled by config.
		assert.strictEqual(severityUnder("error", "off")?.severity, "mixed");
		assert.strictEqual(severityUnder("error", "off")?.status, "implemented");
		assert.strictEqual(severityUnder("off", "off")?.severity, "off");
		assert.strictEqual(severityUnder("off", "off")?.status, "disabled-by-config");
	});

	it("counts the severities an override gives a code: a check is off only when no file switches it on", () => {
		const entryUnder = (base: "warn" | "off", override: "warn" | "off") => {
			const config: OkfitConfig = {
				...DEFAULTS,
				lint: { ...DEFAULTS.lint, broken_links: base },
				overrides: { gen: { files: ["okf/gen/**"], lint: { broken_links: override } } },
			};
			const { severity, status } = entryOf(describeChecks({ config, profile: NO_PROFILE }), "broken-links");
			return { severity, status };
		};
		assert.deepStrictEqual(entryUnder("off", "warn"), { severity: "mixed", status: "implemented" });
		assert.deepStrictEqual(entryUnder("warn", "off"), { severity: "mixed", status: "implemented" });
		assert.deepStrictEqual(entryUnder("off", "off"), { severity: "off", status: "disabled-by-config" });
		assert.deepStrictEqual(entryUnder("warn", "warn"), { severity: "warning", status: "implemented" });
	});

	it("shows a check a registry declares `planned` as planned, whatever the config says of its codes", () => {
		const planned = probe({
			id: "planned-one",
			code: "broken-links",
			scope: "bundle",
			reads: {},
			status: "planned",
		}).check;
		const entries = describeChecksOver([planned, CoreChecks.brokenLinks], { config: DEFAULTS, profile: NO_PROFILE });
		assert.strictEqual(entryOf(entries, "planned-one").status, "planned");
		assert.strictEqual(entryOf(entries, "broken-links").status, "implemented");
		const off: OkfitConfig = { ...DEFAULTS, lint: { ...DEFAULTS.lint, broken_links: "off" } };
		assert.strictEqual(
			entryOf(describeChecksOver([planned], { config: off, profile: NO_PROFILE }), "planned-one").status,
			"planned",
		);
	});

	it.effect(
		"shows a check a front end switched off as disabled-by-front-end, and lists no entry for a finding that is no check",
		() =>
			Effect.gen(function* () {
				const software = Option.some(yield* softwareProject);
				// The language server's set: `config-local-tracked` is a finding of the set step, not a registered check.
				const entries = describeChecks({ config: DEFAULTS, profile: software, disabledChecks: NO_GIT_CHECKS });
				assert.strictEqual(entryOf(entries, "untracked").status, "disabled-by-front-end");
				assert.isUndefined(entries.find((entry) => entry.id === "config-local-tracked"));
				assert.deepStrictEqual(
					entries.map((entry) => entry.id),
					describeChecks({ config: DEFAULTS, profile: software }).map((entry) => entry.id),
				);
				// Only the named check is off: every other one keeps the status it has without the set.
				const plain = describeChecks({ config: DEFAULTS, profile: software });
				for (const entry of entries) {
					if (entry.id === "untracked") continue;
					assert.strictEqual(entry.status, entryOf(plain, entry.id).status, entry.id);
				}
				// A profile's own check is switched off by id too.
				const publications = describeChecks({
					config: DEFAULTS,
					profile: software,
					disabledChecks: new Set([PUBLICATIONS]),
				});
				assert.strictEqual(entryOf(publications, PUBLICATIONS).status, "disabled-by-front-end");
			}),
	);

	it("keeps `planned` over a front end's switch, and `disabled-by-front-end` over config", () => {
		const planned = probe({ id: "later", code: "broken-links", scope: "bundle", reads: {}, status: "planned" }).check;
		const off: OkfitConfig = { ...DEFAULTS, lint: { ...DEFAULTS.lint, broken_links: "off" } };
		const switched = new Set(["later", "broken-links"]);
		const entries = describeChecksOver([planned, CoreChecks.brokenLinks], {
			config: off,
			profile: NO_PROFILE,
			disabledChecks: switched,
		});
		assert.strictEqual(entryOf(entries, "later").status, "planned");
		assert.strictEqual(entryOf(entries, "broken-links").status, "disabled-by-front-end");
	});
});

describe("the status list", () => {
	it("is these seven", () => {
		assert.deepStrictEqual(CheckStatusName.literals, [
			"implemented",
			"planned",
			"unavailable",
			"disabled-by-config",
			"disabled-by-front-end",
			"profile-code-disallowed",
			"checkout-untrusted",
			"rule-code-disallowed",
			"rule-code-untrusted",
		]);
	});

	it("needs a reason for unavailable, and allows one nowhere else", () => {
		const [plain] = describeChecksOver([CoreChecks.brokenLinks], { config: DEFAULTS, profile: NO_PROFILE });
		const decode = Schema.decodeUnknownSync(CheckStatusEntry);
		for (const status of CheckStatusName.literals) {
			const bare = { ...plain, status };
			const reasoned = { ...bare, reason: "no scanner" };
			if (status === "unavailable") {
				assert.throws(() => decode(bare));
				assert.throws(() => decode({ ...bare, reason: "" }));
				assert.deepStrictEqual(decode(reasoned), reasoned);
			} else {
				assert.deepStrictEqual(decode(bare), bare);
				assert.throws(() => decode(reasoned), undefined, undefined, status);
			}
		}
	});

	it("carries an unavailable check's reason as one plain line, over config and a front end's switch", () => {
		const gone = probe({
			id: "gone",
			code: "broken-links",
			scope: "bundle",
			reads: {},
			status: { unavailable: "no\nscanner\u001b[31m here" },
		}).check;
		const off: OkfitConfig = { ...DEFAULTS, lint: { ...DEFAULTS.lint, broken_links: "off" } };
		const [entry] = describeChecksOver([gone, CoreChecks.missingIndex], {
			config: off,
			profile: NO_PROFILE,
			disabledChecks: new Set(["gone"]),
		});
		assert.strictEqual(entry?.status, "unavailable");
		assert.match(entry?.reason ?? "", /^no scanner/);
		assert.notInclude(entry?.reason ?? "", "\n");
		assert.notInclude(entry?.reason ?? "", "\u001b");
		// Control: no built-in check is unavailable, so no report carries a reason today.
		const builtin = describeChecks({ config: DEFAULTS, profile: NO_PROFILE });
		assert.isTrue(builtin.every((check) => !Object.hasOwn(check, "reason")));
	});
});

describe("describeConfigStates", () => {
	const sources = [
		{ path: "/repo/okfit.toml", tier: "project" as const },
		{ path: "/repo/okfit.local.toml", tier: "local" as const },
	];

	const rejection = (path: string, role: Rejection["role"], message: string): Rejection => ({
		path,
		role,
		text: "[lint\n",
		message,
		location: Option.none(),
	});
	const recorded = (path: string, rejected: Option.Option<Rejection>): SourceState => ({
		kind: "config",
		path,
		revision: 1,
		rejection: rejected,
	});

	it("reports every source the command read as committed with no reason", () => {
		assert.deepStrictEqual(describeConfigStates(sources), [
			{ path: "/repo/okfit.toml", tier: "project", state: "committed", reason: null },
			{ path: "/repo/okfit.local.toml", tier: "local", state: "committed", reason: null },
		]);
		assert.deepStrictEqual(describeConfigStates([]), []);
	});

	it("reports a source the engine holds a rejection for as rejected, with the reason, and the others committed", () => {
		const states = describeConfigStates(sources, [
			recorded("/repo/okfit.toml", Option.none()),
			recorded(
				"/repo/okfit.local.toml",
				Option.some(rejection("/repo/okfit.local.toml", "local", "malformed config /repo/okfit.local.toml: bad")),
			),
			{ kind: "documents", path: "", revision: 3, rejection: Option.none() },
		]);
		assert.deepStrictEqual(states, [
			{ path: "/repo/okfit.toml", tier: "project", state: "committed", reason: null },
			{
				path: "/repo/okfit.local.toml",
				tier: "local",
				state: "rejected",
				reason: "malformed config /repo/okfit.local.toml: bad",
			},
		]);
	});

	it("adds a rejected file no source names, by the role of its record, and drops the reason's control characters", () => {
		const states = describeConfigStates(sources, [
			recorded(
				"/mounted/okfit.toml",
				Option.some(
					rejection("/mounted/okfit.toml", "bundle", `bad\u0000 line\none ${String.fromCodePoint(0x1b)}[31mred`),
				),
			),
		]);
		assert.deepStrictEqual(states.at(-1), {
			path: "/mounted/okfit.toml",
			tier: "bundle",
			state: "rejected",
			reason: "bad line one [31mred",
		});
		assert.strictEqual(states.length, 3);
	});
});

describe("describeConfigStates over the profile files a resolution read", () => {
	const sources = [{ path: "/repo/okfit.toml", tier: "project" as const }];
	const note = (refusal: string | undefined) => ({
		manifest: "/repo/prof/okfit-profile.toml",
		module: "/repo/prof/checks.js",
		digest: "d",
		...(refusal === undefined ? {} : { refusal }),
	});

	it("lists a profile whose current text is refused as rejected, tier profile, with the reason as one plain line", () => {
		const states = describeConfigStates(sources, [], [note('[bundle.profile] path "prof": not valid TOML\nat line 2')]);
		assert.deepStrictEqual(states.at(-1), {
			path: "/repo/prof/okfit-profile.toml",
			tier: "profile",
			state: "rejected",
			reason: '[bundle.profile] path "prof": not valid TOML at line 2',
		});
		assert.strictEqual(states.length, 2);
	});

	it("lists nothing for a profile that loaded, and a manifest several bundles name once", () => {
		assert.deepStrictEqual(describeConfigStates(sources, [], [note(undefined)]), [
			{ path: "/repo/okfit.toml", tier: "project", state: "committed", reason: null },
		]);
		const states = describeConfigStates(sources, [], [note("refused"), note("refused")]);
		assert.strictEqual(states.filter((state) => state.tier === "profile").length, 1);
	});
});

describe("Engine.checkStatus", () => {
	const SEED = {
		[`${ROOT}/a.md`]: moduleConcept("A", "Text."),
	};

	it.effect("describes the registry over the root's config and profile, with no last run before one", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			// A root no folder reaches: the defaults, no profile, and nothing has run.
			const unknown = yield* engine.checkStatus("/nowhere");
			assert.deepStrictEqual(
				unknown.map((entry) => entry.id),
				describeChecks({ config: DEFAULTS, profile: NO_PROFILE, disabledChecks: NO_GIT_CHECKS }).map(
					(entry) => entry.id,
				),
			);
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			const before = yield* engine.checkStatus(ROOT);
			assert.isTrue(before.every((entry) => entry.last_run === undefined));
			assert.strictEqual(entryOf(before, "untracked").status, "disabled-by-front-end");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("adds the age and the reason of the last run of a check that ran, and nothing for one that never did", () =>
		Effect.gen(function* () {
			const aged = probe({
				id: "aged",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				kind: "opaque",
				refresh: { maxAge: Duration.minutes(10) },
			});
			const later = probe({ id: "later", code: "footnote-undefined", scope: "bundle", reads: {}, status: "planned" });
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [aged.check, later.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));

			const first = yield* engine.checkStatus(ROOT);
			assert.deepStrictEqual(entryOf(first, "aged").last_run, { age_seconds: 0, reason: null });
			assert.isUndefined(entryOf(first, "later").last_run);

			// Ten minutes on the result is due again, and the run says why.
			yield* engine.dispatch({ ...eventOf([], { validate: [ROOT], tier: "full" }), now: after(10) });
			// Four minutes later it is reused: it is that much older than the clock.
			yield* engine.dispatch({ ...eventOf([], { validate: [ROOT], tier: "full" }), now: after(14) });
			const reused = yield* engine.checkStatus(ROOT);
			assert.deepStrictEqual(entryOf(reused, "aged").last_run, { age_seconds: 240, reason: "maxAge elapsed" });
			assert.isUndefined(entryOf(reused, "later").last_run);
			assert.strictEqual(entryOf(reused, "later").status, "planned");
			assert.strictEqual(NOW.epochMilliseconds + 14 * 60_000, after(14).epochMilliseconds);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("describeChecks for a profile whose code did not load", () => {
	/** A profile that declares one check and one code, as it stands when the switch kept its module from loading. */
	const notLoaded = (code: "disallowed" | "untrusted"): LoadedProfile => ({
		name: "recipes",
		origin: "builtin",
		manifest: {
			profile: { name: "recipes", contract: 1, checks: "./checks.js" },
			lint: {},
			codes: { "missing-photo": { description: "A Recipe has no photo.", default: "warn" } },
			checks: {
				photos: { codes: ["missing-photo", "broken-links"], scope: "document", kind: "memoized", requires: ["disk"] },
			},
		},
		config: { extensions: {} },
		checks: [],
		code,
	});

	it("lists a declared check as profile-code-disallowed when the config disallowed the code, with its declaration", () => {
		// The project made the core code an error, so the check's two codes resolve differently (`warn` by the manifest).
		const config: OkfitConfig = { ...DEFAULTS, lint: { ...DEFAULTS.lint, broken_links: "error" } };
		const entries = describeChecks({ config, profile: Option.some(notLoaded("disallowed")) });
		const bare = describeChecks({ config, profile: NO_PROFILE });
		assert.deepStrictEqual(
			entries.slice(0, bare.length).map((entry) => entry.id),
			bare.map((entry) => entry.id),
		);
		assert.deepStrictEqual(entries.slice(bare.length), [
			{
				id: "recipes/photos",
				source: "profile",
				scope: "document",
				codes: ["recipes/missing-photo", "broken-links"],
				kind: "memoized",
				severity: "mixed",
				status: "profile-code-disallowed",
				requires: ["disk"],
			},
		]);
	});

	it("lists it as checkout-untrusted when the profile's checkout is not trusted", () => {
		const entries = describeChecks({ config: DEFAULTS, profile: Option.some(notLoaded("untrusted")) });
		assert.strictEqual(entryOf(entries, "recipes/photos").status, "checkout-untrusted");
	});

	it("lists no check for a profile that has none, and keeps a loaded profile's checks as they were", () => {
		const bare = describeChecks({ config: DEFAULTS, profile: NO_PROFILE });
		const loaded = {
			...notLoaded("disallowed"),
			code: "none" as const,
			manifest: { profile: { name: "recipes", contract: 1 } },
		};
		assert.strictEqual(describeChecks({ config: DEFAULTS, profile: Option.some(loaded) }).length, bare.length);
	});

	it("does not give a core-owned family's code the default of a profile's code with the same local name", () => {
		const held = notLoaded("disallowed");
		const shadowing: LoadedProfile = {
			...held,
			manifest: { ...held.manifest, codes: { "line-length": { description: "x", default: "error" } }, checks: {} },
		};
		const family = probe({
			id: "family",
			code: "markdown/line-length",
			source: "markdown",
			scope: "bundle",
			reads: {},
		}).check;
		const [entry] = describeChecksOver([family], { config: DEFAULTS, profile: Option.some(shadowing) });
		assert.deepStrictEqual([entry?.source, entry?.severity, entry?.status], ["markdown", "off", "disabled-by-config"]);
	});
});
