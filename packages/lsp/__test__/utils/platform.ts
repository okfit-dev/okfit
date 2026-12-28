import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Git } from "@effected/git";
import type { GitRecorder } from "@effected/git/testing";
import type { AppDirs as AppDirsType, Xdg as XdgType } from "@effected/xdg";
import { AppDirs, Xdg, XdgPaths } from "@effected/xdg";
import type { GrantLookup } from "@okfit/engine";
import { PluginResolver, ProcessOwner, ProfileGrants, ProfileResolver, processOwnerOf } from "@okfit/engine";
import { GitHistory } from "@okfit/profiles";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import type { Path } from "effect";
import { Effect, FileSystem, Layer, Option } from "effect";
import type { Digest } from "effect/crypto";
import type { SessionRegistryServices } from "../../src/session/registry.js";

/** Layers memoize by reference; bind these once per file rather than reconstructing them per call. */
const gitHistoryTest = GitHistory.layerTest({});
const profilesTest = Layer.merge(ProfileResolver.layer({ builtins: BUILTIN_PROFILES }), PluginResolver.layer);
/** Who the user is, as `main.ts` provides it: an engine consumer that provides nothing holds all profile code. */
const ownerTest = Layer.succeed(ProcessOwner, processOwnerOf(process.getuid?.()));
/**
 * The user's profile-code grants as a test that is not about them has them: every repository granted in `track` mode, so a path
 * profile's code runs. The engine's default (and `main.ts`'s, before the user runs `okfit trust`) grants nothing.
 */
const grantsTest = Layer.succeed(ProfileGrants, {
	lookup: (root: string) =>
		Effect.succeed<GrantLookup>({ state: "track", root, owner: null, covers: new Map(), at: "2026-12-20T22:00:00Z" }),
});

/**
 * `configGet` always answers `Option.none()`: the real production shape of
 * "no git identity configured" (`Derivation.generatedBy` resolves
 * `HumanActorUnresolvedError`, a typed failure) -- not
 * `Git.layerTest({})`'s own unstubbed-method die, which models a test
 * double's own bug, never a production outcome.
 */
const gitTest = Git.layerTest({
	configGet: () => Effect.succeed(Option.none()),
});

/**
 * The identity a git checkout serves back for {@link testPlatformWithIdentity}: local part
 * `fixture-author`, matching every fixture's own `generated.by`/`verified[].by`
 * (`"human:fixture-author"`, `Derivation.humanActorId`'s email-local-part rule).
 */
const FIXTURE_IDENTITY_EMAIL = "fixture-author@example.com";
const FIXTURE_IDENTITY_NAME = "Fixture Author";

/** `configGet("user.name"|"user.email")` answers the fixture identity; every other override dies, same as `Git.layerTest({})`. */
const gitIdentityTest = Git.layerTest({
	configGet: (_cwd, key) => {
		if (key === "user.email") return Effect.succeed(Option.some(FIXTURE_IDENTITY_EMAIL));
		if (key === "user.name") return Effect.succeed(Option.some(FIXTURE_IDENTITY_NAME));
		return Effect.succeed(Option.none());
	},
});

/** `configGet` dies instead of failing typed -- the positive control that a `Git` defect propagates rather than reading as "no identity". */
const gitConfigGetDiesTest = Git.layerTest({
	configGet: () => Effect.die(new Error("okfit-lsp test: Git.configGet defect")),
});

/** Fresh, per-call temp XDG directories, mirroring `packages/engine/__test__/config/resolve.test.ts:19-34`. */
const testEnv = (
	options: { readonly home?: string; readonly grants?: Layer.Layer<never> } = {},
): Layer.Layer<
	AppDirsType | XdgType | FileSystem.FileSystem | Path.Path | Digest.Digest | ProfileResolver | PluginResolver
> => {
	const home = options.home ?? mkdtempSync(join(tmpdir(), "okfit-lsp-xdg-"));
	const testXdg: Layer.Layer<XdgType> = Xdg.layerFrom(
		XdgPaths.make({
			home,
			configHome: join(home, ".config"),
			dataHome: join(home, ".local", "share"),
			cacheHome: join(home, ".cache"),
			stateHome: join(home, ".local", "state"),
			configDirs: [],
			dataDirs: [],
		}),
	);

	return AppDirs.layer({ namespace: "okfit" }).pipe(
		Layer.provideMerge(testXdg),
		Layer.provideMerge(
			Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, profilesTest, ownerTest, options.grants ?? grantsTest),
		),
	);
};

/**
 * As {@link testPlatform}, but the XDG directories are under `home` (so the data directory, `<home>/.local/share/okfit`, is known to the
 * test) and the user's profile-code grants are `grants`: the layer a test about grants flips between two answers.
 *
 * @public
 */
export const testPlatformWithGrants = (
	home: string,
	grants: Layer.Layer<never>,
): Layer.Layer<SessionRegistryServices> => Layer.mergeAll(testEnv({ home, grants }), gitTest, gitHistoryTest);

/**
 * `SessionRegistryServices` over fresh, per-call temp XDG directories.
 * `configGet` always answers `Option.none()`, so `Derivation.generatedBy`
 * fails its typed `HumanActorUnresolvedError` -- `@okfit/lsp`'s own
 * actor-resolution helpers catch that and answer `Option.none()`, so this
 * layer alone already proves "no git identity to derive an actor from".
 *
 * @public
 */
