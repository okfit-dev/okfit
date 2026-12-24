// Lints this repository's Markdown with its own okfit: the files of okf/ and those `[markdown] files` in
// .config/okfit.toml names. `pnpm lint:md` runs it over all of them, and the pre-commit hook over the staged ones with
// `--fix`. The changesets are markdownlint-cli2's (lib/configs/.markdownlint-cli2.jsonc).
//
//   node lib/lint-md.mjs [--fix] [file...]
//
// It runs the workspace's own bin, which reads okfit's source, so it needs an install and no build. Only the Markdown
// findings count: what else okfit says of the bundle is `pnpm okf:check`'s to report. An error fails the run.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const fix = args.includes("--fix");
const named = args.filter((arg) => arg !== "--fix");

const fail = (message) => {
	console.error(`lint:md: ${message}`);
	process.exit(1);
};

/**
 * Whether a staged file is not okfit's to lint: a changeset, or one that `[markdown] exclude` leaves out. okfit refuses a
 * target outside its scope, and a commit may well hold one. A file missing here fails the commit with okfit's own message.
 */
const excluded = (file) =>
	file.startsWith(".changeset/") ||
	basename(file) === "CHANGELOG.md" ||
	file.startsWith("plugin/builds/") ||
	/(^|\/)__test__\/(.*\/)?fixtures\//.test(file);

const targets = named.map((file) => relative(root, file).split(sep).join("/")).filter((file) => !excluded(file));
if (named.length > 0 && targets.length === 0) process.exit(0);

const bin = join(root, "node_modules", ".bin", "okfit");
if (!existsSync(bin)) fail("okfit is not installed here. Run `pnpm install` first.");
if (!existsSync(join(root, "okf"))) fail("okf/ is not checked out here, and okfit needs the bundle its config names.");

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
let envelope;
try {
	envelope = JSON.parse(run.stdout);
} catch {
	fail(`okfit gave no report (exit ${run.status}):\n${run.stdout}${run.stderr}`);
}
if (envelope.error !== undefined) fail(`okfit failed (exit ${run.status}): ${envelope.error.message}`);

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

if (errors > 0) console.error(`lint:md: ${errors} errors${fix ? " left that have no safe fix" : ""}`);
process.exit(errors > 0 || unread.length > 0 || refused.length > 0 || run.status > 1 ? 1 : 0);
