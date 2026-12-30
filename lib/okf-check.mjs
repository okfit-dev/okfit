// Runs this repository's own okfit over its own pages: the bundle `tooling` of okfit-dev/okf, mounted as
// .config/okfit.toml says. The pages cite this code, so this is where a citation of a file that moved shows.
//
// It judges okfit and reports the pages. What okfit finds in them is printed, as annotations under Actions, and never
// fails the run: okfit-dev/okf checks its own pages, and a page is not a reason to hold a change to the code. The run fails
// when the bundle cannot be mounted, or when okfit gives no report of it.

import { spawnSync } from "node:child_process";

const okfit = (args) => {
	const run = spawnSync("pnpm", ["exec", "okfit", ...args, "--root", ".", "--format", "json"], {
		encoding: "utf8",
		env: { ...process.env, NO_COLOR: "1" },
	});
	if (run.error) throw run.error;
	let envelope;
	try {
		envelope = JSON.parse(run.stdout);
	} catch {
		console.error(`okfit ${args.join(" ")} produced no JSON (exit ${run.status}):\n${run.stdout}${run.stderr}`);
		process.exit(1);
	}
	// An error envelope (`{ exit_code, error: { tag, message } }`) carries no results to report on.
	if (envelope.error !== undefined) {
		console.error(
			`okfit ${args.join(" ")} failed (exit ${run.status}): ${envelope.error.tag}: ${envelope.error.message}`,
		);
		process.exit(1);
	}
	return { status: run.status, envelope };
};

const BUNDLE = "tooling";
const ROOT = "bundles/shared/bundles/tooling";
const mount = spawnSync("pnpm", ["exec", "okfit", "bundles", "mount", "shared"], { stdio: "inherit" });
if (mount.status !== 0) {
	console.error(`okfit bundles mount failed (exit ${mount.status})`);
	process.exit(1);
}

const annotate = process.env.GITHUB_ACTIONS === "true";

const validate = okfit(["validate", "--bundle", BUNDLE]);
for (const d of validate.envelope.diagnostics ?? []) {
	const level = d.severity === "info" ? "notice" : "warning";
	const file = d.file ? `${ROOT}/${d.file}` : ROOT;
	const line = d.range?.line ?? 1;
	const text = `${d.code}: ${d.message}`;
	console.log(annotate ? `::${level} file=${file},line=${line}::${text}` : `${level} ${file}:${line} ${text}`);
}
const s = validate.envelope.summary;
const errors = s.conformance_errors + s.lint_errors + s.profile_errors;
console.log(`validate: ${errors} errors, ${s.lint_warnings} warnings, ${s.concepts} concepts`);
if (s.concepts === 0) {
	console.error(`okfit read no page of ${ROOT}`);
	process.exit(1);
}

const sync = okfit(["sync", "--bundle", BUNDLE, "--dry-run"]);
const pending = ["generated", "index", "log"].flatMap((family) =>
	(sync.envelope[family]?.written ?? []).map((path) => `${family}: ${path}`),
);
console.log(
	pending.length > 0
		? `sync --dry-run would write ${pending.length} file(s):\n  ${pending.join("\n  ")}`
		: "sync --dry-run: nothing to write",
);
