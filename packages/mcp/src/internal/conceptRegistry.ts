import type { Git } from "@effected/git";
import type { McpResourceEntry } from "@effected/mcp-kit";
import { McpResourceSet } from "@effected/mcp-kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { ConceptId, LoadedBundle } from "@okfit/core";
import { Derive } from "@okfit/core";
import type { ProfileResolver } from "@okfit/engine";
import type { FileSystem } from "effect";
import { Cause, Context, Effect, Layer, Option, Path } from "effect";
import type { McpServer } from "effect/ai";
import { McpSchema } from "effect/ai";
import type { Digest } from "effect/crypto";
import { answeredRoots } from "./answeredRoots.js";
import { readResourceText } from "./confinedText.js";
import { maskText, secretsNoteOf } from "./secretMask.js";
import { loadOwnContext } from "./servedSet.js";

/**
 * The `okf://concept/<id>` resources the server lists, and the one way to change them.
 *
 * The registry follows the bundle in both directions, through the kit's `McpResourceSet`: a concept deleted from the
 * bundle leaves `resources/list` and reads exactly as a URI that was never registered, and one that comes back is
 * listed and readable again. A concept whose title changed keeps its URI and its listed entry takes the new title.
 *
 * @public
 */
export class ConceptRegistry extends Context.Service<
	ConceptRegistry,
	{
		/**
		 * Makes the listed concept resources exactly the concepts of the own bundle: adds the ids it gained, drops the
		 * ids it lost and renames the ones whose title changed. A reconcile that changes the list announces
		 * `notifications/resources/list_changed` (where the protocol adapter delivers it); one that changes nothing
		 * announces nothing. Never fails: a problem is logged to stderr (the server's logger, never the protocol wire)
		 * and swallowed, so a reconcile never changes a call's answer.
		 */
		readonly reconcile: (bundle: LoadedBundle) => Effect.Effect<void>;
	}
>()("@okfit/mcp/ConceptRegistry") {}

/**
 * The registry for one project. Each resource's `content` resolves the own bundle at read time and reads
 * `<own root>/<id>.md` confined to that root: no root or path is captured at registration, so a config edit that moves
 * the own bundle moves every concept resource with it.
 *
 * The toolkit (`ToolsLayer`, which reconciles after a call that loaded the own bundle) and `ConceptResources` (which
 * registers the boot-time concepts) must share ONE instance of this layer, or each would keep its own set and the
 * second reconcile would drop what the first listed. `ServerLayer` already builds it once and wires both to it; build it
 * yourself only to assemble the pieces without `ServerLayer`, and bind the result to a `const` so it memoizes.
 *
 * @public
 */
export const conceptRegistryLayer = (
	projectRoot: string,
): Layer.Layer<
	ConceptRegistry,
	never,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest | McpServer.McpServer
> =>
	Layer.effect(ConceptRegistry)(
		Effect.gen(function* () {
			const services = yield* Effect.context<
				FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest
			>();
			// The kit's set keeps what is listed and serializes reconciles. It holds the `McpServer` it was made under, so the
			// server's layer must outlive every reconcile: `ServerLayer` builds both in one scope.
			const set = yield* McpResourceSet.make();

			const content = (id: string, uri: string) =>
				Effect.gen(function* () {
					const unreadable = `no readable concept file at ${id}.md`;
					const own = yield* loadOwnContext(projectRoot).pipe(
						Effect.mapError((refusal) => new McpSchema.InternalError({ message: refusal.message })),
					);
					if (Option.isNone(own)) {
						return yield* new McpSchema.InternalError({ message: unreadable });
					}
					const path = yield* Path.Path;
					// Opened, resolved and identity-compared in one step (OKF 0.3 section 3.2), so a file, or a directory
					// above it, swapped for a link out of the bundle at any moment is refused, never read. That runs first, so a
					// link, a dangling link and a changed file keep their own messages.
					const text = yield* readResourceText(
						own.value.bundleRoot,
						path.join(own.value.bundleRoot, `${id}.md`),
						`${id}.md`,
						unreadable,
					);
					// A file that is still there but no longer a concept of the own bundle is not served.
					if (!own.value.bundle.concepts.has(id as ConceptId)) {
						return yield* new McpSchema.InternalError({ message: unreadable });
					}
					const masked = yield* maskText(own.value.entry, `${id}.md`, text, true);
					const note = secretsNoteOf(masked.secrets);
					return {
						contents: [
							{
								uri,
								mimeType: "text/markdown",
								text: masked.text,
								_meta: answeredRoots(own.value, own.value.bundleRoot),
							},
							// Beside the file's text and not in it, so neither is taken for the other.
							...(note === undefined ? [] : [{ uri: `${uri}#okfit-secrets`, mimeType: "text/plain", text: note }]),
						],
					};
				}).pipe(Effect.provide(services));

			/**
			 * One entry per concept. `name` and `description` are handed over exactly as the own bundle holds them, the same
			 * way on every reconcile: the set lists and compares the text it is given and cleans none. Only the own bundle
			 * reaches this registry, never a mounted one, whose text is untrusted.
			 */
			const entryOf = (id: string, title: string): McpResourceEntry => {
				const uri = `okf://concept/${id}`;
				return { uri, name: id, description: title, mimeType: "text/markdown", content: content(id, uri) };
			};

			const reconcile = (bundle: LoadedBundle): Effect.Effect<void> =>
				set.reconcile([...bundle.concepts.entries()].map(([id, concept]) => entryOf(id, Derive.title(concept)))).pipe(
					Effect.asVoid,
					Effect.catchCause((cause) =>
						Effect.logError(`okfit-mcp: could not register concept resources: ${Cause.pretty(cause)}`),
					),
				);

			return ConceptRegistry.of({ reconcile });
		}),
	);
