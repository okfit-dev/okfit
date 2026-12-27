import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MarkdownEdit } from "@effected/markdown";
import { Bundle } from "@okfit/core";
import { FrontmatterEdits } from "@okfit/engine";
import { Derivation } from "@okfit/profiles";
import { Effect, FileSystem, Path } from "effect";

const FIXTURES = new URL("../fixtures/", import.meta.url).pathname;

/**
 * Copy one fixture project into a fresh temp directory for the calling
 * test, so a test that mutates a concept cannot leak into the next. The
 * directory is removed when the test's scope closes. `NodeServices.layer`
 * is provided internally so callers need not thread `FileSystem`/`Path`
 * through their own requirement channel.
 *
 * @public
 */
export const copyFixtureProject = (name: "project" | "broken-config" | "missing-bundle" | "mounted-set") =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = yield* fs.makeTempDirectoryScoped();
		const target = path.join(dir, name);
		yield* fs.copy(path.join(FIXTURES, name), target);
		return target;
	}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/** Writes `metrics/<name>.md`, a Metric whose frontmatter carries the one extra `field` line. */
const writeMetric = (fs: FileSystem.FileSystem, root: string, name: string, field: string) =>
	fs.writeFileString(
		`${root}/bundle/metrics/${name}.md`,
		`---\ntype: Metric\ntitle: ${name}\ndescription: A metric.\n${field}\n---\n\n# ${name}\n\nBody.\n`,
	);

/**
 * `copyFixtureProject("project")` with the deprecated `metrics/gross-margin-legacy` pointing at its replacement
 * through `superseded_by` (the fixture predates OKF 0.3 and carries none).
 */
export const copySupersededProject = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const root = yield* copyFixtureProject("project");
	const file = `${root}/bundle/metrics/gross-margin-legacy.md`;
	const text = yield* fs.readFileString(file);
	const edited = text.replace("status: deprecated\n", "status: deprecated\nsuperseded_by: /metrics/gross-margin.md\n");
	if (edited === text) return yield* Effect.die(new Error(`fixture drift: no "status: deprecated" line in ${file}`));
	yield* fs.writeFileString(file, edited);
	return root;
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/**
 * `copyFixtureProject("project")` plus two Metrics whose `status` is outside the vocabulary (`archived`, and the
 * number `5`) and one whose `status` is `""` (stable by OKF 0.3 section 11.2 rule 1).
 */
export const copyUnknownStatusProject = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const root = yield* copyFixtureProject("project");
	const write = (name: string, status: string) => writeMetric(fs, root, name, `status: ${status}`);
	yield* write("archived", "archived");
	yield* write("numbered", "5");
	yield* write("blank", '""');
	return root;
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/**
 * `copyFixtureProject("project")` plus a Metric whose `stale_after` is `next tuesday` and one whose is the number
 * `90`: both unreadable (OKF 0.3 section 5.5), so neither fresh nor stale.
 */
export const copyMalformedStaleProject = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const root = yield* copyFixtureProject("project");
	const write = (name: string, staleAfter: string) => writeMetric(fs, root, name, `stale_after: ${staleAfter}`);
	yield* write("vague", "next tuesday");
	yield* write("numbered", "90");
	return root;
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/**
 * `copyFixtureProject("project")` plus `metrics/coded`, a Metric that cites `src/rate.ts` and `src/tax.ts` of the project and
 * that `human:ada` verified while they held what they do now.
 */
export const copyCodedProject = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const root = yield* copyFixtureProject("project");
	const code = { "../../src/rate.ts": "export const RATE = 1;\n", "../../src/tax.ts": "export const TAX = 1;\n" };
	yield* fs.makeDirectory(`${root}/src`);
	const resources = new Map<string, string>();
	for (const [value, text] of Object.entries(code)) {
		yield* fs.writeFileString(`${root}/bundle/metrics/${value}`, text);
		resources.set(value, yield* Derivation.digest(text));
	}
	const file = "metrics/coded.md";
	const source = `---\ntype: Metric\ntitle: Coded\ndescription: A metric.\nsources:\n${[...resources.keys()].map((value) => `  - resource: ${value}\n`).join("")}---\n\n# Coded\n`;
	const raw = Bundle.parseFile(file, source).concept?.frontmatter.raw ?? {};
	const entry = { by: "human:ada", at: "2026-10-10T18:00:00Z" };
	const edits = yield* FrontmatterEdits.verified(
		source,
		entry,
		yield* Derivation.contentDigest(raw, source),
		resources,
	);
	yield* fs.writeFileString(`${root}/bundle/${file}`, MarkdownEdit.applyAll(source, edits));
	return root;
}).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layerDigest]), Effect.orDie);

/** The set tables a consumer config may carry beside `[bundle]`; every name is 2 to 32 lower-case characters. */
const SET_TABLES = `
repo = "acme/finance-kb"

[checkouts.company]
repo = "acme/company"
path = ".repos/company"
kind = "submodule"
access = "read"

[bundles.shared]
path = "../shared/okf"

[references.company]
repo = "acme/company"
path = "okf"

[contribute]
flow = "pull-request"
`;

