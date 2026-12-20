import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeServeHarness } from "../utils/harness.js";
import { addPathProfile, loadsOf, uniqueKey } from "../utils/pathProfile.js";

// An editor whose workspace the user has not trusted tells the server so at `initialize`; the server then holds the code of
// every path or package profile, whatever the project's config says, and says why. Only an absent `workspaceTrusted` or a
// boolean `true` is trusted: a server that cannot read what the editor said holds the code, it does not run it.

const OPEN = "okf/modules/alpha.md";

describe("a workspace in restricted mode", () => {
	it.live(
		"holds the code of a profile the project allows, with a finding that names restricted mode",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ initializationOptions: { workspaceTrusted: false } });
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				const config = yield* h.drainUntil(
					(publish) =>
						publish.uri === h.uriOf(".okfit.toml") &&
						publish.diagnostics.some((diagnostic) => diagnostic.code === "profile-code-skipped"),
					"20 seconds",
				);
				const skipped = config.diagnostics.filter((diagnostic) => diagnostic.code === "profile-code-skipped");
				assert.lengthOf(skipped, 1);
				assert.include(String(skipped[0]?.message), "restricted mode");
				assert.strictEqual(loadsOf(key), 0);
			}),
		60_000,
	);

	it.live(
		"holds the code for any workspaceTrusted that is present and is not true: false, a string, a number, an object, null",
		() =>
			Effect.gen(function* () {
				for (const workspaceTrusted of [false, "false", "true", 0, 1, {}, null]) {
					const key = uniqueKey();
					const h = yield* makeServeHarness({ initializationOptions: { workspaceTrusted } });
					yield* addPathProfile(h.root, key);
					yield* h.initialize;
					yield* h.open(OPEN);
					const config = yield* h.drainUntil(
						(publish) =>
							publish.uri === h.uriOf(".okfit.toml") &&
							publish.diagnostics.some((diagnostic) => diagnostic.code === "profile-code-skipped"),
						"20 seconds",
					);
					assert.include(
						String(config.diagnostics.find((diagnostic) => diagnostic.code === "profile-code-skipped")?.message),
						"restricted mode",
						JSON.stringify(workspaceTrusted),
					);
					assert.strictEqual(loadsOf(key), 0, JSON.stringify(workspaceTrusted));
				}
			}),
		180_000,
	);

	it.live(
		"runs the code of the same project when the option is absent, and when it says the workspace is trusted",
		() =>
			Effect.gen(function* () {
				for (const initializationOptions of [{}, { workspaceTrusted: true }]) {
					const key = uniqueKey();
					const h = yield* makeServeHarness({ initializationOptions });
					yield* addPathProfile(h.root, key);
					yield* h.initialize;
					yield* h.open(OPEN);
					yield* h.drainUntil(
						(publish) =>
							publish.uri === h.uriOf(OPEN) && publish.diagnostics.some((diagnostic) => diagnostic.code === "wp/note"),
						"20 seconds",
					);
					assert.strictEqual(loadsOf(key), 1, JSON.stringify(initializationOptions));
				}
			}),
		90_000,
	);
});
