// Lints this repository's Markdown with its own okfit: the files that `[markdown] files` in .config/okfit.toml names. The
// pages of the mounted bundles are not among them, because okfit-dev/okf checks its own. `pnpm lint:md` runs it over all of
// them, and the pre-commit hook over the staged ones with `--fix`, less what the config leaves out. The changesets are
// markdownlint-cli2's (lib/configs/.markdownlint-cli2.jsonc).
//
//   node lib/lint-md.mjs [--fix] [file...]
//
// It runs the workspace's own bin, which reads okfit's source, so it needs an install and no build. An error fails the run,
// and so does a run over everything that finds nothing to lint.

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
// One name in braces is no glob to okfit, so there is always a second: one no file has. A run over everything names
// everything too: with no target, okfit would lint the mounted bundles, and `--fix` would write in them.
const glob = named.length > 0 ? `{${paths.map(literal).join(",")},/}` : "{**/*,.github/**/*}";
const report = (text) => console.log(`lint:md: ${text}`);
const nothing = () => {
	report("no file to lint among those named");
	process.exit(0);
};

const bin = join(root, "node_modules", ".bin", "okfit");
if (!existsSync(bin)) fail("okfit is not installed here. Run `pnpm install` first.");

const lint = () => {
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
			glob,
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

const { status, envelope } = lint();
// Before the bundles are mounted there is no bundle to look for a name in, and okfit says so with another error.
const unnamed = ({ tag, message }) =>
	tag === "TargetResolutionError" ||
	(tag === "ValidateUsageError" && message.includes("no file of [markdown] files, and no bundle"));
if (envelope.error !== undefined && named.length > 0 && unnamed(envelope.error)) nothing();
if (envelope.error !== undefined) fail(`okfit failed (exit ${status}): ${envelope.error.message}`);

const annotate = process.env.GITHUB_ACTIONS === "true";
let errors = 0;
for (const { bundle, code, file, message, range, severity } of envelope.diagnostics) {
	if (bundle !== undefined) continue;
	if (severity === "error") errors += 1;
	const path = file ?? "";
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

const refused = (envelope.lint_fixes?.outside?.refused ?? []).map(({ path, reason }) => `${path}: ${reason}`);
for (const line of refused) console.error(`not fixed: ${line}`);

const files = envelope.outside?.files ?? 0;
if (named.length === 0 && files === 0) fail("okfit linted no file. Look at [markdown] in .config/okfit.toml.");

if (errors > 0) console.error(`lint:md: ${errors} errors${fix ? " left that have no safe fix" : ""}`);
if (errors > 0 || unread.length > 0 || refused.length > 0 || status > 1) process.exit(1);
report(`no errors in ${files} files`);
