import { assert, describe, it } from "@effect/vitest";
import { Profile } from "@okfit/core";
import { Effect, Result } from "effect";
import { BUILTIN_PROFILES } from "../src/builtin.js";
import * as SoftwareProjectModule from "../src/software-project/index.js";
import { manifest } from "../src/software-project/manifest.js";
import register from "../src/software-project/register.js";
import { api, checks } from "./utils/softwareProject.js";

describe("the software-project profile on the public contract", () => {
	it.effect("its manifest decodes through the contract's one strict decoder, unchanged", () =>
		Effect.sync(() => {
			const decoded = Profile.decodeManifest(manifest);
			if (Result.isFailure(decoded)) assert.fail(`manifest refused: ${JSON.stringify(decoded.failure)}`);
			assert.deepStrictEqual(decoded.success, manifest);
		}),
	);

	it.effect("is written for the contract this okfit writes, and is named software-project", () =>
		Effect.sync(() => {
			assert.strictEqual(manifest.profile.name, "software-project");
			assert.strictEqual(manifest.profile.contract, Profile.CONTRACT.current);
			assert.isTrue(Profile.supports(manifest.profile.contract));
		}),
	);

	it.effect("declares the three project codes at error and the two publication codes at warn and error", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(
				Object.entries(manifest.codes ?? {}).map(([name, { default: level }]) => [name, level]),
				[
					["project-missing", "error"],
					["project-multiple", "error"],
					["project-not-at-root", "error"],
					["publication-drift", "warn"],
					["publication-orphan", "error"],
				],
			);
		}),
	);

	it.effect("declares no legacy spelling: no code is lent bare", () =>
		Effect.sync(() => {
			for (const declaration of Object.values(manifest.codes ?? {})) {
				assert.deepStrictEqual(Object.keys(declaration).sort(), ["default", "description"]);
			}
			for (const name of Object.keys(manifest.codes ?? {})) {
				assert.isTrue(Profile.isNamespacedName(Profile.qualify("software-project", name)), name);
			}
		}),
	);

	it.effect("registers exactly the checks it declares, under their qualified ids, codes, scope and kind", () =>
		Effect.sync(() => {
			const registered = register(api).checks;
			assert.deepStrictEqual(
				registered.map((check) => check.id),
				["software-project/project", "software-project/publications"],
			);
			for (const [local, declaration] of Object.entries(manifest.checks ?? {})) {
				const check = checks[Profile.qualify("software-project", local)];
				assert.isDefined(check, local);
				assert.deepStrictEqual(check?.codes, Profile.resolveCodes(manifest, declaration.codes));
				assert.strictEqual(check?.scope, declaration.scope);
				assert.strictEqual(check?.kind, declaration.kind);
				assert.strictEqual(check?.source, "profile");
				assert.strictEqual(check?.status, "implemented");
			}
		}),
	);

	it.effect("is reachable at the subpath as { manifest, default register }, and the builtin list holds it once", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(Object.keys(SoftwareProjectModule).sort(), ["default", "manifest"]);
			assert.strictEqual(SoftwareProjectModule.manifest, manifest);
			assert.strictEqual(SoftwareProjectModule.default, register);
			assert.deepStrictEqual(BUILTIN_PROFILES, [{ manifest, register }]);
		}),
	);

	it.effect("is a built-in whose every code reports under source profile", () =>
		Effect.sync(() => {
			for (const name of Object.keys(manifest.codes ?? {})) {
				assert.strictEqual(Profile.reportSource(Profile.qualify("software-project", name)), "profile");
			}
		}),
	);
});
