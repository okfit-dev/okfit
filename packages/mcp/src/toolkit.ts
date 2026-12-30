import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { LoadedBundle } from "@okfit/core";
import type { Distribution, GitHistory, PluginResolver } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Option, Ref, Semaphore } from "effect";
import { Toolkit } from "effect/ai";
import type { Digest } from "effect/crypto";
import { ConceptRegistry } from "./internal/conceptRegistry.js";
import { OwnBundleLoaded } from "./internal/servedSet.js";
import { applyGeneratedStampsTool, handleApplyGeneratedStamps } from "./tools/applyGeneratedStamps.js";
import { applyLintFixesTool, handleApplyLintFixes } from "./tools/applyLintFixes.js";
import { applyMigrationFixesTool, handleApplyMigrationFixes } from "./tools/applyMigrationFixes.js";
import { conceptNeighbors, handleConceptNeighbors } from "./tools/conceptNeighbors.js";
import { describeVocabulary, handleDescribeVocabulary } from "./tools/describeVocabulary.js";
import { findStyleRules, handleFindStyleRules } from "./tools/findStyleRules.js";
import { getConcept, handleGetConcept } from "./tools/getConcept.js";
import { handleLintText, lintText } from "./tools/lintText.js";
import { handleListBundles, listBundles } from "./tools/listBundles.js";
import { handleListConcepts, listConcepts } from "./tools/listConcepts.js";
import { handleStaleReport, staleReport } from "./tools/staleReport.js";
import { handleValidateBundle, validateBundle } from "./tools/validateBundle.js";

/**
 * The twelve tools: nine read-only (N-10), `apply_migration_fixes`, which
 * writes the two safe OKF migration fixes, `apply_lint_fixes`, which writes the safe lint fixes, and
 * `apply_generated_stamps`, which refreshes `generated` stamps. The order here is the tool set's
 * own order; `agents/okf-docs.md`'s `tools:` allowlist mirrors the read
 * tools.
 *
 * @internal
 */
export const OkfitToolkit = Toolkit.make(
	listBundles,
	describeVocabulary,
	findStyleRules,
	listConcepts,
	getConcept,
	conceptNeighbors,
	staleReport,
	validateBundle,
	lintText,
	applyMigrationFixesTool,
	applyLintFixesTool,
	applyGeneratedStampsTool,
);

/**
 * The platform services the handlers run on: config and bundle loading
 * (`FileSystem`, `Path`, `AppDirs`, `Xdg`), the body and content digests
 * (`Digest`), and `validate_bundle`'s `generated-at-drift` lint (`Git`,
 * `GitHistory`), and the plugin resolver config resolution loads a bundle's plugins through.
 *
 * @internal
 */
export type ToolServices =
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Digest.Digest | Git | GitHistory | PluginResolver;

/**
 * The handler layer. `projectRoot` is closed over from the bin (N-21);
 * the bundle itself reloads on every call inside each handler (N-9).
 * `distribution` (okfit #137) is whatever `ServerLayer` was given -- the two
 * handlers that render the CLI's envelope, `validate_bundle` and `stale_report` with `all`, need it.
 *
 * The {@link ToolServices} are captured once, when this layer builds, and
 * provided to every call. Since Effect 4.1 a tool's declared `dependencies`
 * become per-request `McpRequest<"Requires", S>` requirements, which a
 * plain `Layer.provide` no longer meets; these services are fixed for the
 * server's lifetime, so the build-time capture is the shape that fits.
 *
 * @internal
 */
export const ToolsLayer = (projectRoot: string, distribution?: Distribution) =>
	OkfitToolkit.toLayer(
		Effect.gen(function* () {
			const services = yield* Effect.context<ToolServices>();
			// One writer at a time: two calls of the tools that write never interleave their plans and writes.
			const lock = yield* Semaphore.make(1);
			const registry = yield* ConceptRegistry;
			// A call that loaded the own bundle (named or by default) adds the resources of the concepts it gained once its
			// handler has finished, just before the answer is returned; a call that chose another bundle, or loaded none, leaves the registry alone. Each call gets its
			// own observer, so two calls that finish together never see each other's bundle.
			const provide = <A, E>(effect: Effect.Effect<A, E, ToolServices>): Effect.Effect<A, E> =>
				Effect.gen(function* () {
					const loaded = yield* Ref.make(Option.none<LoadedBundle>());
					return yield* effect.pipe(
						Effect.provide(services),
						Effect.provideService(OwnBundleLoaded, (bundle) => Ref.set(loaded, Option.some(bundle))),
						Effect.ensuring(
							Effect.flatMap(Ref.get(loaded), Option.match({ onNone: () => Effect.void, onSome: registry.reconcile })),
						),
					);
				});
			return {
				list_bundles: () => provide(handleListBundles(projectRoot)),
				describe_vocabulary: (params) => provide(handleDescribeVocabulary(projectRoot, params)),
				find_style_rules: (params) => provide(handleFindStyleRules(projectRoot, params)),
				list_concepts: (params) => provide(handleListConcepts(projectRoot, params)),
				get_concept: (params) => provide(handleGetConcept(projectRoot, params)),
				concept_neighbors: (params) => provide(handleConceptNeighbors(projectRoot, params)),
				stale_report: (params) => provide(handleStaleReport(projectRoot, params, distribution)),
				validate_bundle: (params) => provide(handleValidateBundle(projectRoot, params, distribution)),
				lint_text: (params) => provide(handleLintText(projectRoot, params)),
				apply_migration_fixes: (params) => provide(handleApplyMigrationFixes(projectRoot, params, lock)),
				apply_lint_fixes: (params) => provide(handleApplyLintFixes(projectRoot, params, lock)),
				apply_generated_stamps: (params) => provide(handleApplyGeneratedStamps(projectRoot, params, lock)),
			};
		}),
	);