export const testPlatform = (): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(testEnv(), gitTest, gitHistoryTest);

/**
 * As {@link testPlatform}, but `configGet("user.name"|"user.email")`
 * resolves to a real identity (`Derivation.generatedBy` resolves
 * `"human:fixture-author"`) -- the positive control for a code action whose
 * title or edit depends on the resolved actor. Layers memoize by reference:
 * bind this once per file rather than reconstructing it per call.
 *
 * @public
 */
export const testPlatformWithIdentity = (): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(testEnv(), gitIdentityTest, gitHistoryTest);

/**
 * `Git` as live git answers in a bundle in a temp directory: every member that needs a repository (`repoRoot` among
 * them) fails `NotARepositoryError`. The merged `configGet` answers no value, as it does for an unset key.
 */
const gitOutsideRepositoryTest = Git.layerNotARepository({
	configGet: () => Effect.succeed(Option.none()),
});

/**
 * As {@link testPlatform}, but `Git` fails `NotARepositoryError` from every member that needs a repository, `repoRoot`
 * included, instead of dying unstubbed: the shape of a bundle outside any git work tree, so a full-tier validation
 * that reaches the git-derived provenance lint (a concept with `generated` and no recorded digest) finds nothing to
 * derive, as it does in a temp directory.
 *
 * @public
 */
export const testPlatformOutsideRepository = (): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(testEnv(), gitOutsideRepositoryTest, gitHistoryTest);

/**
 * As {@link testPlatform}, but over the real `Git` and `GitHistory` (the production layers): the only way a test can
 * show what a checkout's own git config does. A test using it sets `scratchGitEnv` first.
 */
export const testPlatformWithRealGit = (): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(Git.layer, GitHistory.layer).pipe(Layer.provideMerge(Layer.mergeAll(testEnv(), NodeServices.layer)));

/**
 * As {@link testPlatform}, but `configGet` dies instead of failing typed:
 * the positive control that a `Git` defect (a subprocess crash, say)
 * propagates out of `Derivation.generatedBy` and its callers rather than
 * being read as "no identity to resolve".
 *
 * @public
 */
export const testPlatformWithGitDefect = (): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(testEnv(), gitConfigGetDiesTest, gitHistoryTest);

/**
 * As {@link testPlatformWithIdentity}, but every `Git` call is recorded on `recorder`: read the identity lookups back
 * with {@link identityReads}, so a test can assert how many human-actor resolutions a feature made.
 *
 * @public
 */
export const testPlatformCountingIdentity = (recorder: GitRecorder): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(
		testEnv(),
		recorder.layerTest({
			configGet: (_cwd, key) => {
				if (key === "user.email") return Effect.succeed(Option.some(FIXTURE_IDENTITY_EMAIL));
				if (key === "user.name") return Effect.succeed(Option.some(FIXTURE_IDENTITY_NAME));
				return Effect.succeed(Option.none());
			},
		}),
		gitHistoryTest,
	);

/**
 * How many `configGet("user.email")` calls `recorder` saw: one per human-actor resolution (`Derivation.generatedBy`
 * reads `user.email` exactly once).
 *
 * @public
 */
export const identityReads = (recorder: GitRecorder): number =>
	recorder.callsTo("configGet").filter(([, key]) => key === "user.email").length;

/**
 * As {@link testPlatform}, but every `open`, `readFile` and `realPath` of a path runs `before(path, operation)` first (a test
 * changing the file on disk at a chosen read). The loader, the core confined read and a confined
 * `AtomicFile.readText` (since @effected/files 0.13) all `open` a file; an unconfined `readText` reads through `readFile`.
 * Test-only.
 */
export const testPlatformWithReadHook = (
	before: (path: string, operation: "open" | "readFile" | "realPath") => void,
): Layer.Layer<SessionRegistryServices> => {
	const base = testPlatform();
	const hooked = Layer.effect(
		FileSystem.FileSystem,
		Effect.map(
			FileSystem.FileSystem,
			(fs): FileSystem.FileSystem => ({
				...fs,
				open: (path, options) => {
					before(path, "open");
					return fs.open(path, options);
				},
				readFile: (path) => {
					before(path, "readFile");
					return fs.readFile(path);
				},
				realPath: (path) => {
					before(path, "realPath");
					return fs.realPath(path);
				},
			}),
		),
	);
	return Layer.provideMerge(hooked, base);
};

/**
 * As {@link testPlatform}, but git lists `files` as untracked in the project, and `recorder` holds each call: what a test of
 * the documents outside every bundle counts.
 *
 * @public
 */
export const testPlatformListing = (
	recorder: GitRecorder,
	files: ReadonlyArray<string>,
): Layer.Layer<SessionRegistryServices> =>
	Layer.mergeAll(
		testEnv(),
		recorder.layerTest({
			configGet: () => Effect.succeed(Option.none()),
			lsFiles: () => Effect.succeed([]),
			untrackedFiles: () => Effect.succeed([...files]),
			checkIgnore: () => Effect.succeed([]),
		}),
		gitHistoryTest,
	);
