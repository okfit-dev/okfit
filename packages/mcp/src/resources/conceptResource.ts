import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { PluginResolver, ProfileResolver } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Layer, Option } from "effect";
import type { Digest } from "effect/crypto";
import { ConceptRegistry } from "../internal/conceptRegistry.js";
import { loadOwnContext } from "../internal/servedSet.js";

/**
 * `okf://concept/<id>` — one static resource per concept of the project's own bundle, registered through the
 * {@link ConceptRegistry}: here at boot, and again after any tool call that loaded the own bundle, so the list follows
 * the bundle without a restart (the server announces `notifications/resources/list_changed` where its protocol adapter
 * supports it, once per reconcile that changed the list). The list follows in both directions: a concept deleted
 * later leaves `resources/list` and reads as a URI that was never registered
 * (`Resource 'okf://concept/metrics/revenue' not found`), and one put back is listed and readable again.
 *
 * Amends N-19 and contract section 6.1 (Ruling, task C4): a `McpServer.resource` URI **template** routes a
 * `McpSchema.param` through a single path segment only (`FindMyWay`'s parametric matcher stops a param at the next
 * `/`), and every non-root OKF concept id nests under a type directory (D-12), e.g. `metrics/revenue`. A templated
 * `okf://concept/{id}` therefore never routes a real bundle id. Static per-concept resources sidestep the router: each
 * concept gets its own literal `uri`.
 *
 * Each read resolves the own bundle at that moment (`loadOwnContext`) and reads the concept's file under that root, so neither a
 * root nor a path is captured at registration: editing a listed concept, or a config edit that moves the own bundle,
 * is picked up by the next read. An id still listed that the own bundle no longer holds (a read between the deletion and
 * the next tool call that reloads the bundle), or a project with no own bundle, answers
 * `no readable concept file at <id>.md`; an own bundle declared but absent answers its refusal message. Each read is
 * confined at the moment of reading (OKF 0.3 section 3.2), through core's `readConfinedString`: the file is opened,
 * its path resolved and the open file's `dev` and `ino` compared with the resolved path's, so a file, or a directory
 * above it, that links out of the bundle (or dangles) is refused with a `links out of the bundle` message. A link at
 * the file itself is refused even when swapped in during the read; a race through a directory above the file cannot win on
 * Linux (the open file's true path must lie under the root) and can still win elsewhere (okfit-dev/okfit#524). A file replaced under the read is answered with a "changed while it was read" message, never
 * labelled a link. A link that stays inside the bundle, and a hard link to a file under the root, are served.
 *
 * If the own bundle fails to load at boot (bad config, missing bundle root), one line is logged and nothing is
 * registered — the tools stay usable; only `okf://index` and `okf://bundles` remain.
 *
 * `content` builds the full `ReadResourceResult` itself, `mimeType` included: a bare string is wrapped as
 * `{ contents: [{ uri, text }] }` with no `mimeType`, and the declared `mimeType` only documents the resource in
 * `resources/list`.
 *
 * @internal
 */
export const ConceptResources = (
	projectRoot: string,
): Layer.Layer<
	never,
	never,
	| ConceptRegistry
	| FileSystem.FileSystem
	| Path.Path
	| AppDirs
	| Xdg
	| Git
	| ProfileResolver
	| PluginResolver
	| Digest.Digest
> =>
	Layer.effectDiscard(
		Effect.gen(function* () {
			const registry = yield* ConceptRegistry;
			// The own bundle only: a project with none registers no concept resources.
			const own = yield* loadOwnContext(projectRoot);
			if (Option.isSome(own)) yield* registry.reconcile(own.value.bundle);
		}).pipe(
			Effect.catch((error) =>
				Effect.logError(`okfit-mcp: could not load the bundle to register concept resources: ${error.message}`),
			),
		),
	);
