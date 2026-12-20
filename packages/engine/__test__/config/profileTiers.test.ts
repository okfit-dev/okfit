import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Option, Path } from "effect";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { withDir } from "../utils/git.js";
import { ResolvingPlatform } from "../utils/platform.js";
import { testProfiles } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

/** A code module that counts its own evaluations under `key` on `globalThis`. */
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;

const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';

/** A config file named by `resolver` whose `[bundle.profile]` is `profile`. */
const winner = (
	resolver: string,
	path: string,
	profile: string | { readonly path?: string; readonly package?: string },
): ProjectConfigFile => ({
	path,
	resolver,
	value: { extensions: {}, bundle: { profile }, profiles: { allow_code: true } },
});

const input = (cwd: string, explicit: Option.Option<string> = Option.none()) => ({
	pathArg: Option.none<string>(),
	explicitConfigPath: explicit,
	cwd,
});

/** No file system at all: reading through it dies, so a refusal that touches the disk is a defect. */
const dying = Layer.mergeAll(
	Path.layer,
	MemoryFileSystem.layerDying,
	NodeCrypto.layerDigest,
	testProfiles,
	Git.layerTest(),
);

describe("a profile by path or package is named only by a project's config", () => {
	for (const [resolver, label] of [
		["xdg", "an xdg config"],
		["native", "a native config"],
		["system", "a system config"],
	] as const) {
		it.effect(`${label} that names a path profile is refused without touching the file system`, () =>
			Effect.gen(function* () {
				const resolved = yield* resolveProjectConfigFrom(
					input("/repo"),
					Option.some(winner(resolver, "/home/u/.config/okfit/config.toml", { path: "prof" })),
					Option.none(),
				).pipe(Effect.provide(dying));
				assert.isTrue(Option.isNone(resolved.profile));
				assert.strictEqual(resolved.profileFindings.length, 1);
				assert.strictEqual(resolved.profileFindings[0]?.code, "profile-unloadable");
				assert.include(resolved.profileFindings[0]?.message ?? "", "can only be named by a project's config");
				assert.include(resolved.profileFindings[0]?.message ?? "", 'path "prof"');
			}),
		);
	}

	it.effect("a package profile named from a user-tier config is refused the same way", () =>
		Effect.gen(function* () {
			const resolved = yield* resolveProjectConfigFrom(
				input("/repo"),
				Option.some(winner("xdg", "/home/u/.config/okfit/config.toml", { package: "@acme/p" })),
				Option.none(),
			).pipe(Effect.provide(dying));
			assert.isTrue(Option.isNone(resolved.profile));
			assert.include(resolved.profileFindings[0]?.message ?? "", "can only be named by a project's config");
		}),
	);

	it.effect("the repository the user stands in is never imported from: the module in cwd does not run", () =>
		withDir("okfit-tiers-", (dir) =>
			Effect.gen(function* () {
				const key = `__okfit_${randomUUID().replaceAll("-", "")}`;
				// the project file is a real file: whose it is, is part of what lets its profile's code run
				yield* writeTree(dir, {
					"okfit.toml": "",
					"prof/okfit-profile.toml": MANIFEST,
					"prof/checks.js": counting(key),
				});
				const resolved = yield* resolveProjectConfigFrom(
					input(dir),
					Option.some(winner("xdg", join(dir, "xdg/okfit/config.toml"), { path: "prof" })),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				assert.isTrue(Option.isNone(resolved.profile));
				assert.strictEqual(resolved.profileFindings[0]?.code, "profile-unloadable");
				assert.strictEqual(loadsOf(key), 0);
				// control: the same table named by a project-tier config does load and run the module
				const own = yield* resolveProjectConfigFrom(
					input(dir),
					Option.some(winner("project", join(dir, "okfit.toml"), { path: "prof" })),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				assert.isTrue(Option.isSome(own.profile));
				assert.strictEqual(loadsOf(key), 1);
				// control: an explicit --config names a project's config, whatever the file is called
				const explicit = join(dir, "custom.toml");
				const named = yield* resolveProjectConfigFrom(
					input(dir, Option.some(explicit)),
					Option.some(winner("explicit", explicit, { path: "prof" })),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				assert.isTrue(Option.isSome(named.profile));
			}),
		),
	);

	it.effect("a built-in profile named by name from a user-tier config still loads", () =>
		Effect.gen(function* () {
			const resolved = yield* resolveProjectConfigFrom(
				input("/repo"),
				Option.some(winner("xdg", "/home/u/.config/okfit/config.toml", "software-project")),
				Option.none(),
			).pipe(Effect.provide(dying));
			assert.strictEqual(Option.getOrThrow(resolved.profile).name, "software-project");
			assert.deepStrictEqual(resolved.profileFindings, []);
		}),
	);
});
