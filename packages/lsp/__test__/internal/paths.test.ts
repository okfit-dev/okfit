import { posix, win32 } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { holdingRoot, isConfigFileName, isUnderWith, respellUnder } from "../../src/internal/paths.js";

describe("isUnderWith over posix rules", () => {
	it("holds for the root itself and for a path under it", () => {
		assert.isTrue(isUnderWith(posix, "/a/okf", "/a/okf"));
		assert.isTrue(isUnderWith(posix, "/a/okf", "/a/okf/x.md"));
	});

	it("does not hold for a sibling that shares the prefix or a parent", () => {
		assert.isFalse(isUnderWith(posix, "/a/okf", "/a/okf2/x.md"));
		assert.isFalse(isUnderWith(posix, "/a/okf", "/a"));
	});
});

describe("isUnderWith over win32 rules", () => {
	it("ignores the case of the drive letter", () => {
		assert.isTrue(isUnderWith(win32, "C:\\work\\okf", "c:\\work\\okf\\a.md"));
	});

	it("does not hold for a sibling that shares the prefix or another drive", () => {
		assert.isFalse(isUnderWith(win32, "C:\\work\\okf", "C:\\work\\okf2\\b.md"));
		assert.isFalse(isUnderWith(win32, "C:\\work\\okf", "D:\\work\\okf\\a.md"));
	});

	it("holds under a UNC root", () => {
		assert.isTrue(isUnderWith(win32, "\\\\server\\share\\okf", "\\\\server\\share\\okf\\a.md"));
	});
});

describe("respellUnder", () => {
	const entry = { root: "/p/KB", realRoot: "/real/KB", spelledRoot: "/p/kb" };

	it("answers the configured spelling for a path under any spelling of the root", () => {
		for (const root of [entry.root, entry.realRoot, entry.spelledRoot]) {
			assert.strictEqual(holdingRoot(entry, `${root}/a/b.md`), root);
			assert.strictEqual(respellUnder(entry, `${root}/a/b.md`), "/p/KB/a/b.md");
		}
	});

	it("leaves a path under none of them as it is", () => {
		assert.isUndefined(holdingRoot(entry, "/p/kbs/b.md"));
		assert.strictEqual(respellUnder(entry, "/p/kbs/b.md"), "/p/kbs/b.md");
	});
});

describe("isConfigFileName", () => {
	it("holds for each config discovery name and the local overlay beside it", () => {
		for (const path of [
			"/repo/okfit.toml",
			"/repo/.okfit.toml",
			"/repo/.config/okfit.toml",
			"/repo/okfit.local.toml",
			"/repo/.okfit.local.toml",
			"/repo/.config/okfit.local.toml",
		]) {
			assert.isTrue(isConfigFileName(path), path);
		}
	});

	it("does not hold for a file that only looks like one", () => {
		for (const path of ["/repo/okf/a.md", "/repo/okfit.toml.bak", "/repo/my-okfit.toml", "/repo/okfit.toml/x.md"]) {
			assert.isFalse(isConfigFileName(path), path);
		}
	});
});
