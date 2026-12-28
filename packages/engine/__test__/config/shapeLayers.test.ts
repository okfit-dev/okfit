import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { withDir } from "../utils/git.js";
import { resolvedAt, writeTree } from "../utils/set.js";

// The resolver merges the project file and the local file before it applies the profile. `shape = false` in the project
// file and a table in the local file must still start from nothing.

const PLUGIN = `export default {
	contract: 1,
	name: "shapes",
	types: { Decision: { description: "A choice.", shape: { sections: { context: { heading: "Context" } } } } },
	profiles: { home: { description: "The shapes." } },
};
`;
const PROJECT = '[bundle]\npath = "okf"\nprofile = "shapes/home"\n\n[plugins.shapes]\npath = "tools/shapes.js"\n';
const LOCAL = '[types.Decision.shape.sections.why]\nheading = "Why"\n';

const sectionsAt = (project: string) =>
	withDir("okfit-shape-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, {
				"package.json": '{ "type": "module" }\n',
				"tools/shapes.js": PLUGIN,
				"okfit.toml": project,
				"okfit.local.toml": LOCAL,
				"okf/index.md": "# Okf\n",
			});
			const shape = (yield* resolvedAt(dir)).config.types?.Decision?.shape;
			return typeof shape === "object" ? Object.keys(shape.sections ?? {}).sort() : shape;
		}),
	);

describe("a shape across a profile, the project file and the local file", () => {
	it.effect("shape = false in the project file drops the profile's sections under a local table", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* sectionsAt(`${PROJECT}\n[types.Decision]\nshape = false\n`), ["why"]);
		}),
	);

	it.effect("control: without it, the local table adds to the profile's", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* sectionsAt(PROJECT), ["context", "why"]);
		}),
	);
});
