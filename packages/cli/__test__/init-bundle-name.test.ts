import { mkdir, writeFile } from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";
import { CliTheme } from "@effected/cli-kit";
import { BundleReadOnlyError } from "@okfit/engine";
import { Effect } from "effect";
import { makeInitProject, removeInitProject, runInit } from "./utils/initHarness.js";

describe("the bundle name okfit init refuses with", () => {
	it.effect("is the name --bundle can reach, without a bidi override its directory's name holds", () =>
		Effect.acquireUseRelease(
			Effect.promise(makeInitProject),
			(project) =>
				Effect.gen(function* () {
					// The bundle directory is `kit` and a RIGHT-TO-LEFT OVERRIDE, built from the code point so the source stays ASCII.
					const hostile = `kit${String.fromCodePoint(0x202e)}`;
					yield* Effect.promise(async () => {
						await mkdir(`${project.cwd}/bundles/shared/${hostile}`, { recursive: true });
						await writeFile(
							`${project.cwd}/custom.toml`,
							[
								"[bundle]",
								'path = "bundles/shared/kit\\u202E"',
								"",
								"[checkouts.shared]",
								'repo = "acme/shared"',
								'path = "bundles/shared"',
								'access = "read"',
								"",
							].join("\n"),
						);
					});
					const failure = yield* Effect.flip(
						runInit(project, { config: `${project.cwd}/custom.toml` }).pipe(Effect.provide(CliTheme.layerTest())),
					);
					// control: the bundle is refused as read-only, and the error names it
					assert.instanceOf(failure, BundleReadOnlyError);
					if (failure instanceof BundleReadOnlyError) assert.strictEqual(failure.bundle, "kit");
				}),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);
});
