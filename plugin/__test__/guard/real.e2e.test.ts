/**
 * @module-tag e2e
 */

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { SIBLINGS_IMPORT } from "../../../lib/test/e2e-siblings.mjs";
import { ensureHookBundles } from "./build-bundle.js";

// The built guard bundle against the REAL okfit CLI (the built bin of packages/cli, its @okfit/* siblings
// loaded from their builds by the shared e2e switch, as the CLI's own e2e tests do), no stubs, no git, no network.
const bundle = fileURLToPath(new URL("../../hooks/pre-tool-use/guard.mjs", import.meta.url));
const bin = fileURLToPath(new URL("../../../packages/cli/dist/prod/npm/pkg/bin/okfit.js", import.meta.url));

describe("the guard bundle with the real okfit CLI", () => {
	beforeAll(() => {
		ensureHookBundles();
		// The CLI's built bin comes from `pnpm build`; the test run builds it first.
		if (!existsSync(bin)) throw new Error(`the built okfit bin is missing: ${bin}`);
	}, 120_000);

	const work = realpathSync(mkdtempSync(join(tmpdir(), "okfit-guard-real-")));
	const project = join(work, "project");
	for (const dir of [
		"okf",
		"vendor/open/.git",
		"vendor/closed/.git",
		"home",
		"cache",
		"state",
		"data",
		"config",
		"tmp",
	]) {
		mkdirSync(join(dir.startsWith("vendor") || dir === "okf" ? project : work, dir), { recursive: true });
	}
	writeFileSync(join(project, "okf", "index.md"), "# Index\n");
	writeFileSync(
		join(project, "okfit.toml"),
		[
			'[bundle]\npath = "okf"\nprofile = "none"\n',
			'[checkouts.open]\nrepo = "acme/open"\npath = "vendor/open"\nkind = "path"\naccess = "read-write"\n',
			'[checkouts.closed]\nrepo = "acme/closed"\npath = "vendor/closed"\nkind = "path"\n',
		].join("\n"),
	);

	const verdict = (file: string, from: string = project) => {
		const result = spawnSync("node", [bundle], {
			input: JSON.stringify({ tool: "Write", file_path: file, cwd: from, project_dir: from }),
			encoding: "utf8",
			env: {
				PATH: process.env.PATH ?? "",
				OKFIT_CLI_CMD: `${process.execPath} ${SIBLINGS_IMPORT.join(" ")} ${bin}`,
				HOME: join(work, "home"),
				XDG_CONFIG_HOME: join(work, "config"),
				XDG_STATE_HOME: join(work, "state"),
				XDG_CACHE_HOME: join(work, "cache"),
				XDG_DATA_HOME: join(work, "data"),
				TMPDIR: join(work, "tmp"),
				NO_COLOR: "1",
			},
		});
		return { out: JSON.parse(result.stdout) as { decision: string; reason?: string }, stderr: result.stderr };
	};

	it("allows a Write into the read-write checkout and denies one into the default checkout", () => {
		const allowed = verdict(join(project, "vendor", "open", "a.md"));
		expect(allowed.out).toEqual({ decision: "allow" });
		expect(allowed.stderr).toBe("");
		const denied = verdict(join(project, "vendor", "closed", "a.md"));
		expect(denied.out.decision).toBe("deny");
		expect(denied.out.reason?.split("\n")[0]).toBe(
			`okfit: refusing to write ${join(project, "vendor", "closed", "a.md")}.`,
		);
		expect(denied.out.reason).toContain('inside checkout "closed"');
	}, 60_000);

	it("denies a Write into a bundle only its own config makes read-only, and follows that file", () => {
		const infra = join(project, "vendor", "open", "infra");
		mkdirSync(infra);
		const config = readFileSync(join(project, "okfit.toml"), "utf8");
		writeFileSync(join(infra, "index.md"), "# Index\n");
		writeFileSync(join(infra, "okfit.toml"), '[bundle]\nprofile = "none"\n');
		writeFileSync(
			join(project, "okfit.toml"),
			config.replace('access = "read-write"\n', 'access = "read-write"\nbundles = ["infra"]\n'),
		);
		const target = join(infra, "a.md");
		expect(verdict(target).out).toEqual({ decision: "allow" });
		writeFileSync(join(infra, "okfit.toml"), '[bundle]\nprofile = "none"\naccess = "read"\n');
		const denied = verdict(target).out;
		expect(denied.decision).toBe("deny");
		expect(denied.reason).toContain('inside bundle "infra", which its own okfit.toml makes read-only');
		expect(verdict(join(project, "vendor", "open", "a.md")).out).toEqual({ decision: "allow" });
		writeFileSync(join(infra, "okfit.toml"), "[bundle\n");
		expect(verdict(target).out.reason).toContain("whose own okfit.toml could not be read");
		writeFileSync(join(project, "okfit.toml"), config);
	}, 60_000);

	it("notices a read-only bundle that appears later: in a mounted checkout, back in it, or with a checkout mounted deeper", () => {
		const config = readFileSync(join(project, "okfit.toml"), "utf8");
		const open = join(project, "vendor", "open");
		writeFileSync(join(open, "okfit.toml"), '[bundle_set]\ndiscover = ["**/okfit.toml"]\n');
		writeFileSync(
			join(project, "okfit.toml"),
			`${config}\n[checkouts.late]\nrepo = "acme/late"\npath = "vendor/deep/late"\nkind = "path"\naccess = "read-write"\n`,
		);
		const ceiling = '[bundle]\npath = "."\nprofile = "none"\naccess = "read"\n';
		const put = (dir: string) => {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "okfit.toml"), ceiling);
		};
		const fresh = join(open, "area", "fresh");
		mkdirSync(fresh, { recursive: true });
		expect(verdict(join(fresh, "a.md")).out.decision).toBe("allow");
		put(fresh);
		expect(verdict(join(fresh, "a.md")).out.reason).toContain('inside bundle "fresh", which its own okfit.toml');
		// It leaves, as on another branch, and comes back.
		renameSync(join(fresh, "okfit.toml"), join(work, "kept.toml"));
		expect(verdict(join(fresh, "a.md")).out.decision).toBe("allow");
		renameSync(join(work, "kept.toml"), join(fresh, "okfit.toml"));
		expect(verdict(join(fresh, "a.md")).out.decision).toBe("deny");
		const late = join(project, "vendor", "deep", "late");
		expect(verdict(join(late, "later", "a.md")).out.decision).toBe("allow");
		mkdirSync(late, { recursive: true });
		writeFileSync(join(late, "okfit.toml"), '[bundle_set]\ndiscover = ["*/okfit.toml"]\n');
		put(join(late, "later"));
		expect(verdict(join(late, "later", "a.md")).out.decision).toBe("deny");
		rmSync(join(open, "area"), { recursive: true });
		rmSync(join(open, "okfit.toml"));
		writeFileSync(join(project, "okfit.toml"), config);
	}, 60_000);

	it("keeps protecting every other read-only root when one bundle's config cannot be read", () => {
		const config = readFileSync(join(project, "okfit.toml"), "utf8");
		const infra = join(project, "table", "infra");
		mkdirSync(join(infra, "okfit.toml"), { recursive: true });
		writeFileSync(join(project, "okfit.toml"), `${config}\n[bundles.table]\npath = "table/infra"\n`);
		expect(verdict(join(infra, "a.md")).out.reason).toContain("to repair that file");
		expect(verdict(join(project, "vendor", "closed", "a.md")).out.reason).toContain('inside checkout "closed"');
		writeFileSync(join(project, "okfit.toml"), config);
	}, 60_000);

	it("keeps protecting a read-only checkout from a session started inside it, until it has a config of its own", () => {
		const closed = join(project, "vendor", "closed");
		const open = join(project, "vendor", "open");
		expect(verdict(join(open, "a.md"), open)).toEqual({ out: { decision: "allow" }, stderr: "" });
		const denied = verdict(join(closed, "a.md"), closed);
		expect(denied.out.decision).toBe("deny");
		expect(denied.out.reason).toContain('inside checkout "closed", which the project around it mounts read-only');
		expect(denied.out.reason).toContain(join(project, "okfit.toml"));
		// A sibling checkout is as read-only from here as it is from the project.
		expect(verdict(join(closed, "a.md"), open).out.decision).toBe("deny");
		writeFileSync(join(closed, "okfit.toml"), '[bundle]\npath = "okf"\nprofile = "none"\n');
		expect(verdict(join(closed, "a.md"), closed).out).toEqual({ decision: "allow" });
	}, 60_000);
});
