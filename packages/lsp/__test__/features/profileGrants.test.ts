import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import type { GrantLookup } from "@okfit/engine";
import { ProfileGrants } from "@okfit/engine";
import { Effect, Layer, Ref } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { makeServeHarness, notify } from "../utils/harness.js";
import { WATCHING_CLIENT, addPathProfile, loadsOf, rewrite, uniqueKey } from "../utils/pathProfile.js";
import { testPlatformWithGrants } from "../utils/platform.js";

// The user's profile-code grants as the language server sees them: a repository nobody granted keeps its profile's code held,
// the finding carries the reason a program can match, and the next grants-file event judges the profile again.

const OPEN = "okf/modules/alpha.md";
const REGISTER = "client/registerCapability";
const UNREGISTER = "client/unregisterCapability";

const grantOf = (state: GrantLookup["state"], root: string): GrantLookup => ({
	state,
	root,
	owner: null,
	covers: new Map(),
	at: state === "track" ? "2026-12-20T22:00:00Z" : null,
});

describe("profile-code grants in the language server", () => {
	it.live(
		"holds the code of an ungranted repository, and a grants-file event runs it once granted",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const home = mkdtempSync(join(tmpdir(), "okfit-lsp-grants-"));
				const state = yield* Ref.make<GrantLookup["state"]>("absent");
				const grants = Layer.succeed(ProfileGrants, {
					lookup: (root: string) => Effect.map(Ref.get(state), (current) => grantOf(current, root)),
				});
				const h = yield* makeServeHarness({
					clientCapabilities: WATCHING_CLIENT,
					platform: testPlatformWithGrants(home, grants),
				});
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				// held: the finding names the reason and the command, in its data too, and the module was never imported
				const held = yield* h.drainUntil(
					(publish) => publish.diagnostics.some((diagnostic) => diagnostic.code === "profile-code-skipped"),
					"20 seconds",
				);
				const skipped = held.diagnostics.find((diagnostic) => diagnostic.code === "profile-code-skipped");
				assert.include(skipped?.message ?? "", "run `okfit trust` in");
				assert.deepStrictEqual((skipped as { data?: { held?: unknown } } | undefined)?.data?.held, {
					reason: "ungranted",
					remedy: "okfit trust",
				});
				assert.strictEqual(loadsOf(key), 0);
				// the user runs `okfit trust`: the grants file changes, and the server judges the profile again
				yield* Ref.set(state, "track");
				yield* notify(h.client, "workspace/didChangeWatchedFiles", {
					changes: [
						{
							uri: LspUri.fromPath(join(home, ".local", "share", "okfit", "profile-grants.json"), URI_OPTIONS),
							type: 1,
						},
					],
				});
				yield* h.drainUntil(
					(publish) =>
						publish.uri === h.uriOf(OPEN) && publish.diagnostics.some((diagnostic) => diagnostic.code === "wp/note"),
					"20 seconds",
				);
				assert.strictEqual(loadsOf(key), 1);
			}),
		60_000,
	);

	it.live(
		"watches the user's own config, and an allow_code = false written there holds the code without an edit in the project",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const home = mkdtempSync(join(tmpdir(), "okfit-lsp-grants-"));
				const grants = Layer.succeed(ProfileGrants, {
					lookup: (root: string) => Effect.succeed(grantOf("track", root)),
				});
				const h = yield* makeServeHarness({
					clientCapabilities: WATCHING_CLIENT,
					platform: testPlatformWithGrants(home, grants),
				});
				const registered: Array<string> = [];
				h.onServerRequest(REGISTER, (params) => {
					registered.push(JSON.stringify(params));
					return null;
				});
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				const noteOf = (publish: { readonly uri: string; readonly diagnostics: ReadonlyArray<{ code?: unknown }> }) =>
					publish.uri === h.uriOf(OPEN) && publish.diagnostics.some((diagnostic) => diagnostic.code === "wp/note");
				yield* h.drainUntil(noteOf, "20 seconds");
				const config = join(home, ".config", "okfit", "config.toml");
				assert.include(registered.at(-1) ?? "", JSON.stringify(LspUri.fromPath(dirname(config), URI_OPTIONS)));
				mkdirSync(dirname(config), { recursive: true });
				yield* rewrite(config, "[profiles]\nallow_code = false\n");
				yield* notify(h.client, "workspace/didChangeWatchedFiles", {
					changes: [{ uri: LspUri.fromPath(config, URI_OPTIONS), type: 1 }],
				});
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && !noteOf(publish), "20 seconds");
				assert.strictEqual(loadsOf(key), 1);
			}),
		60_000,
	);

	it.live(
		"a working repository whose .git is a link holds the code with the reason repository-marker and no command to run",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const home = mkdtempSync(join(tmpdir(), "okfit-lsp-grants-"));
				// a grant covers the root, so the only hold left is the one the repository marker makes
				const grants = Layer.succeed(ProfileGrants, {
					lookup: (root: string) => Effect.succeed(grantOf("track", root)),
				});
				const h = yield* makeServeHarness({
					clientCapabilities: WATCHING_CLIENT,
					platform: testPlatformWithGrants(home, grants),
				});
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				mkdirSync(join(home, "gitdir"), { recursive: true });
				symlinkSync(join(home, "gitdir"), join(h.root, ".git"));
				yield* h.initialize;
				yield* h.open(OPEN);
				const held = yield* h.drainUntil(
					(publish) => publish.diagnostics.some((diagnostic) => diagnostic.code === "profile-code-skipped"),
					"20 seconds",
				);
				const skipped = held.diagnostics.find((diagnostic) => diagnostic.code === "profile-code-skipped");
				assert.deepStrictEqual((skipped as { data?: { held?: unknown } } | undefined)?.data?.held, {
					reason: "repository-marker",
					remedy: null,
				});
				assert.strictEqual(loadsOf(key), 0);
			}),
		60_000,
	);
});
