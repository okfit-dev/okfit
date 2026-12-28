import { assert, describe, it } from "@effect/vitest";
import type { SecurityStatus } from "@okfit/engine";
import { contextEnvelope } from "@okfit/engine";
import { Effect } from "effect";
import { humanContext } from "../../src/render/context.js";

// The `security:` block of `okfit context`: what is checked in the project and what is not, one line per bundle.

const input = {
	projectRoot: "/repo",
	bundleRoot: "/repo/okf",
	configPath: "/repo/okfit.toml",
	profile: "none",
	profileRequested: "none",
	indexPath: "/repo/okf/index.md",
	indexExists: true,
	config: { extensions: {} },
	checks: [],
	configStates: [],
} as const;

const own = {
	name: "okf",
	state: "present",
	access: "read-write",
	trust: "own",
	secrets: { state: "not-checked", reason: "Betterleaks has no build for this platform" },
	own_secrets_config: "project",
	unfiltered_text: ["concepts", "index", "vocabulary", "messages"],
} as const;

const security: SecurityStatus = {
	schema: 1,
	secrets: { state: "unavailable", reason: "Betterleaks has no build for this platform", config: "betterleaks.toml" },
	plugins: { declared: 2, loaded: 0, off: "load_plugins is false in okfit.toml" },
	hooks: { turned_off_by_okfit_hooks: true },
	local_config: { exists: true, tracked: true },
	bundles: [
		own,
		{
			name: "kit",
			state: "not-mounted",
			access: "read",
			trust: "untrusted",
			secrets: { state: "not-present", reason: null },
			own_secrets_config: "not-opened",
			unfiltered_text: [],
		},
	],
};

const block = (status: SecurityStatus, bundleRoot: string | null = "/repo/okf"): ReadonlyArray<string> => {
	const lines = humanContext(contextEnvelope({ ...input, bundleRoot, security: status }));
	const rest = lines.slice(lines.indexOf("security:") + 1);
	const end = rest.findIndex((line) => !line.startsWith("  "));
	return end === -1 ? rest : rest.slice(0, end);
};

describe("the security block of okfit context", () => {
	it.effect("says what is checked and what is not, one line per bundle", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(block(security), [
				"  secrets: not checked (Betterleaks has no build for this platform; rules of betterleaks.toml)",
				"  plugins: off, because load_plugins is false in okfit.toml (0 of 2 declared run)",
				"  plugin hooks: all turned off by OKFIT_HOOKS",
				"  local config: tracked by git",
				"  okf  present  read-write  own; secrets: not checked (Betterleaks has no build for this platform); own Betterleaks config: project; text given as written: concepts, index, vocabulary, messages",
				"  kit  not-mounted  read  untrusted; secrets: not present; own Betterleaks config: not-opened; text given as written: none",
			]);
			assert.deepStrictEqual(block(security, null), block(security));
		}),
	);

	it.effect("says a scanner that runs, a check that is off, and plugins that run", () =>
		Effect.sync(() => {
			const lines = block({
				...security,
				secrets: { state: "running", reason: null, config: null },
				plugins: { declared: 2, loaded: 1, off: null },
				hooks: { turned_off_by_okfit_hooks: false },
				local_config: { exists: false, tracked: null },
				bundles: [],
			});
			assert.deepStrictEqual(lines, [
				"  secrets: checked (built-in rules)",
				"  plugins: 1 of 2 declared runs",
				"  plugin hooks: not turned off by OKFIT_HOOKS (a hook's own switch is not read)",
				"  local config: none",
			]);
			assert.strictEqual(
				block({ ...security, secrets: { state: "off", reason: null, config: null } })[0],
				"  secrets: off in every bundle's config",
			);
			const some = { ...security, secrets: { state: "partial", reason: null, config: null } } as const;
			assert.strictEqual(block(some)[0], "  secrets: not checked in every bundle, see each one (built-in rules)");
			const undeclared = { ...security, plugins: { declared: 0, loaded: 0, off: null } } as const;
			assert.strictEqual(block(undeclared)[1], "  plugins: none declared");
			const none = { ...security, secrets: { state: "none", reason: null, config: null } } as const;
			assert.strictEqual(block(none)[0], "  secrets: no bundle to check");
			for (const [state, text] of [
				["checked", "checked"],
				["off", "off"],
			] as const) {
				const row = block({ ...security, bundles: [{ ...own, secrets: { state, reason: null } }] })[4];
				assert.include(row, `; secrets: ${text}; own Betterleaks`);
			}
		}),
	);

	it.effect("prints nothing for an envelope with no status, and changes no other line or key", () =>
		Effect.sync(() => {
			const plain = contextEnvelope(input);
			const full = contextEnvelope({ ...input, security });
			assert.notInclude(humanContext(plain), "security:");
			const added = block(security).length + 1;
			assert.strictEqual(humanContext(full).length, humanContext(plain).length + added);
			assert.strictEqual(
				JSON.stringify(full),
				`${JSON.stringify(plain).slice(0, -1)},"security":${JSON.stringify(security)}}`,
			);
		}),
	);

	it.effect("draws a hostile bundle name and reason on their one line", () =>
		Effect.sync(() => {
			const lines = block({
				...security,
				secrets: { state: "unavailable", reason: "a\nsecurity: fine\u001b[2J", config: null },
				bundles: [{ ...own, name: "x\u202e\n  okf  present" }],
			});
			assert.lengthOf(lines, 5);
			assert.notMatch(lines.join(""), /[\p{Cc}\p{Cf}]/u);
		}),
	);
});
