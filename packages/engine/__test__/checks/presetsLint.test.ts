import { assert, describe, it } from "@effect/vitest";
import { OkfitConfig } from "@okfit/core";
import { manifest } from "@okfit/profiles/software-project";
import { Effect } from "effect";
import type { ProjectSeed } from "../fixtures/bundles.js";
import { ENGINE_LINT_CHECKS, lintOfSeed } from "../utils/engine.js";
import { softwareProjectConfig } from "../utils/profiles.js";

// The software-project profile's docs presets, written out as a bundle and asked of the engine's lints: the profile
// package asserts the presets' shape and what its own check and the conformance tier say about them.

const docsPresets = manifest.docs_presets ?? [];
const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, softwareProjectConfig);

/** One surface of a preset, as the manifest declares it. */
type SurfaceTemplate = (typeof docsPresets)[number]["surfaces"][number];

const render = (template: SurfaceTemplate): string => {
	const lines = Object.entries(template.frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
	return `---\n${lines.join("\n")}\n---\n\n${template.body}\n`;
};

/** A minimal project bundle (an index, a Project, the surfaces index) holding a preset's surfaces under `okf/`. */
const presetSeed = (surfaces: ReadonlyArray<SurfaceTemplate>): ProjectSeed => ({
	"okf/index.md": '---\nokf_version: "0.2"\n---\n\n# Project\n\n* [t](project.md) - t.\n',
	"okf/project.md": "---\ntype: Project\nstatus: stable\ntitle: t\ndescription: A test project.\n---\n\n# t\n\nBody.\n",
	"okf/surfaces/index.md": "# Surfaces\n\n* [x](x.md) - x.\n",
	...Object.fromEntries(surfaces.map((surface) => [`okf/${surface.file}`, render(surface)])),
});

describe("the software-project manifest's docs_presets under the engine's lints", () => {
	for (const preset of docsPresets) {
		it.effect(`${preset.name}: every template lints clean`, () =>
			Effect.gen(function* () {
				const lint = yield* lintOfSeed(presetSeed(preset.surfaces), merged, ENGINE_LINT_CHECKS);
				const noisy = lint.filter((d) => d.severity === "error" || d.severity === "warning");
				assert.deepStrictEqual(noisy, []);
			}),
		);
	}

	it.effect("control: the same bundle with a Module that has no x-okfit-kind does lint", () =>
		Effect.gen(function* () {
			const preset = docsPresets[0];
			assert.isDefined(preset);
			const seed = {
				...presetSeed(preset?.surfaces ?? []),
				"okf/modules/core.md":
					"---\ntype: Module\nstatus: stable\ntitle: Core\ndescription: d\n---\n\n# Core\n\nBody.\n",
			};
			const lint = yield* lintOfSeed(seed, merged, ENGINE_LINT_CHECKS);
			assert.isTrue(lint.some((d) => d.code === "required-key-missing" && d.file === "modules/core.md"));
		}),
	);
});
