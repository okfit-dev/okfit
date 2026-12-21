import { win32 } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { Path } from "effect";
import { Option } from "effect";
import type { BundleEntry } from "../../src/config/set.js";
import { describeBundle } from "../../src/render/set.js";
import { pathOver, posixPath } from "../utils/nodePath.js";

const win32Path = pathOver(win32);

const entryAt = (root: string): BundleEntry => ({
	name: "okf",
	root,
	projectRoot: root,
	// describeBundle reads only the fields below; the rest of the entry is not in play.
	config: {} as BundleEntry["config"],
	profile: Option.none(),
	profileName: "none",
	profileProse: new Set<string>(),
	profileSources: [],
	held: undefined,
	grant: null,
	configPath: undefined,
	access: "read-write",
	state: "present",
	declaredIn: "project",
	checkout: Option.none(),
	purpose: Option.none(),
	references: new Map(),
	issues: [],
});

const pathOf = (path: Path.Path, projectRoot: string, root: string) =>
	describeBundle(path, projectRoot, entryAt(root), undefined).path;

describe("describeBundle's path", () => {
	it("is the platform-relative path joined with forward slashes on win32", () => {
		// the nested bundle, the root bundle and a sibling checkout
		assert.strictEqual(pathOf(win32Path, "C:\\proj", "C:\\proj\\okf"), "okf");
		assert.strictEqual(pathOf(win32Path, "C:\\proj", "C:\\proj\\docs\\okf"), "docs/okf");
		assert.strictEqual(pathOf(win32Path, "C:\\proj", "C:\\proj"), ".");
		assert.strictEqual(pathOf(win32Path, "C:\\work\\proj", "C:\\work\\infra\\okf"), "../infra/okf");
	});

	it("is unchanged on posix", () => {
		assert.strictEqual(pathOf(posixPath, "/proj", "/proj/okf"), "okf");
		assert.strictEqual(pathOf(posixPath, "/proj", "/proj/docs/okf"), "docs/okf");
		assert.strictEqual(pathOf(posixPath, "/proj", "/proj"), ".");
		assert.strictEqual(pathOf(posixPath, "/work/proj", "/work/infra/okf"), "../infra/okf");
	});
});
