import { posix, win32 } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { BundleSet, ReferenceRoot } from "@okfit/engine";
import type { Path } from "effect";
import { Option } from "effect";
import { bundleAtRoot } from "../src/internal/referenceLanding.js";

/** The two flavours of the platform `Path` service: node's own `path` objects have the members the lookup uses. */
const POSIX = posix as unknown as Path.Path;
const WIN32 = win32 as unknown as Path.Path;

/** A set whose one declared bundle `infra` sits at `<checkout>/infra`, in the checkout `knowledge` (repo `acme/knowledge`). */
const setAt = (checkout: string, root: string) =>
	({
		checkouts: [{ name: "knowledge", repo: "acme/knowledge", path: checkout }],
		bundles: [{ name: "infra", root, checkout: Option.some("knowledge") }],
	}) as unknown as BundleSet;

const set = setAt("/p/mounts/knowledge", "/p/mounts/knowledge/infra");

/** A reference root into a repository that is not here, so only the declared location can match it. */
const root = (path: string, repo = "acme/knowledge"): ReferenceRoot =>
	({ name: "infra", repo, path, local: Option.none() }) as unknown as ReferenceRoot;

describe("bundleAtRoot, a reference root whose repository is not present here", () => {
	it("finds the declared bundle however the root's path is spelled", () => {
		for (const spelling of ["infra", "./infra", "infra/", "./infra/", "mounts/../infra", "infra//"]) {
			assert.strictEqual(bundleAtRoot(POSIX, set, root(spelling)), "infra", spelling);
		}
	});

	it("takes a path of many slashes, which another repository may write, in linear time", { timeout: 5000 }, () => {
		assert.isNull(bundleAtRoot(POSIX, set, root(`${"/".repeat(200_000)}x`)));
		assert.strictEqual(bundleAtRoot(POSIX, set, root(`infra${"/".repeat(200_000)}`)), "infra");
	});

	it("finds nothing for another path, another repository or the repository's own root", () => {
		assert.isNull(bundleAtRoot(POSIX, set, root("other")));
		assert.isNull(bundleAtRoot(POSIX, set, root("infra/sub")));
		assert.isNull(bundleAtRoot(POSIX, set, root("", "acme/knowledge")));
		assert.isNull(bundleAtRoot(POSIX, set, root("infra", "acme/elsewhere")));
	});

	it("finds a bundle in a checkout whose paths use backslashes (win32)", () => {
		const windows = setAt("C:\\p\\mounts\\knowledge", "C:\\p\\mounts\\knowledge\\infra\\nested");
		for (const spelling of ["infra/nested", "./infra/nested/"]) {
			assert.strictEqual(bundleAtRoot(WIN32, windows, root(spelling)), "infra", spelling);
		}
		assert.isNull(bundleAtRoot(WIN32, windows, root("infra")));
	});

	it("finds nothing for a bundle outside the checkout's directory", () => {
		const outside = setAt("/p/mounts/knowledge", "/p/mounts/elsewhere/infra");
		assert.isNull(bundleAtRoot(POSIX, outside, root("infra")));
		assert.isNull(bundleAtRoot(POSIX, outside, root("../elsewhere/infra")));
	});

	it("treats a directory named ..foo as inside the checkout, and another drive as outside", () => {
		const dotted = setAt("/p/mounts/knowledge", "/p/mounts/knowledge/..foo/infra");
		assert.strictEqual(bundleAtRoot(POSIX, dotted, root("..foo/infra")), "infra");
		const drives = setAt("C:\\p\\knowledge", "D:\\p\\knowledge\\infra");
		assert.isNull(bundleAtRoot(WIN32, drives, root("infra")));
		assert.isNull(bundleAtRoot(POSIX, setAt("/p/k", "/p/k"), root("")));
	});
});
