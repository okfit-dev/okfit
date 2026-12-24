// Lints this repository's Markdown with its own okfit: the files of okf/ and those `[markdown] files` in
// .config/okfit.toml names. `pnpm lint:md` runs it over all of them, and the pre-commit hook over the staged ones with
// `--fix`, less what the config leaves out. The changesets are markdownlint-cli2's (lib/configs/.markdownlint-cli2.jsonc).
//
//   node lib/lint-md.mjs [--fix] [file...]
//
// It runs the workspace's own bin, which reads okfit's source, so it needs an install and no build. Only the Markdown
// findings count: what else okfit says of the bundle is `pnpm okf:check`'s to report. An error fails the run, and so does a
// run over everything that finds nothing to lint in okf/ or outside it.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const fix = args.includes("--fix");
const named = args.filter((arg) => arg !== "--fix");

const fail = (message) => {
	console.error(`lint:md: ${message}`);
	process.exit(1);
};

/** A name as a glob that matches it alone. */
const literal = (file) => file.replace(/[\\{}[\]()*?!+@|,]/g, "\\$&");

// A commit may hold Markdown that the config leaves out, and okfit refuses a path outside its scope. A glob selects what
// the scope and it have in common, so the config stays the one list of what is linted: here and in a run over everything.
const paths = named.map((file) => relative(root, file).split(sep).join("/"));
// A bundle holds `.md` files alone, and none in a directory that starts with a dot.
const concepts = paths.filter((file) => /^okf\/(?!.*\/\.)[^.].*\.md$/i.test(file));
const others = paths.filter((file) => !file.startsWith("okf/")).map(literal);
// One name in braces is no glob to okfit, so there is always a second: one no file has.
const glob = others.length > 0 ? [`{${others.join(",")},/}`] : [];
const report = (text) => console.log(`lint:md: ${text}`);
const nothing = () => {
	report("no file to lint among those named");
	process.exit(0);
};
if (named.length > 0 && concepts.length + glob.length === 0) nothing();

const bin = join(root, "node_modules", ".bin", "okfit");
if (!existsSync(bin)) fail("okfit is not installed here. Run `pnpm install` first.");
if (!existsSync(join(root, "okf"))) fail("okf/ is not checked out here, and okfit needs the bundle its config names.");

const lint = (targets) => {
	const run = spawnSync(
		bin,
		[
			"lint",
			...(fix ? ["--fix", "--code", "markdown"] : []),
			"--skip-provenance",
			"--format",
			"json",
			"--root",
			root,
			"--",
			...targets,
		],
		{ cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, maxBuffer: 256 * 1024 * 1024 },
	);
	if (run.error) fail(`okfit did not start: ${run.error.message}`);
	try {
		return { status: run.status, envelope: JSON.parse(run.stdout) };
	} catch {
		fail(`okfit gave no report (exit ${run.status}):\n${run.stdout}${run.stderr}`);
	}
};

let { status, envelope } = lint([...concepts, ...glob]);
// The glob matches nothing okfit lints. Without it, only a file of okf/ is left to be refused.
if (envelope.error?.tag === "TargetResolutionError" && glob.length > 0) {
	if (concepts.length === 0) nothing();
	({ status, envelope } = lint(concepts));
}
if (envelope.error !== undefined) fail(`okfit failed (exit ${status}): ${envelope.error.message}`);

const pathOf = (bundle, file) => (bundle === undefined ? file : `okf/${file}`);
const annotate = process.env.GITHUB_ACTIONS === "true";
let errors = 0;
for (const { bundle, code, file, message, range, severity } of envelope.diagnostics) {
	if (bundle !== undefined && !code.startsWith("markdown/")) continue;
	if (severity === "error") errors += 1;
	const path = pathOf(bundle, file ?? "");
	// A range counts its lines from 0.
	const line = (range?.line ?? 0) + 1;
	const level = severity === "info" ? "notice" : severity;
	console.log(
		annotate
			? `::${level} file=${path},line=${line}::${code}: ${message}`
			: `${path}:${line} ${severity} ${code} ${message}`,
	);
}
const unread = envelope.outside?.unread ?? [];
for (const { file, reason } of unread) console.error(`not linted: ${file}: ${reason}`);

const fixes = envelope.lint_fixes;
const refused = [...(fixes?.bundles ?? []), ...(fixes?.outside === undefined ? [] : [fixes.outside])].flatMap((each) =>
	each.refused.map(({ path, reason }) => `${pathOf(each.bundle, path)}: ${reason}`),
);
for (const line of refused) console.error(`not fixed: ${line}`);

const covered = { "of okf/": envelope.summary.concepts, "outside it": envelope.outside?.files ?? 0 };
if (named.length === 0)
	for (const [where, files] of Object.entries(covered))
		if (files === 0) fail(`okfit linted no file ${where}. Look at [bundle] and [markdown] in .config/okfit.toml.`);

if (errors > 0) console.error(`lint:md: ${errors} errors${fix ? " left that have no safe fix" : ""}`);
if (errors > 0 || unread.length > 0 || refused.length > 0 || status > 1) process.exit(1);
report(
	`no errors in ${Object.entries(covered)
		.map(([where, files]) => `${files} files ${where}`)
		.join(" and ")}`,
);
