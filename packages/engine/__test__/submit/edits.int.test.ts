/**
 * @module-tag int
 */

// collectEdits reads a checkout's pending edits. The checkout is another repository's content, so its config must
// not run a program: the armed test points core.fsmonitor at a marker-writing script outside the checkout, with a
// control that shows the same call without the untrusted mode does write it.
import { NodeServices } from "@effect/platform-node";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, FileSystem, Layer, Option, Path } from "effect";
import type { BundleEntry } from "../../src/config/set.js";
import { collectEdits } from "../../src/submit/index.js";
import { entryOf } from "../utils/entry.js";
import { GitFixtureRewrite } from "../utils/network.js";
import { setAt, writeTree } from "../utils/set.js";

const TestLayer = Layer.mergeAll(Git.layer, GitFixtureRewrite).pipe(Layer.provideMerge(NodeServices.layer));

const NAME = "docs";

/** A committed checkout with bundles `alpha` and `teams/beta`, plus a `bundle` entry per root. */
const makeCheckout = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const dir = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-edits-" });
	const repo = path.join(dir, "checkout");
	const write = (rel: string, text: string) =>
		Effect.gen(function* () {
			const file = path.join(repo, rel);
			yield* fs.makeDirectory(path.dirname(file), { recursive: true });
			yield* fs.writeFileString(file, text);
		});
	yield* fs.makeDirectory(repo, { recursive: true });
	yield* GitFixture.git(repo, ["init", "-q"]);
	yield* write("alpha/a.md", "one\n");
	yield* write("alpha/index.md", "idx\n");
	yield* write("alpha/log.md", "log\n");
	yield* write("teams/beta/b.md", "one\n");
	yield* write(".gitignore", "*.tmp\n");
	yield* GitFixture.git(repo, ["add", "-A"]);
	yield* GitFixture.git(repo, ["commit", "-q", "-m", "seed"]);
	const entry = (name: string, rel: string): BundleEntry =>
		entryOf(path.join(repo, rel), "read-write", { name, checkout: Option.some(NAME) });
	const set = { bundles: [entry("alpha", "alpha"), entry("renamed", "teams/beta")] };
	return { dir, repo, write, set, checkout: { name: NAME, path: repo, real: repo } };
});

