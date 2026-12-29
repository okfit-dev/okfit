import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { makeServeHarness, notify } from "../utils/harness.js";
import { WATCHING_CLIENT, loadsOf, realOf, rewrite, uniqueKey } from "../utils/pathPlugin.js";

// The project's own markdown rules in the editor: their module is watched and gated as a plugin's is, and a bad edit of it
// leaves the rules that loaded last in force.

const OPEN = "okf/modules/alpha.md";
const CODE = "markdown/own-heading";

/** A module that counts its import under `key` and reports each `# ` heading with `detail`, under the name `name`. */
const moduleText = (key: string, detail: string, name = "own-heading"): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;
export default { names: [${JSON.stringify(name)}], description: "Own", tags: ["project"], check: ({ source, diagnostic }, report) => {
	for (const { index } of source.matchAll(/^# /gm)) report(diagnostic({ at: { offset: index, length: 1 }, range: true, detail: ${JSON.stringify(detail)} }));
} };
`;

const addRules = (root: string, text: string) =>
	Effect.promise(async () => {
		await mkdir(join(root, "rules"), { recursive: true });
		await writeFile(join(root, "rules", "package.json"), '{ "type": "module" }\n', "utf8");
		await writeFile(join(root, "rules", "own.js"), text, "utf8");
		await appendFile(
			join(root, ".okfit.toml"),
			'\n[lint.markdown]\nown_heading = "warn"\n\n[markdown.custom_rules.own]\nmodule = "rules/own.js"\nfiles = ["**/*.md"]\n',
		);
	});

describe("a project's own markdown rules in the language server", () => {
	it.live(
		"run because the config names them, follow an edit of their module, and outlive a bad one",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest("client/registerCapability", () => null);
				h.onServerRequest("client/unregisterCapability", () => null);
				const watched = (file: string) =>
					notify(h.client, "workspace/didChangeWatchedFiles", {
						changes: [{ uri: LspUri.fromPath(file, URI_OPTIONS), type: 2 }],
					});
				const until = (relative: string, code: string, says: string) =>
					h.drainUntil(
						(publish) =>
							publish.uri === h.uriOf(relative) &&
							publish.diagnostics.some((one) => one.code === code && one.message.includes(says)),
						"20 seconds",
					);
				yield* addRules(h.root, moduleText(key, "first text"));
				yield* h.initialize;
				yield* h.open(OPEN);

				yield* until(OPEN, CODE, "first text");
				assert.strictEqual(loadsOf(key), 1);

				const module = yield* realOf(join(h.root, "rules", "own.js"));
				yield* rewrite(module, moduleText(key, "second text"));
				yield* watched(module);
				yield* until(OPEN, CODE, "second text");

				// A name of a built-in rule: refused, said on the config, and the second text's rules go on.
				yield* rewrite(module, moduleText(key, "third text", "MD009"));
				yield* watched(module);
				yield* until(".okfit.toml", "markdown-rules-unloadable", "the rules that loaded last stay in force");
				for (const publish of yield* h.pollPublished) {
					if (publish.uri !== h.uriOf(OPEN)) continue;
					assert.isTrue(publish.diagnostics.some((one) => one.message.includes("second text")));
				}
				yield* h.change(OPEN, "---\ntype: Module\ntitle: Alpha\ndescription: A.\n---\n\n# Alpha again\n");
				yield* until(OPEN, CODE, "second text");
			}),
		90_000,
	);
});
