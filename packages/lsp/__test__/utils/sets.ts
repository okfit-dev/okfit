import { cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { OkfitConfig } from "@okfit/core";
import type { BundleEntry, BundleSet, BundleState } from "@okfit/engine";
import type { Scope } from "effect";
import { Effect, Option } from "effect";
import { acquireTempDir } from "./tempDir.js";

/** `__test__/fixtures/mounted-set`, resolved relative to this file rather than `process.cwd()`. */
const FIXTURES = {
	"mounted-set": fileURLToPath(new URL("../fixtures/mounted-set", import.meta.url)),
	"hostile-mount": fileURLToPath(new URL("../fixtures/hostile-mount", import.meta.url)),
} as const;

/** The set fixtures a test can copy. */
export type SetFixture = keyof typeof FIXTURES;

/**
 * Copies `__test__/fixtures/mounted-set` into a fresh `realpath`-resolved temp directory, removed in a scope
 * finalizer: the own bundle `okf`, a read checkout `knowledge` (bundles `infra` and the absent `ghost`) and a
 * read-write checkout `notes` (bundles `api` and `broken`, whose `okfit.toml` does not parse).
 */
export const copyMountedSet = (
	fixture: SetFixture = "mounted-set",
): Effect.Effect<{ readonly root: string }, never, Scope.Scope> =>
	Effect.gen(function* () {
		const root = yield* acquireTempDir("okfit-lsp-set-");
		yield* Effect.promise(() => cp(FIXTURES[fixture], root, { recursive: true }));
		return { root };
	});

/** A `BundleEntry` at `root` for a registry test that needs no disk: `over` replaces any field. */
export const entryAt = (root: string, over: Partial<BundleEntry> = {}): BundleEntry => ({
	name: "okf",
	root,
	projectRoot: "/p",
	config: OkfitConfig.DEFAULTS,
	profile: Option.none(),
	profileName: "none",
	profileProse: new Set<string>(),
	profileSources: [],
	held: undefined,
	grant: null,
	configPath: undefined,
	access: "read-write",
	state: "present",
	declaredIn: "project",
	checkout: Option.none(),
	purpose: Option.none(),
	references: new Map(),
	issues: [],
	...over,
});

/** A present entry named `name` at `root`, read-only when `access` is `read`. */
export const presentEntry = (
	name: string,
	root: string,
	access: "read" | "read-write" = "read-write",
	state: BundleState = "present",
): BundleEntry => entryAt(root, { name, access, state });

/** A `BundleSet` over `bundles`, the entry named `own` being the project's own. */
export const setOf = (bundles: ReadonlyArray<BundleEntry>, own?: string): BundleSet => ({
	projectRoot: "/p",
	repo: Option.none(),
	bundles,
	own: Option.fromNullishOr(bundles.find((entry) => entry.name === own)),
	checkouts: [],
	config: OkfitConfig.DEFAULTS,
	sources: [],
	issues: [],
});