layer(TestLayer)("collectEdits", (it) => {
	it.effect("collects an edit and a new untracked file, by bundle root directory", () =>
		Effect.gen(function* () {
			const { write, set, checkout } = yield* makeCheckout;
			yield* write("alpha/a.md", "two\n");
			yield* write("teams/beta/new.md", "new\n");
			const edits = yield* collectEdits(checkout, set);
			assert.deepStrictEqual(edits.paths, ["alpha/a.md", "teams/beta/new.md"]);
			assert.deepStrictEqual(edits.bundles, ["alpha", "teams/beta"]);
			assert.match(edits.head, /^[0-9a-f]{40,64}$/);
		}),
	);

	it.effect("leaves out generated files, ignored files, and bundles with nothing left", () =>
		Effect.gen(function* () {
			const { write, set, checkout } = yield* makeCheckout;
			yield* write("alpha/index.md", "changed\n");
			yield* write("alpha/log.md", "changed\n");
			yield* write("alpha/skip.tmp", "ignored\n");
			yield* write("teams/beta/b.md", "two\n");
			const edits = yield* collectEdits(checkout, set);
			assert.deepStrictEqual(edits.paths, ["teams/beta/b.md"]);
			assert.deepStrictEqual(edits.bundles, ["teams/beta"]);
		}),
	);

	it.effect("does not carry an edit in a bundle only its own config makes read-only", () =>
		Effect.gen(function* () {
			const { dir, write, repo } = yield* makeCheckout;
			const path = yield* Path.Path;
			yield* write("okfit.toml", '[bundle_set]\ndiscover = ["alpha/okfit.toml", "teams/beta/okfit.toml"]\n');
			yield* write("alpha/okfit.toml", '[bundle]\nprofile = "none"\n');
			yield* write("teams/beta/okfit.toml", '[bundle]\nprofile = "none"\naccess = "read"\n');
			yield* GitFixture.git(repo, ["add", "-A"]);
			yield* GitFixture.git(repo, ["commit", "-q", "-m", "configs"]);
			yield* write("alpha/a.md", "two\n");
			yield* write("teams/beta/b.md", "two\n");
			const project = path.join(dir, "project");
			yield* writeTree(project, {
				"okfit.toml": `[checkouts.${NAME}]\nrepo = "acme/docs"\npath = "../checkout"\naccess = "read-write"\n`,
			});
			const set = yield* setAt(project);
			const [checkout] = set.checkouts;
			if (checkout === undefined) return assert.fail("no checkout");
			assert.deepStrictEqual(
				set.bundles.map((bundle) => [path.basename(bundle.root), bundle.access]),
				[
					["alpha", "read-write"],
					["beta", "read"],
				],
			);
			const edits = yield* collectEdits(checkout, set);
			assert.deepStrictEqual(edits.paths, ["alpha/a.md"]);
			assert.deepStrictEqual(edits.notCarried, ["teams/beta/b.md"]);
		}),
	);

	it.effect("does not carry an edit in a read-only bundle inside a directory the project declares around it", () =>
		Effect.gen(function* () {
			const { dir, write } = yield* makeCheckout;
			const path = yield* Path.Path;
			yield* write("teams/beta/okfit.toml", '[bundle]\nprofile = "none"\naccess = "read"\n');
			yield* write("teams/c.md", "two\n");
			yield* write("teams/beta/b.md", "two\n");
			yield* write("teams/beta/index.md", "two\n");
			const project = path.join(dir, "project");
			yield* writeTree(project, {
				"okfit.toml": `[checkouts.${NAME}]\nrepo = "acme/docs"\npath = "../checkout"\naccess = "read-write"\nbundles = ["teams"]\n`,
			});
			const set = yield* setAt(project);
			const [checkout] = set.checkouts;
			if (checkout === undefined) return assert.fail("no checkout");
			assert.deepStrictEqual(
				set.bundles.map((bundle) => [path.basename(bundle.root), bundle.access]),
				[["teams", "read-write"]],
			);
			const edits = yield* collectEdits(checkout, set);
			assert.deepStrictEqual(edits.paths, ["teams/c.md"]);
			assert.deepStrictEqual(edits.notCarried, ["teams/beta/b.md", "teams/beta/index.md", "teams/beta/okfit.toml"]);
		}),
	);

	it.effect("reports no edits as empty", () =>
		Effect.gen(function* () {
			const { set, checkout } = yield* makeCheckout;
			const edits = yield* collectEdits(checkout, set);
			assert.deepStrictEqual(edits.paths, []);
			assert.deepStrictEqual(edits.bundles, []);
		}),
	);

	it.effect("armed: the checkout's fsmonitor program does not run: the checkout is refused, the key named", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const git = yield* Git;
			const { dir, repo, write, set, checkout } = yield* makeCheckout;
			const marker = path.join(dir, "edits.marker");
			const control = path.join(dir, "control.marker");
			const hook = (file: string) =>
				Effect.gen(function* () {
					const script = path.join(dir, `hook-${path.basename(file)}.sh`);
					yield* fs.writeFileString(script, `#!/bin/sh\nprintf ran >> '${file}'\n`);
					yield* fs.chmod(script, 0o755);
					return script;
				});
			yield* write("alpha/a.md", "two\n");
			yield* GitFixture.git(repo, ["config", "core.fsmonitor", yield* hook(control)]);
			// The control: the same read without the untrusted mode runs the program, so the marker CAN be written.
			yield* git.workingChanges(repo, { relative: true });
			assert.isTrue(yield* fs.exists(control), "git must run the fsmonitor program, or the test proves nothing");
			yield* GitFixture.git(repo, ["config", "core.fsmonitor", yield* hook(marker)]);
			// The kit's allow-list refuses the checkout before any spawn: `untrusted-config`, the key named, no program run.
			const refused = yield* Effect.flip(collectEdits(checkout, set));
			assert.strictEqual(refused.operation, "untrusted-config");
			assert.include(refused.message, "core.fsmonitor");
			assert.isFalse(yield* fs.exists(marker), "the fsmonitor program ran");
		}),
	);
});
