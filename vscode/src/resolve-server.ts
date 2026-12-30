import { dirname, join } from "node:path";
import type { NodeLookup } from "./node-on-path.js";

export type ServerLaunch =
	| {
			readonly kind: "command";
			readonly command: string;
			readonly args: ReadonlyArray<string>;
			/** Set only by `bundled-path-node`: the server runs from a directory the extension owns, never a workspace folder. */
			readonly cwd?: string;
			readonly source: "setting" | "workspace" | "bundled-path-node";
	  }
	| { readonly kind: "module"; readonly module: string; readonly source: "bundled" };

export interface ResolveFolder {
	/** A workspace folder's `fsPath`. */
	readonly path: string;
	/** `okfit.lsp.serverPath` read with this folder's `Uri` as the resource, if set. */
	readonly settingPath: string | undefined;
}

export interface ResolveInput {
	/**
	 * Whether the window's workspace is trusted (`vscode.workspace.isTrusted`). A workspace that is not trusted supplies
	 * no server: only the bundled one is a candidate, because a setting path or a `node_modules/.bin/okfit-lsp` is code
	 * the repository's author put there. Required, so a caller cannot forget it.
	 */
	readonly trusted: boolean;
	readonly folders: ReadonlyArray<ResolveFolder>;
	readonly bundledModule: string;
	readonly exists: (path: string) => boolean;
	/** Resolves symlinks so two folders that share one on-disk `okfit-lsp` dedupe to one candidate. */
	readonly realPath: (path: string) => string;
	/** `process.versions.node` of the extension host process; decides the bundled launch shape below. */
	readonly hostNode: string;
	/**
	 * Resolves the `@okfit/lsp` version a folder's workspace `okfit-lsp`
	 * would run, without spawning it, or `undefined` when it cannot be
	 * determined. Called only for `"workspace"`-sourced candidates -- a
	 * `"setting"` candidate is the user's explicit choice and is exempt from
	 * the version gate below.
	 */
	readonly readVersion: (path: string) => string | undefined;
	/**
	 * The `@okfit/lsp` version this extension was built against. A
	 * `"workspace"` candidate with a known version below this is dropped
	 * from the candidate list; the runtime `okfit/concepts` capability gate
	 * (`client.ts`'s `nextCandidate`) still protects a candidate whose
	 * version could not be determined.
	 */
	readonly minServerVersion: string;
	/**
	 * Finds an absolute `node` on `PATH` outside every workspace folder (`node-on-path.ts`). Called only when the host Node
	 * is older than {@link BUNDLED_NODE_FLOOR} and the workspace is trusted, so an untrusted workspace never has `PATH`
	 * read on its behalf.
	 */
	readonly findNode: () => Promise<NodeLookup>;
}

export interface Resolution {
	/**
	 * Every viable launch, in priority order. The bundled launch is the last entry, with one exception: a host Node older
	 * than the floor needs a `node` from `PATH`, and the list ends without it (and may be empty) when the workspace is not
	 * trusted or `PATH` holds no `node` outside the workspace folders. The caller reports it; nothing is started.
	 */
	readonly candidates: ReadonlyArray<ServerLaunch>;
	readonly notes: ReadonlyArray<string>;
	/** Every `"workspace"` candidate dropped for running an `@okfit/lsp` older than `minServerVersion`. */
	readonly outdated: ReadonlyArray<{ readonly folder: string; readonly version: string }>;
}

/**
 * `@okfit/lsp`'s own `engines.node` floor. The bundled source is launched
 * in-process (`{ module }`) only when the extension host's own Node
 * satisfies this; VS Code 1.100+ was probed only on Node 24.18.1
 * (`tooling:modules/vscode-extension`'s Server resolution section), and
 * `engines.vscode: ^1.100.0` admits older-Node hosts (older VS Code
 * releases, and forks such as VSCodium or Cursor that lag upstream) without
 * verifying them.
 */
export const BUNDLED_NODE_FLOOR = "24.11.0";

/** Parses a `major.minor.patch` string; a missing or non-numeric segment reads as `0`. */
const parseVersion = (version: string): readonly [number, number, number] => {
	const [major, minor, patch] = version.split(".", 3).map((part) => Number.parseInt(part, 10) || 0);
	return [major ?? 0, minor ?? 0, patch ?? 0];
};

/** Whether `version` carries a semver prerelease suffix (`major.minor.patch-...`); `parseVersion` otherwise drops it, reading `0.2.0-rc.1` as equal to `0.2.0`. */
const isPrerelease = (version: string): boolean => /^\d+\.\d+\.\d+-/.test(version);

