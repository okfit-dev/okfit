import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import {
	ContextEnvelope,
	OkfitPlatform,
	PluginResolver,
	ProfileResolver,
	contextEnvelope,
	describeProfile,
	provideConfig,
	resolveProjectConfig,
} from "@okfit/engine";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import { humanContext } from "../../src/render/context.js";
import { HOSTILE_PROSE, hostileBuiltin } from "../utils/hostileProfile.js";

// The profile fields of `okfit context`: where each is printed and that nothing hostile in a profile's text gets there. The
// project's own text is another matter: it is printed as it is written (`--format json`) or one line each (human).

/** An escape, a bidi control, a line break or any other control: what no printed line may carry. */
const UNSAFE = new RegExp(
	`[\\p{Cc}${String.fromCodePoint(0x2028)}${String.fromCodePoint(0x2029)}${String.fromCodePoint(0x202a)}-${String.fromCodePoint(0x202e)}]`,
	"u",
);

/** `okfit context` over a project that names the profile `hx`, up to the envelope, as the command builds it. */
const envelopeOver = (toml: string) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const root = await mkdtemp(join(tmpdir(), "okfit-context-profile-"));
			await mkdir(join(root, "okf"));
			await writeFile(join(root, "okfit.toml"), `[bundle]\npath = "okf"\nprofile = "hx"\n${toml}`);
			return root;
		}),
		(root) =>
			Effect.gen(function* () {
				const resolved = yield* resolveProjectConfig({
					pathArg: Option.none(),
					explicitConfigPath: Option.none(),
					cwd: root,
				}).pipe(provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: root }));
				return contextEnvelope({
					projectRoot: root,
					bundleRoot: resolved.bundleRoot,
					configPath: resolved.configPath ?? null,
					profile: Option.match(resolved.profile, { onNone: () => null, onSome: (profile) => profile.name }),
					profileRequested: resolved.profileName,
					indexPath: join(resolved.bundleRoot, "index.md"),
					indexExists: false,
					config: resolved.config,
					checks: [],
					configStates: [],
					profileDescription: describeProfile({
						config: resolved.config,
						profile: resolved.profile,
						profileProse: resolved.profileProse,
					}),
				});
			}).pipe(
				Effect.provide(Git.layer),
				Effect.provide(OkfitPlatform),
				Effect.provide(Layer.merge(ProfileResolver.layer({ builtins: [hostileBuiltin] }), PluginResolver.layer)),
				Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: root, XDG_CONFIG_HOME: root } }))),
			),
		(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
	);

/** Every string of a JSON value, keys left out. */
const strings = (value: unknown): ReadonlyArray<string> =>
	typeof value === "string"
		? [value]
		: Array.isArray(value)
			? value.flatMap(strings)
			: value !== null && typeof value === "object"
				? Object.values(value).flatMap(strings)
				: [];

