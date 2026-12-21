// The same module in TypeScript, erasable syntax only: Node strips the types itself.
import type { ProfileApi, ProfileModule } from "@okfit/core";

(globalThis as { __okfitRecipesTsLoads?: number }).__okfitRecipesTsLoads =
	((globalThis as { __okfitRecipesTsLoads?: number }).__okfitRecipesTsLoads ?? 0) + 1;

export default (api: ProfileApi): ProfileModule => ({
	checks: [
		api.Check.make({
			id: "recipes/photos",
			codes: ["recipes/missing-photo"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: api.Facts.Document },
			run: ({ values: { document } }) =>
				api.Effect.succeed(
					document.concept !== undefined &&
						document.concept.frontmatter.type === "Recipe" &&
						document.concept.frontmatter.photo === undefined
						? [
								api.Diagnostic.make({
									file: document.concept.path,
									code: "recipes/missing-photo",
									severity: "error",
									message: "The recipe has no photo",
								}),
							]
						: [],
				),
		}),
	],
});
