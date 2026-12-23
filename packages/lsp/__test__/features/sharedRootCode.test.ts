import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import type { GrantLookup } from "@okfit/engine";
import { ProfileGrants } from "@okfit/engine";
import { Effect, Layer } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import { CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import type { Published } from "../utils/harness.js";
import { notify, request } from "../utils/harness.js";
import { MANIFEST, WATCHING_CLIENT, loadsOf, moduleText, uniqueKey } from "../utils/pathProfile.js";
import { testPlatformWithGrants } from "../utils/platform.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

// A mounted bundle whose profile has code, in a window that also has the checkout open as a folder of its own: the code runs
// only when no folder that serves the bundle holds it, whichever folder comes first and whoever's own bundle it is.

const KNOWLEDGE = "mounts/knowledge";
const INFRA = `${KNOWLEDGE}/infra`;
const CONCEPT = `${INFRA}/decisions/shared.md`;
/** The one finding of the profile's code. */
const NOTE = "wp/note";
const ORDERS = [
	["", KNOWLEDGE],
	[KNOWLEDGE, ""],
] as const;

interface Allows {
	/** The project's `[profiles] allow_code`. */
	readonly allowCode?: boolean;
	/** The project's `trusted` on the checkout. */
	readonly trusted?: boolean;
	readonly projectGranted?: boolean;
	readonly checkoutGranted?: boolean;
	/** The profile the bundle's own `okfit.toml` names, which is the project's view of it: `prof`, unless it is to be one that does not load. */
	readonly mountedProfile?: string;
}

const start = (folders: ReadonlyArray<string>, allows: Allows) =>
	Effect.gen(function* () {
		const key = uniqueKey();
		const home = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-lsp-grants-")));
		const granted = { project: allows.projectGranted ?? true, checkout: allows.checkoutGranted ?? true };
		const grants = Layer.succeed(ProfileGrants, {
			lookup: (root: string) =>
				Effect.sync((): GrantLookup => {
					const holds = root.endsWith("/knowledge") ? granted.checkout : granted.project;
					return {
						state: holds ? "track" : "absent",
						root,
						owner: null,
						covers: new Map(),
						at: holds ? "2026-12-20T22:00:00Z" : null,
					};
				}),
		});
		const h = yield* makeSetHarnessWith({
			folders,
			clientCapabilities: WATCHING_CLIENT,
			platform: testPlatformWithGrants(home, grants),
			prepare: (root) =>
				Effect.promise(async () => {
					const prof = join(root, INFRA, "prof");
					await mkdir(join(root, ".git"));
					await mkdir(join(root, KNOWLEDGE, ".git"));
					await mkdir(prof);
					await writeFile(join(prof, "okfit-profile.toml"), MANIFEST);
					await writeFile(join(prof, "checks.js"), moduleText(key).replaceAll('"Module"', '"Decision"'));
					await writeFile(join(prof, "package.json"), '{ "type": "module" }\n');
					await writeFile(
						join(root, INFRA, "okfit.toml"),
						`[bundle.profile]\npath = "${allows.mountedProfile ?? "prof"}"\n`,
					);
					await writeFile(
						join(root, KNOWLEDGE, "okfit.toml"),
						'[profiles]\nallow_code = true\n\n[bundle]\npath = "infra"\n\n[bundle.profile]\npath = "infra/prof"\n',
					);
					const project = join(root, ".config/okfit.toml");
					const text = await readFile(project, "utf8");
					const mounted = `path = "${KNOWLEDGE}"\n`;
					assert.include(text, mounted);
					await writeFile(project, text.replace(mounted, `${mounted}trusted = ${allows.trusted ?? true}\n`));
					await appendFile(project, `\n[profiles]\nallow_code = ${allows.allowCode ?? true}\n`);
				}),
		});
		h.onServerRequest("client/registerCapability", () => null);
		h.onServerRequest("client/unregisterCapability", () => null);
		yield* request(h.client, CONCEPTS_REQUEST, {});
		yield* h.open(CONCEPT);
		return { h, key, granted, home };
	});

/** Asks what a client asks again and again, then waits for all that was scheduled: the last publish of every file. */
const settled = (h: SetHarness) =>
	Effect.gen(function* () {
		for (let round = 0; round < 3; round++) {
			yield* request(h.client, CONCEPTS_REQUEST, {});
			yield* request(h.client, BUNDLES_REQUEST, {});
		}
		yield* request(h.client, "shutdown", undefined);
		return new Map((yield* h.pollPublished).map((published) => [published.uri, published.diagnostics]));
	});

const ran = (diagnostics: Published["diagnostics"] | undefined) =>
	(diagnostics ?? []).some((diagnostic) => diagnostic.code === NOTE);

/** Each reason a window gives for profile code that did not run, by the config file it is shown on. */
const heldIn = (h: SetHarness, published: ReadonlyMap<string, Published["diagnostics"]>) =>
	[...published]
		.flatMap(([uri, diagnostics]) =>
			diagnostics
				.filter((diagnostic) => diagnostic.code === "profile-code-skipped")
				.map((diagnostic) => [
					uri.replace(`${h.uriOf("")}`, "").replace(/^\//, ""),
					(diagnostic as { data?: { held?: { reason?: string } } }).data?.held?.reason,
				]),
		)
		.sort();

describe("the profile code of a bundle that is one folder's own and another folder's mount", () => {
	const cases: ReadonlyArray<{
		readonly name: string;
		readonly allows: Allows;
		readonly held: ReadonlyArray<readonly [string, string]>;
		readonly loads: number;
	}> = [
		{
			name: "the project allows it, the checkout is not granted",
			allows: { checkoutGranted: false },
			held: [[`${KNOWLEDGE}/okfit.toml`, "ungranted"]],
			loads: 1,
		},
		{
			name: "the project does not trust the checkout, the checkout is granted",
			allows: { trusted: false },
			held: [[`${INFRA}/okfit.toml`, "checkout"]],
			loads: 1,
		},
		{
			name: "the project says allow_code = false, the checkout is granted",
			allows: { allowCode: false },
			held: [[`${INFRA}/okfit.toml`, "config-false"]],
			loads: 1,
		},
		{ name: "both allow it", allows: {}, held: [], loads: 1 },
	];
	for (const folders of ORDERS) {
		it.live(
			`does not run when the profile the project's view names does not load (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const { h } = yield* start(folders, { mountedProfile: "missing" });
					const published = yield* settled(h);
					assert.isFalse(ran(published.get(h.uriOf(CONCEPT))));
					assert.include(
						(published.get(h.uriOf(`${INFRA}/okfit.toml`)) ?? []).map((diagnostic) => diagnostic.code),
						"profile-unloadable",
					);
				}).pipe(Effect.scoped),
			60_000,
		);
	}
	for (const folders of ORDERS) {
		const order = JSON.stringify(folders);
		for (const { name, allows, held, loads } of cases) {
			it.live(
				`${held.length === 0 ? "runs" : "is held"} when ${name} (folders ${order})`,
				() =>
					Effect.gen(function* () {
						const { h, key } = yield* start(folders, allows);
						const published = yield* settled(h);
						assert.strictEqual(ran(published.get(h.uriOf(CONCEPT))), held.length === 0);
						assert.deepStrictEqual<unknown>(heldIn(h, published), held);
						// The known limit: a folder that allows the code imports the module for its own resolution all the same.
						assert.strictEqual(loadsOf(key), loads);
					}).pipe(Effect.scoped),
				60_000,
			);
		}

		it.live(
			`follows a grant of either folder that is withdrawn and given again while the editor is open (folders ${order})`,
			() =>
				Effect.gen(function* () {
					const { granted, h, home } = yield* start(folders, {});
					const until = (expected: boolean) =>
						h.drainUntil(
							(published) => published.uri === h.uriOf(CONCEPT) && ran(published.diagnostics) === expected,
							"20 seconds",
						);
					const flip = (change: Partial<typeof granted>) =>
						Effect.gen(function* () {
							Object.assign(granted, change);
							yield* notify(h.client, "workspace/didChangeWatchedFiles", {
								changes: [
									{
										uri: LspUri.fromPath(join(home, ".local/share/okfit/profile-grants.json"), URI_OPTIONS),
										type: 1,
									},
								],
							});
						});
					yield* until(true);
					for (const folder of ["checkout", "project"] as const) {
						yield* flip({ [folder]: false });
						yield* until(false);
						yield* flip({ [folder]: true });
						yield* until(true);
					}
					yield* flip({ checkout: false });
					yield* until(false);
					// It stays so, whatever is asked again.
					const published = yield* settled(h);
					const last = published.get(h.uriOf(CONCEPT));
					if (last !== undefined) assert.isFalse(ran(last));
				}).pipe(Effect.scoped),
			60_000,
		);
	}
});
