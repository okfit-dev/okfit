import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { PluginResolver, ProfileResolver } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Layer } from "effect";
import { McpServer } from "effect/ai";
import type { Digest } from "effect/crypto";
import { bundleList } from "../internal/bundleList.js";

/**
 * `okf://bundles` — the same payload as `list_bundles`, as JSON text, computed on each read. The platform services are
 * captured once when the layer builds, as for {@link IndexResource}.
 *
 * @internal
 */
export const BundlesResource = (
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
			(services) =>
				McpServer.resource({
					uri: "okf://bundles",
					name: "OKF bundles",
					description: "The bundles of this project's set, as list_bundles returns them.",
					mimeType: "application/json",
					content: bundleList(projectRoot).pipe(
						Effect.map((listed) => ({
							contents: [{ uri: "okf://bundles", mimeType: "application/json", text: JSON.stringify(listed) }],
						})),
						Effect.provide(services),
					),
				}),
		),
	);