describe("okfit context prints a profile's text clean", () => {
	it.effect(
		"--format json: the profile's version, description, code descriptions and scaffold prose are one plain line",
		() =>
			Effect.gen(function* () {
				const envelope = yield* envelopeOver("");
				const json = Schema.encodeSync(ContextEnvelope)(envelope);
				// control: the profile loaded and its fields are there
				assert.strictEqual(json.profile_source?.name, "hx");
				const own = json.codes.filter((code) => code.owner === "hx");
				assert.lengthOf(own, 1);
				// control: core's codes are listed beside it
				assert.isTrue(json.codes.some((code) => code.owner === "core"));
				const recipe = json.types.find((type) => type.name === "Recipe")?.scaffold?.options ?? [];
				const menu = json.types.find((type) => type.name === "Menu")?.scaffold?.options ?? [];
				const texts = [
					json.profile_source?.version,
					json.profile_source?.description,
					own[0]?.description,
					recipe.find((option) => option.name === "owner")?.description,
					recipe.find((option) => option.name === "owner")?.values?.[0]?.description,
					menu.find((option) => option.name === "title")?.description,
					menu.find((option) => option.name === "kind")?.description,
					menu.find((option) => option.name === "kind")?.values?.[0]?.description,
				];
				assert.lengthOf(texts, 8);
				for (const text of texts) {
					assert.isString(text);
					assert.notMatch(String(text), UNSAFE);
					assert.include(String(text), "[31m x y");
				}
				// What the project wrote of these fields is not in the answer at all (it wrote none): no string of the new
				// fields, anywhere in the wire form, carries a control.
				const wire = JSON.parse(JSON.stringify({ source: json.profile_source, codes: json.codes }));
				for (const text of strings(wire)) assert.notMatch(text, UNSAFE);
			}),
	);

	it.effect("--format json: the project's own scaffold text is printed as it wrote it", () =>
		Effect.gen(function* () {
			const raw = String.fromCodePoint(0x1b);
			const envelope = yield* envelopeOver(
				`\n[types.Menu.scaffold.options.title]\ndescription = "mine \\u001b[1m"\nrequired = true\n`,
			);
			const json = Schema.encodeSync(ContextEnvelope)(envelope);
			const title = json.types.find((type) => type.name === "Menu")?.scaffold?.options.find((o) => o.name === "title");
			assert.strictEqual(title?.description, `mine ${raw}[1m`);
		}),
	);

	it.effect("human: every printed line is clean, and the profile's text is present", () =>
		Effect.gen(function* () {
			const envelope = yield* envelopeOver("");
			const lines = humanContext(envelope);
			for (const needle of [
				"profile source: builtin, contract 1, version v [31m x y, code none",
				"profile description: d [31m x y",
				"codes:",
				"  hx/c  error  code [31m x y",
				"    scaffold: {slug}.md (title*, description*, owner*)",
			]) {
				assert.include(lines, needle);
			}
			assert.isTrue(lines.some((line) => line.startsWith("    scaffold: {slug}.md (title*, kind")));
			for (const line of lines) assert.notMatch(line, UNSAFE);
		}),
	);

	it.effect("human: says why the profile's code is held and which grant stands, with the command to run", () =>
		Effect.gen(function* () {
			const envelope = yield* envelopeOver("");
			const source = envelope.profile_source;
			if (source === null) throw new Error("expected a profile source");
			const held = {
				...envelope,
				profile_source: {
					...source,
					code_state: "untrusted" as const,
					held: { reason: "ungranted" as const, remedy: "okfit trust" },
					grant: { state: "absent" as const, at: null, digest_matches: null },
				},
			};
			const lines = humanContext(held);
			assert.include(lines, "profile code held: ungranted; to lift it: okfit trust");
			assert.include(lines, "profile grant: absent");
			const tracked = humanContext({
				...envelope,
				profile_source: {
					...source,
					held: null,
					grant: { state: "track" as const, at: "2026-12-20T22:00:00Z", digest_matches: false },
				},
			});
			assert.include(
				tracked,
				"profile grant: track (the profile changed since it was granted), granted 2026-12-20T22:00:00Z",
			);
			assert.isFalse(tracked.some((line) => line.startsWith("profile code held")));
		}),
	);

	it.effect(
		"human: says on the scaffold line which keys are left to add by hand, and nothing when there are none",
		() =>
			Effect.sync(() => {
				const config = {
					extensions: {},
					types: { Reference: { required: ["sources", "tags"] }, Topic: {} },
				};
				const lines = humanContext(
					contextEnvelope({
						projectRoot: "/repo",
						bundleRoot: "/repo/okf",
						configPath: null,
						profile: null,
						profileRequested: null,
						indexPath: "/repo/okf/index.md",
						indexExists: true,
						config,
						checks: [],
						configStates: [],
					}),
				).filter((line) => line.startsWith("    scaffold:"));
				assert.deepStrictEqual(lines, [
					"    scaffold: {slug}.md (title*, description*); add by hand: sources, tags",
					"    scaffold: {slug}.md (title*, description*)",
				]);
			}),
	);

	it.effect("human: prints one plain line for each new field even when the envelope was handed raw text", () =>
		Effect.sync(() => {
			// The renderer does not rely on the builder having cleaned: whatever the envelope holds is one line on a terminal.
			const built = contextEnvelope({
				projectRoot: "/repo",
				bundleRoot: "/repo/okf",
				configPath: null,
				profile: "hx",
				profileRequested: "hx",
				indexPath: "/repo/okf/index.md",
				indexExists: true,
				config: { extensions: {}, types: { Note: {} } },
				checks: [],
				configStates: [],
			});
			const note = built.types[0];
			if (note === undefined) throw new Error("expected the Note type");
			const raw = {
				...built,
				profile_source: {
					origin: "builtin" as const,
					name: "hx",
					version: HOSTILE_PROSE,
					description: HOSTILE_PROSE,
					contract: 1,
					path: HOSTILE_PROSE,
					code_state: "ran" as const,
					code_owner_note: null,
					state: "rejected" as const,
					held: null,
					grant: null,
				},
				codes: [
					{
						code: `hx/${HOSTILE_PROSE}`,
						owner: "hx",
						source: "profile" as const,
						default: "warn" as const,
						severity: "warning" as const,
						description: HOSTILE_PROSE,
					},
				],
				types: [
					{
						...note,
						origin: "both" as const,
						pending: [HOSTILE_PROSE],
						scaffold: {
							file: HOSTILE_PROSE,
							options: [{ name: HOSTILE_PROSE, description: HOSTILE_PROSE, required: true, kind: null, values: null }],
						},
					},
					{ ...note, name: "Broken", scaffold: null, scaffold_error: HOSTILE_PROSE },
					{
						...note,
						name: "Shaped",
						shape: {
							lead: "optional" as const,
							extra_sections: "allow" as const,
							order: [],
							sections: [
								{
									id: "why",
									heading: HOSTILE_PROSE,
									aliases: [],
									required: true,
									allow_empty: false,
									contains: [],
									min_links: 0,
									min_words: null,
									role: null,
								},
							],
							notes: [HOSTILE_PROSE],
						},
					},
				],
			};
			const lines = humanContext(raw);
			// control: each field is printed
			assert.isTrue(lines.some((line) => line.startsWith("profile source: builtin ")));
			assert.isTrue(lines.some((line) => line.startsWith("profile description: ")));
			assert.isTrue(lines.some((line) => line.startsWith("    scaffold: does not fit: ")));
			assert.isTrue(lines.some((line) => line.startsWith("    shape: ")));
			assert.isTrue(lines.some((line) => line.startsWith("    shape note: ")));
			assert.isTrue(lines.some((line) => line.includes("(changed here)")));
			for (const line of lines) assert.notMatch(line, UNSAFE);
		}),
	);
});
