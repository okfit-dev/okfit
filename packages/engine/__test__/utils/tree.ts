import { readFile, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * Every entry under `dir` as `relative path -> text` (a file), `-> <target>` (a link, never followed) or `/` (a directory), so
 * two calls compare byte for byte: a refusal that changed nothing leaves this equal.
 */
export const treeOf = async (dir: string, base = dir): Promise<Record<string, string>> => {
	const out: Record<string, string> = {};
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		const key = full.slice(base.length + 1);
		if (entry.isSymbolicLink()) out[key] = `-> ${await readlink(full)}`;
		else if (entry.isDirectory()) {
			out[`${key}/`] = "/";
			Object.assign(out, await treeOf(full, base));
		} else out[key] = await readFile(full, "utf8");
	}
	return out;
};