const LOCAL_TABLES = `
[checkouts.scratch]
repo = "acme/scratch"
path = ".repos/scratch"
kind = "path"
`;

/**
 * `copyFixtureProject("project")` whose config also carries `repo`, `[checkouts.*]`, `[bundles.*]`, `[references.*]`
 * and `[contribute]`, with a git-ignored local file beside it adding a second checkout. `repo` is a top-level key, so
 * it goes ahead of the first table.
 */
export const copyProjectWithSet = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const root = yield* copyFixtureProject("project");
	const config = `${root}/.config/okfit.toml`;
	const text = yield* fs.readFileString(config);
	const [repoLine = "", ...tables] = SET_TABLES.trim().split("\n\n");
	yield* fs.writeFileString(config, `${repoLine}\n\n${text}\n${tables.join("\n\n")}\n`);
	yield* fs.writeFileString(`${root}/.config/okfit.local.toml`, LOCAL_TABLES);
	return root;
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/** A project whose config describes a bundle set and no `[bundle]` table: the default `okf` path must not apply. */
export const copySetOnlyProject = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const root = yield* copyFixtureProject("project");
	yield* fs.writeFileString(
		`${root}/.config/okfit.toml`,
		'[checkouts.company]\nrepo = "acme/company"\npath = ".repos/company"\n\n[bundles.shared]\npath = "../shared/okf"\n',
	);
	return root;
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/**
 * `copyFixtureProject("project")` with its `[bundle]` moved into a declared checkout `shared` at `bundles/shared`:
 * `leaves` makes `bundles/shared/kit` a link stored in the checkout that leads to `outside` (beside the project, the
 * bundle moved there, read-write checkout); `read` puts the bundle at `bundles/shared/kit` itself in a `read` checkout.
 */
export const copyCheckoutBundleProject = (shape: "leaves" | "read") =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const root = yield* copyFixtureProject("project");
		const outside = path.join(path.dirname(root), "outside");
		const config = `${root}/.config/okfit.toml`;
		const text = yield* fs.readFileString(config);
		const access = shape === "read" ? "read" : "read-write";
		yield* fs.writeFileString(
			config,
			`${text.replace('path = "bundle"', 'path = "bundles/shared/kit"')}\n[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\naccess = "${access}"\n`,
		);
		yield* fs.makeDirectory(`${root}/bundles/shared`, { recursive: true });
		yield* fs.writeFileString(`${root}/bundles/shared/README.md`, "# A checkout\n");
		if (shape === "read") yield* fs.rename(`${root}/bundle`, `${root}/bundles/shared/kit`);
		else {
			yield* fs.rename(`${root}/bundle`, outside);
			yield* fs.symlink("../../../outside", `${root}/bundles/shared/kit`);
		}
		return { root, outside };
	}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/**
 * The `mounted-set` fixture in a temp directory: the own bundle `okf`, a read checkout `knowledge` (bundles `infra` and
 * the absent `ghost`) and a read-write checkout `notes` (bundles `api` and `broken`, whose `okfit.toml` does not
 * parse). `own: false` removes the `[bundle]` table and `okf/`, leaving a project whose only bundles are mounted.
 */
export const copyMountedSetProject = (options?: { readonly own?: boolean }) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* copyFixtureProject("mounted-set");
		if (options?.own === false) {
			const config = `${root}/.config/okfit.toml`;
			const text = yield* fs.readFileString(config);
			const stripped = text.replace(/\[bundle\]\n(?:[^\n[][^\n]*\n)*\n/, "");
			if (stripped === text) return yield* Effect.die(new Error(`fixture drift: no [bundle] table in ${config}`));
			yield* fs.writeFileString(config, stripped);
			yield* fs.remove(`${root}/okf`, { recursive: true });
		}
		return root;
	}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/** Marks the checkout `knowledge` of a `mounted-set` project private in its committed config. */
export const markPrivate = (root: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const config = `${root}/.config/okfit.toml`;
		const text = yield* fs.readFileString(config);
		const marked = text.replace("[checkouts.knowledge]\n", "[checkouts.knowledge]\nprivate = true\n");
		if (marked === text) return yield* Effect.die(new Error(`fixture drift: no [checkouts.knowledge] in ${config}`));
		yield* fs.writeFileString(config, marked);
	}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/** Every file under `dir` with its bytes: what "nothing changed" means for a directory a tool must not touch. */
export const listTree = (dir: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const out: Record<string, string> = {};
		for (const rel of (yield* fs.readDirectory(dir, { recursive: true })).sort()) {
			const full = path.join(dir, rel);
			const info = yield* fs.stat(full);
			out[rel] = info.type === "File" ? yield* fs.readFileString(full) : info.type;
		}
		return out;
	}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
