// The fixture profile's code module. Each evaluation of this file counts itself, so a test can tell how many times
// the loader imported it.
globalThis.__okfitRecipesLoads = (globalThis.__okfitRecipesLoads ?? 0) + 1;

export default (api) => ({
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