/**
 * Whether `version` is `>= floor`, comparing `major`, then `minor`, then
 * `patch` numerically, then a prerelease suffix as lower than the same
 * release with none. No dependency.
 */
const atLeast = (version: string, floor: string): boolean => {
	const v = parseVersion(version);
	const f = parseVersion(floor);
	for (let i = 0; i < 3; i += 1) {
		const a = v[i] as number;
		const b = f[i] as number;
		if (a !== b) return a > b;
	}
	if (isPrerelease(version) !== isPrerelease(floor)) return !isPrerelease(version);
	return true;
};

/**
 * Builds the full priority-ordered candidate list: every folder's
 * `okfit.lsp.serverPath` that exists (window order, deduped by real path so
 * two folders pointed at the same setting value -- or two paths that
 * resolve to the same on-disk binary -- only candidate once), then every
 * folder's `node_modules/.bin/okfit-lsp` that exists (window order, deduped
 * by real path), then the bundled launch. In a workspace that is not trusted
 * (`input.trusted` false) the folders are not consulted and the bundled launch
 * is the only candidate. Pure; the list is empty only on a host Node older than the floor with no safe `node` (see `Resolution`).
 */
export const resolveServer = async (input: ResolveInput): Promise<Resolution> => {
	const notes: Array<string> = [];
	const candidates: Array<ServerLaunch> = [];
	// An untrusted workspace is never searched: no existence check, no version read, no launch from its files.
	const folders = input.trusted ? input.folders : [];

	const seenSettingRealPaths = new Set<string>();
	for (const folder of folders) {
		const setting = folder.settingPath?.trim();
		if (setting === undefined || setting === "") continue;
		if (!input.exists(setting)) {
			notes.push(`okfit.lsp.serverPath is set to ${setting}, which does not exist; falling back.`);
			continue;
		}
		const real = input.realPath(setting);
		if (seenSettingRealPaths.has(real)) continue;
		seenSettingRealPaths.add(real);
		candidates.push({ kind: "command", command: setting, args: ["--stdio"], source: "setting" });
	}

	const seenRealPaths = new Set<string>();
	const outdated: Array<{ folder: string; version: string }> = [];
	for (const folder of folders) {
		const local = join(folder.path, "node_modules", ".bin", "okfit-lsp");
		if (!input.exists(local)) continue;
		const real = input.realPath(local);
		if (seenRealPaths.has(real)) continue;
		seenRealPaths.add(real);
		const version = input.readVersion(folder.path);
		if (version !== undefined && !atLeast(version, input.minServerVersion)) {
			outdated.push({ folder: folder.path, version });
			continue;
		}
		candidates.push({ kind: "command", command: local, args: ["--stdio"], source: "workspace" });
	}

	if (atLeast(input.hostNode, BUNDLED_NODE_FLOOR)) {
		candidates.push({ kind: "module", module: input.bundledModule, source: "bundled" });
	} else {
		notes.push(
			`Extension host Node ${input.hostNode} is older than @okfit/lsp's engines.node floor (${BUNDLED_NODE_FLOOR}); the bundled server cannot run in-process and needs a node on PATH.`,
		);
		if (!input.trusted) {
			notes.push(
				"The workspace is not trusted, so PATH is not searched; trust the workspace to start the bundled server.",
			);
		} else {
			const { node, rejected } = await input.findNode();
			if (node === undefined) {
				notes.push(
					`no node executable was found on PATH outside the workspace folders${rejected > 0 ? `; refused ${rejected} inside a workspace folder` : ""}.`,
				);
			} else {
				// An absolute path, run from the extension's own directory: neither the OS's lookup of a bare `node` nor a
				// workspace folder as the working directory can substitute a planted binary.
				candidates.push({
					kind: "command",
					command: node,
					args: [input.bundledModule, "--stdio"],
					cwd: dirname(input.bundledModule),
					source: "bundled-path-node",
				});
			}
		}
	}

	return { candidates, notes, outdated };
};

/**
 * The exact wording of the one `window.showInformationMessage` a window
 * shows per activation when `resolveServer` dropped at least one outdated
 * `"workspace"` candidate. Pure and pinned by a test so the notice's
 * wording cannot drift from what `client.ts`/`extension.ts` show.
 */
export const outdatedNotice = (count: number, min: string): string =>
	`okfit in ${count} workspace folder(s) is older than this extension (needs @okfit/lsp ${min}); upgrade okfit there. Using the bundled server.`;
