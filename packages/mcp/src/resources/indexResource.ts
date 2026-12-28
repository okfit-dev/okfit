import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { PluginResolver, ProfileResolver } from "@okfit/engine";
import type { Context, FileSystem } from "effect";
import { Effect, Layer, Option, Path } from "effect";
import { McpServer } from "effect/ai";
import type { Digest } from "effect/crypto";
import { answeredRoots } from "../internal/answeredRoots.js";
import { readResourceText } from "../internal/confinedText.js";
import { loadOwnContext, namingRoots, resolveSet } from "../internal/servedSet.js";

/**
 * `okf://index` — the project's own bundle's root `index.md`, read from disk. A project with no bundle of its own
 * answers a fixed sentence naming where to find the others.
 *
 * This reads the file from disk, deliberately (J-7): `IndexDocument`
 * carries only `{ path, dir, okfVersion?, sections }` — no raw-source
 * field at all — so `bundle.indexes.get("")` cannot supply the raw
 * markdown N-19 asks for. Reading the file also means a root `index.md`
 * that failed to parse is still served, which is the more useful
 * behaviour for an agent trying to fix it.
 *
 * A root `index.md` that is a symbolic link out of the bundle (or dangling)
 * is refused and never read (OKF 0.3 section 3.2). The read is confined at
 * the moment of reading, through core's `readConfinedString` (open, resolve
 * the path, compare the open file's identity with it): a link at the file
 * itself is refused even when swapped in during the read (a race through a
 * directory above it cannot win on Linux and can still win elsewhere, okfit-dev/okfit#524), and an index
 * that changed under the read is answered with a transient "changed while
 * it was read; try again" failure.
 *
 * A missing `index.md` fails the read rather than returning placeholder
 * text (J-8): a resource that silently returns prose instead of the file
 * it names is indistinguishable, to a model, from a bundle whose index
 * really says that; §6.1 already fails an unknown id through the same
 * channel.
 *
 * `content` builds the full `ReadResourceResult` itself, `mimeType`
 * included, rather than returning a bare string: verified against source
 * (`resolveResourceContent`, `ai/McpServer.ts:2556-2576`), a bare
 * string is wrapped as `{ contents: [{ uri, text }] }` with no `mimeType`
 * at all — the declared `mimeType` option only documents the resource in
 * `resources/list`, it is never merged into a `resources/read` response.
 *
 * The platform services `content` reads are captured once when the layer
 * builds and provided to every read: since Effect 4.1 a resource handler's
 * services are request-level `McpRequest<"Requires", S>` requirements, and
 * these are fixed for the server's lifetime.
 *
 * @internal
 */
export const IndexResource = (
	projectRoot: string,
): Layer.Layer<
	never,
	never,
	| FileSystem.FileSystem
	| Path.Path
	| AppDirs
	| Xdg
	| Git
	| ProfileResolver
	| PluginResolver
	| Digest.Digest
	| McpServer.McpServer
> =>
	Layer.unwrap(
		Effect.map(
			Effect.context<
				FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | PluginResolver | Digest.Digest
			>(),
			(services) => indexResource(projectRoot, services),
		),
	);

/** What `okf://index` reads when the project has no bundle of its own. */
const NO_OWN_BUNDLE =
	"This project has no bundle of its own. Read okf://bundles or call list_bundles, then pass a bundle name to the tools.";

const indexResource = (
	projectRoot: string,
	services: Context.Context<
		FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | PluginResolver | Digest.Digest
	>,
) =>
	McpServer.resource({
		uri: "okf://index",
		name: "OKF bundle index",
		description: "The project's own bundle's root index.md — the entry point for orienting on it.",
		mimeType: "text/markdown",
		content: Effect.gen(function* () {
			const own = yield* loadOwnContext(projectRoot);
			if (Option.isNone(own)) {
				const _meta = answeredRoots(yield* resolveSet(projectRoot), null);
				return { contents: [{ uri: "okf://index", mimeType: "text/markdown", text: NO_OWN_BUNDLE, _meta }] };
			}
			const ctx = own.value;
			const path = yield* Path.Path;
			const indexPath = path.join(ctx.bundleRoot, "index.md");
			// Opened, resolved and identity-compared in one step (OKF 0.3 section 3.2): an index.md that is, or becomes,
			// a link out of the bundle (or dangles) is refused, never read.
			const text = yield* readResourceText(ctx.bundleRoot, indexPath, "index.md", "no readable index.md");
			const _meta = answeredRoots(ctx, ctx.bundleRoot);
			return { contents: [{ uri: "okf://index", mimeType: "text/markdown", text, _meta }] };
		}).pipe(namingRoots(projectRoot), Effect.provide(services)),
	});
