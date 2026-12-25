import { Option } from "effect";
import type { FolderInput } from "./events.js";

/**
 * What {@link projectFolder} takes besides the directory: the flags a command was given, and the folder's place among
 * several. Everything omitted reads the project the directory lies in.
 *
 * @public
 */
export interface ProjectFolderOptions {
	/** The `--root` flag: the project's root, and where config discovery starts in place of the directory. */
	readonly root?: Option.Option<string>;
	/** The `--config` flag: the config file to read in place of the one discovery finds. */
	readonly config?: Option.Option<string>;
	/** Skip the local overlay file. */
	readonly noLocal?: boolean;
	/** `FolderInput.order`. */
	readonly order?: number | undefined;
}

/**
 * The folder at `directory` (an absolute path, and the engine's key for it), resolved the way a command run in it
 * resolves its project: discovery walks up from the root the options name, else from `directory`.
 *
 * @public
 */
export const projectFolder = (directory: string, options: ProjectFolderOptions = {}): FolderInput => {
	const { root = Option.none(), config = Option.none(), noLocal, order } = options;
	return {
		folder: directory,
		...(order === undefined ? {} : { order }),
		resolve: {
			pathArg: root,
			explicitConfigPath: config,
			cwd: directory,
			...(noLocal === undefined ? {} : { noLocal }),
		},
		discoveryCwd: Option.getOrElse(root, () => directory),
	};
};
