import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Git } from "@effected/git";
import type { AppDirs as AppDirsType, Xdg as XdgType } from "@effected/xdg";
import { AppDirs, Xdg, XdgPaths } from "@effected/xdg";
import type { FileSystem, Path } from "effect";
import { Layer } from "effect";
import type { Digest } from "effect/crypto";
import type { ProfileResolver } from "../../src/profiles/resolver.js";
import { grantAll } from "./grants.js";
import { testProcessOwner } from "./owner.js";
import { testProfiles } from "./profiles.js";

const HOME = "/nonexistent/home";

/**
 * The config-loading test environment, with the profile resolver the front ends build (`testProfiles`): `Xdg.layerFrom` needs no filesystem and never reads `process.env`, and
 * `AppDirs.layer`'s own requirements are folded in with `provideMerge` over the live Node services. It carries the real `Git`, which
 * resolution asks whether a local file is tracked (only when that file grants something).
 */
export const testEnv: Layer.Layer<
	AppDirsType | XdgType | FileSystem.FileSystem | Path.Path | Digest.Digest | ProfileResolver | Git
> = AppDirs.layer({
	namespace: "okfit",
}).pipe(
	Layer.provideMerge(
		Xdg.layerFrom(
			XdgPaths.make({
				home: HOME,
				configHome: `${HOME}/.config`,
				dataHome: `${HOME}/.local/share`,
				cacheHome: `${HOME}/.cache`,
				stateHome: `${HOME}/.local/state`,
				configDirs: [],
				dataDirs: [],
			}),
		),
	),
	Layer.provideMerge(Git.layer),
	Layer.provideMerge(NodeServices.layer),
	Layer.provideMerge(NodeCrypto.layerDigest),
	Layer.provideMerge(testProfiles),
	Layer.provideMerge(testProcessOwner),
	Layer.provideMerge(grantAll),
);
