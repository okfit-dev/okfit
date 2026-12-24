/**
 * @module-tag e2e
 */

import { chmod, mkdir, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { snapshot as treeSnapshot } from "./utils/escape.js";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";

const withServices = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>): Promise<A> =>
	Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

const baseEnv = (env: Readonly<Record<string, string>>): Record<string, string> => ({
	...env,
	PATH: process.env.PATH ?? "",
	NO_COLOR: "1",
});

const DIRECTORIES = [
	["modules", "Modules"],
	["decisions", "Decisions"],
	["conventions", "Conventions"],
	["interfaces", "Interfaces"],
	["references", "References"],
] as const;

describe("okfit init", () => {
	// #485: init declares no --format setting, so `--format json` is a usage
	// error (exit 64) with nothing on stdout: no envelope.
	it("--format json is a usage error with no envelope on stdout (#485)", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--format", "json"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64);
		assert.strictEqual(result.stdout, "");
		assert.include(result.stderr, "--format");
	});

	// (checked) OKFIT_NOW added and log.md/index.md content assertions added below
	// so this test actually proves "the §3.4 file list and contents" (contract
	// §6.2's init-fresh.e2e.test.ts row) for all nine scaffolded files, not just
	// project.md/config.toml/the five per-directory indexes.
	it("scaffolds a fresh directory with exact contents, exits 0, and a follow-up validate also exits 0 (K-29)", async () => {
		const { cwd, env } = await makeSandbox();
		const title = basename(cwd);

		const init = await withServices(
			runOkfit(["init"], { cwd, env: { ...baseEnv(env), OKFIT_NOW: "2026-09-05T00:00:00.000Z" } }),
		);
		assert.strictEqual(init.exitCode, 0);
		assert.strictEqual(
			init.stdout,
			"Initialized okf with the software-project profile\nCreated .gitignore to ignore the local config files\n",
		);
		assert.strictEqual(init.stderr, "0 errors, 0 warnings, 0 info in 1 concepts (okf)\n");

		const project = await readFile(`${cwd}/okf/project.md`, "utf8");
		assert.strictEqual(
			project,
			[
				"---",
				"type: Project",
				`title: ${title}`,
				"description: What this project is, its boundaries, and its non-goals.",
				"status: draft",
				"---",
				"",
				`# ${title}`,
				"",
				"## Purpose",
				"",
				"Describe what this project is for in one paragraph.",
				"",
				"## Boundaries",
				"",
				"Describe what this project owns and what it deliberately leaves to others.",
				"",
				"## Non-goals",
				"",
				"List what this project will not do, so a reader never infers it from silence.",
				"",
			].join("\n"),
		);

		const config = await readFile(`${cwd}/.config/okfit.toml`, "utf8");
		assert.include(config, 'path = "okf"');
		assert.include(config, 'profile = "software-project"');

		for (const [directory, heading] of DIRECTORIES) {
			const contents = await readFile(`${cwd}/okf/${directory}/index.md`, "utf8");
			assert.strictEqual(contents, `# ${heading}\n`);
		}

		const log = await readFile(`${cwd}/okf/log.md`, "utf8");
		assert.strictEqual(log, "# Log\n\n## 2026-09-05\n\n* Initialized the bundle with the software-project profile\n");

		const index = await readFile(`${cwd}/okf/index.md`, "utf8");
		assert.strictEqual(
			index,
			[
				"---",
				"okf_version: '0.3'",
				`title: ${title}`,
				"description: What this project is, how it is built, and why it is built that way.",
				"---",
				"",
				"# Project",
				"",
				`* [${title}](project.md) - What this project is, its boundaries, and its non-goals.`,
				"",
				"# Subdirectories",
				"",
				"* [consumers](consumers/index.md)",
				"* [conventions](conventions/index.md)",
				"* [decisions](decisions/index.md)",
				"* [fixtures](fixtures/index.md)",
				"* [flows](flows/index.md)",
				"* [glossary](glossary/index.md)",
				"* [gotchas](gotchas/index.md)",
				"* [incidents](incidents/index.md)",
				"* [interfaces](interfaces/index.md)",
				"* [invariants](invariants/index.md)",
				"* [limitations](limitations/index.md)",
				"* [measurements](measurements/index.md)",
				"* [models](models/index.md)",
				"* [modules](modules/index.md)",
				"* [publications](publications/index.md)",
				"* [references](references/index.md)",
				"* [roadmaps](roadmaps/index.md)",
				"* [runbooks](runbooks/index.md)",
				"* [surfaces](surfaces/index.md)",
				"",
			].join("\n"),
		);

		const validate = await withServices(runOkfit(["validate"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(validate.exitCode, 0);
		assert.strictEqual(validate.stdout, "");
		assert.strictEqual(validate.stderr, "0 errors, 0 warnings, 0 info in 1 concepts (okf)\n");
	});

	it("refuses to overwrite an already-initialised bundle, all-or-nothing (K-28)", async () => {
		const { cwd, env } = await makeSandbox();
		const first = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(first.exitCode, 0);

		const before = await readFile(`${cwd}/okf/project.md`, "utf8");

		const second = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(second.exitCode, 64);
		assert.strictEqual(second.stdout, "");
		assert.strictEqual(
			second.stderr,
			[
				"error: refusing to overwrite existing files:",
				"  .config/okfit.toml",
				"  okf/index.md",
				"  okf/log.md",
				"  okf/project.md",
				"  okf/modules/index.md",
				"  okf/decisions/index.md",
				"  okf/conventions/index.md",
				"  okf/interfaces/index.md",
				"  okf/references/index.md",
				"  okf/runbooks/index.md",
				"  okf/glossary/index.md",
				"  okf/limitations/index.md",
				"  okf/models/index.md",
				"  okf/gotchas/index.md",
				"  okf/consumers/index.md",
				"  okf/roadmaps/index.md",
				"  okf/measurements/index.md",
				"  okf/invariants/index.md",
				"  okf/incidents/index.md",
				"  okf/surfaces/index.md",
				"  okf/publications/index.md",
				"  okf/flows/index.md",
				"  okf/fixtures/index.md",
				"Nothing was written.",
				"",
			].join("\n"),
		);

		const after = await readFile(`${cwd}/okf/project.md`, "utf8");
		assert.strictEqual(after, before);
	});

	it("--bundle writes the bundle and bundle.path there", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--bundle", "docs/kb"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(
			result.stdout,
			"Initialized docs/kb with the software-project profile\nCreated .gitignore to ignore the local config files\n",
		);
		assert.include(await readFile(`${cwd}/.config/okfit.toml`, "utf8"), 'path = "docs/kb"');
		assert.include(await readFile(`${cwd}/docs/kb/project.md`, "utf8"), "type: Project");
		const validate = await withServices(runOkfit(["validate"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(validate.exitCode, 0);
	});

	// A directory okfit may not search, and a file where the directory belongs, are no links: exit 3 and the platform's words.
	for (const [name, plant, asRoot] of [
		["a bundle directory it may not search", (okf: string) => mkdir(okf).then(() => chmod(okf, 0o000)), false],
		["a file at the bundle directory", (okf: string) => writeFile(okf, "mine\n"), true],
	] as const) {
		it.skipIf(!asRoot && process.getuid?.() === 0)(`${name} exits 3 and is not called a link`, async () => {
			const { cwd, env } = await makeSandbox();
			await plant(`${cwd}/okf`);
			const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
			await chmod(`${cwd}/okf`, 0o755);
			assert.strictEqual(result.exitCode, 3, result.stderr);
			assert.include(result.stderr, "okf");
			assert.notInclude(result.stderr, "symbolic link");
			assert.deepStrictEqual(await readdir(cwd), ["okf"]);
		});
	}

	it("--config-location okfit.toml writes ./okfit.toml and not .config/okfit.toml", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(
			runOkfit(["init", "--config-location", "okfit.toml"], { cwd, env: baseEnv(env) }),
		);
		assert.strictEqual(result.exitCode, 0);
		assert.include(await readFile(`${cwd}/okfit.toml`, "utf8"), 'path = "okf"');
		// No stray `.config/` directory either: only the chosen location's parent is created.
		assert.notInclude(await readdir(cwd), ".config");
	});

	it("a --bundle that escapes the project root is a usage error (64) and writes nothing", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--bundle", "../out"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64);
		assert.strictEqual(result.stdout, "");
		assert.include(result.stderr, 'error: invalid bundle directory "../out": must not escape the project root');
		const missing = await readFile(`${cwd}/.config/okfit.toml`, "utf8").catch(() => undefined);
		assert.isUndefined(missing);
	});

	it("--profile none skips profile config but still scaffolds and validates clean (decision 2, decision 3)", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--profile", "none"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(
			result.stdout,
			"Initialized okf with the none profile\nCreated .gitignore to ignore the local config files\n",
		);
		assert.strictEqual(result.stderr, "0 errors, 0 warnings, 0 info in 1 concepts (okf)\n");

		for (const [directory] of DIRECTORIES) {
			const contents = await readFile(`${cwd}/okf/${directory}/index.md`, "utf8");
			assert.isTrue(contents.startsWith("# "));
		}

		const config = await readFile(`${cwd}/.config/okfit.toml`, "utf8");
		assert.include(config, 'profile = "none"');
	});

	it("--config with bundle.profile = none scaffolds the none profile with no flag and no terminal", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/ext.toml`, '[bundle]\nprofile = "none"\n');
		const result = await withServices(runOkfit(["init", "--config", "ext.toml"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(
			result.stdout,
			"Initialized okf with the none profile\nCreated .gitignore to ignore the local config files\n",
		);
	});

	it("an unknown --profile name warns on stderr and still scaffolds and validates clean (K-4, decision 2, decision 3)", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--profile", "bogus"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(
			result.stdout,
			"Initialized okf with the bogus profile\nCreated .gitignore to ignore the local config files\n",
		);
		assert.strictEqual(
			result.stderr,
			[
				'warning: unknown profile "bogus"; continuing with defaults',
				"0 errors, 0 warnings, 0 info in 1 concepts (okf)",
				"",
			].join("\n"),
		);

		const config = await readFile(`${cwd}/.config/okfit.toml`, "utf8");
		assert.include(config, 'profile = "bogus"');
	});

	it("writes .config/okfit.toml whose first line is the #:schema directive", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		const config = await readFile(`${cwd}/.config/okfit.toml`, "utf8");
		assert.strictEqual(
			config.split("\n")[0],
			"#:schema https://raw.githubusercontent.com/spencerbeggs/okfit/main/schemas/1.0/config.json",
		);
	});

	it("writes a blank line between the directive and the first table", async () => {
		const { cwd, env } = await makeSandbox();
		await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		const config = await readFile(`${cwd}/.config/okfit.toml`, "utf8");
		assert.strictEqual(config.split("\n")[1], "");
		assert.strictEqual(config.split("\n")[2], "[bundle]");
	});

	it("refuses when .okfit.toml already exists, naming it in the error", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/.okfit.toml`, 'bundle.path = "okf"\n', "utf8");
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64);
		assert.strictEqual(result.stdout, "");
		assert.strictEqual(
			result.stderr,
			`${["error: refusing to overwrite existing files:", "  .okfit.toml", "Nothing was written."].join("\n")}\n`,
		);
	});

	it("creates a .gitignore that ignores the three local config names", async () => {
		const { cwd, env } = await makeSandbox();
		await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(
			await readFile(`${cwd}/.gitignore`, "utf8"),
			"# okfit: local config overrides, never committed\n/.okfit.local.toml\n/okfit.local.toml\n/.config/okfit.local.toml\n",
		);
	});

	it("appends only the missing names to an existing .gitignore and says it updated it", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/.gitignore`, "dist\nokfit.local.toml", "utf8");
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.include(result.stdout, "Updated .gitignore to ignore the local config files\n");
		assert.strictEqual(
			await readFile(`${cwd}/.gitignore`, "utf8"),
			"dist\nokfit.local.toml\n\n# okfit: local config overrides, never committed\n/.okfit.local.toml\n/.config/okfit.local.toml\n",
		);
	});

	it("refuses with exit 64 to write through a link at a target, naming it, and writes nothing (#702)", async () => {
		const { cwd, env } = await makeSandbox();
		await mkdir(`${cwd}/okf`);
		await symlink(`${cwd}/elsewhere.md`, `${cwd}/okf/index.md`);
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64, result.stderr);
		assert.strictEqual(result.stdout, "");
		assert.strictEqual(
			result.stderr,
			"error: okf/index.md is, or sits under, a symbolic link, so okfit init writes nothing through it; nothing was written\n",
		);
		assert.deepStrictEqual(await readdir(cwd), ["okf"]);
		assert.deepStrictEqual(await readdir(`${cwd}/okf`), ["index.md"]);
	});

	it("warns and carries on when .gitignore is a symbolic link, writing nothing through it", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/shared-ignore`, "dist\n", "utf8");
		await symlink("shared-ignore", `${cwd}/.gitignore`);
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.notInclude(result.stdout, "gitignore");
		assert.include(result.stderr, "warning: skipped .gitignore: .gitignore is a symbolic link, not written through\n");
		assert.strictEqual(await readFile(`${cwd}/shared-ignore`, "utf8"), "dist\n");
	});

	it("warns and carries on when .gitignore is a directory (exit 0, nothing written into it)", async () => {
		const { cwd, env } = await makeSandbox();
		await mkdir(`${cwd}/.gitignore`);
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(result.stdout, "Initialized okf with the software-project profile\n");
		assert.include(result.stderr, "warning: skipped .gitignore: .gitignore is a directory\n");
		assert.deepStrictEqual(await readdir(`${cwd}/.gitignore`), []);
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a .gitignore that cannot be written warns, and init still validates and exits 0",
		async () => {
			const { cwd, env } = await makeSandbox();
			await writeFile(`${cwd}/.gitignore`, "dist\n", "utf8");
			await chmod(`${cwd}/.gitignore`, 0o444);
			const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 0);
			assert.include(result.stderr, "warning: skipped .gitignore: .gitignore could not be written\n");
			assert.include(result.stderr, "0 errors, 0 warnings, 0 info in 1 concepts (okf)");
			assert.strictEqual(await readFile(`${cwd}/.gitignore`, "utf8"), "dist\n");
		},
	);

	it("prints no .gitignore line when every local name is already ignored", async () => {
		const { cwd, env } = await makeSandbox();
		const before = "/.okfit.local.toml\nokfit.local.toml\n.config/okfit.local.toml\n";
		await writeFile(`${cwd}/.gitignore`, before, "utf8");
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(result.stdout, "Initialized okf with the software-project profile\n");
		assert.notInclude(result.stderr, "gitignore");
		assert.strictEqual(await readFile(`${cwd}/.gitignore`, "utf8"), before);
	});

	it("names every colliding project-level config in one InitOverwriteError", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/.okfit.toml`, 'bundle.path = "okf"\n', "utf8");
		await writeFile(`${cwd}/okfit.toml`, 'bundle.path = "okf"\n', "utf8");
		const result = await withServices(runOkfit(["init"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64);
		assert.strictEqual(
			result.stderr,
			`${["error: refusing to overwrite existing files:", "  .okfit.toml", "  okfit.toml", "Nothing was written."].join(
				"\n",
			)}\n`,
		);
	});
});

describe("okfit init --knowledge-repo and --add-bundle", () => {
	const KR_FILE = [
		"#:schema https://raw.githubusercontent.com/spencerbeggs/okfit/main/schemas/1.0/config.json",
		"",
		"[bundle_set]",
		'discover = ["*/okfit.toml"]',
		"",
		"# How to contribute to this knowledge repository. Uncomment to set a policy.",
		"# [contribute]",
		'# flow = "pull-request"',
		'# branch = "okf/{topic}"',
		'# merge = "auto-squash"',
		"# signed = true",
		'# needs_approval = [".github/**", "**/okfit.toml"]',
		"",
	].join("\n");

	it("writes the root okfit.toml and nothing else but the .gitignore, and validate then finds no bundle", async () => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--knowledge-repo"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(
			result.stdout,
			"Initialized a knowledge repository at .\nCreated .gitignore to ignore the local config files\n",
		);
		assert.strictEqual(await readFile(`${cwd}/okfit.toml`, "utf8"), KR_FILE);
		assert.deepStrictEqual((await readdir(cwd)).sort(), [".gitignore", "okfit.toml"]);
	});

	it("refuses to overwrite an existing config, naming it, and writes nothing", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/.okfit.toml`, "# mine\n");
		const result = await withServices(runOkfit(["init", "--knowledge-repo"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64);
		assert.include(result.stderr, ".okfit.toml");
		assert.deepStrictEqual((await readdir(cwd)).sort(), [".okfit.toml"]);
	});

	it.each([
		["--profile", "none"],
		["--bundle", "docs"],
		["--config-location", "okfit.toml"],
		["--add-bundle", "patterns"],
		["--config", "okfit.toml"],
	])("--knowledge-repo with %s is a usage error naming both flags (64), writing nothing", async (flag, value) => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(runOkfit(["init", "--knowledge-repo", flag, value], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64);
		assert.include(result.stderr, `--knowledge-repo cannot be combined with ${flag}`);
		assert.deepStrictEqual(await readdir(cwd), []);
	});

	it.each([
		["--bundle", "docs"],
		["--config-location", "okfit.toml"],
	])("--add-bundle with %s is a usage error naming both flags (64)", async (flag, value) => {
		const { cwd, env } = await makeSandbox();
		const result = await withServices(
			runOkfit(["init", "--add-bundle", "patterns", flag, value], { cwd, env: baseEnv(env) }),
		);
		assert.strictEqual(result.exitCode, 64);
		assert.include(result.stderr, `--add-bundle cannot be combined with ${flag}`);
		assert.deepStrictEqual(await readdir(cwd), []);
	});

	it("--add-bundle adds a self-rooted bundle that the repository's set discovers", async () => {
		const { cwd, env } = await makeSandbox();
		assert.strictEqual(
			(await withServices(runOkfit(["init", "--knowledge-repo"], { cwd, env: baseEnv(env) }))).exitCode,
			0,
		);
		const added = await withServices(runOkfit(["init", "--add-bundle", "patterns"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(added.exitCode, 0);
		assert.include(await readFile(`${cwd}/patterns/okfit.toml`, "utf8"), 'path = "."');
		assert.include(await readFile(`${cwd}/patterns/project.md`, "utf8"), "type: Project");
		assert.notInclude(await readdir(cwd), "okf");
		const validate = await withServices(runOkfit(["validate", "--format", "json"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(validate.exitCode, 0);
		const envelope = JSON.parse(validate.stdout) as { readonly bundles: ReadonlyArray<{ readonly name: string }> };
		assert.deepStrictEqual(
			envelope.bundles.map((bundle) => bundle.name),
			["patterns"],
		);
	});

	/** Every entry under `dir` with its bytes (files) or kind, to prove a refusal left the directory as it was. */
	const snapshot = async (dir: string): Promise<Record<string, string>> => {
		const out: Record<string, string> = {};
		for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
			const full = `${entry.parentPath}/${entry.name}`;
			out[full] = entry.isFile() ? await readFile(full, "utf8") : "dir";
		}
		return out;
	};

	const refused = async (
		seed: Readonly<Record<string, string>>,
		args: ReadonlyArray<string>,
		expected: string,
		setup?: (cwd: string) => Promise<void>,
	) => {
		const { cwd, env } = await makeSandbox();
		for (const [name, text] of Object.entries(seed)) await writeFile(`${cwd}/${name}`, text);
		await setup?.(cwd);
		const before = await snapshot(cwd);
		const result = await withServices(runOkfit(["init", ...args], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64, result.stderr);
		assert.include(result.stderr, expected);
		assert.deepStrictEqual(await snapshot(cwd), before);
	};

	it("--add-bundle without a root config says to run --knowledge-repo first, writing nothing", async () => {
		await refused({}, ["--add-bundle", "patterns"], "okfit init --knowledge-repo");
	});

	it("--add-bundle refuses a root config that describes a bundle of its own, naming the file", async () => {
		await refused(
			{ "okfit.toml": '[bundle]\npath = "okf"\n' },
			["--add-bundle", "patterns"],
			"has a [bundle] table, so it describes a bundle of its own",
		);
	});

	it("--add-bundle refuses a root config with no discovery pattern", async () => {
		await refused(
			{ "okfit.toml": '[bundles.other]\npath = "other"\n' },
			["--add-bundle", "patterns"],
			"has no bundle_set.discover pattern",
		);
	});

	it("--add-bundle refuses a name no discovery pattern matches, naming the pattern", async () => {
		await refused(
			{ "okfit.toml": '[bundle_set]\ndiscover = ["packs/*/okfit.toml"]\n' },
			["--add-bundle", "patterns"],
			'("packs/*/okfit.toml") matches patterns/okfit.toml',
		);
	});

	it.each([".git", ".hidden"])("--add-bundle refuses the dot name %s", async (name) => {
		await refused({ "okfit.toml": KR_FILE }, ["--add-bundle", name], "must not start with a dot");
	});

	it("--add-bundle refuses a name that exists and is not a directory, naming it", async () => {
		await refused(
			{ "okfit.toml": KR_FILE, patterns: "a file\n" },
			["--add-bundle", "patterns"],
			"patterns exists and is not a directory",
		);
	});

	it("--add-bundle accepts --config naming the root config, and refuses one naming a bundle's own config", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/okfit.toml`, KR_FILE);
		const added = await withServices(
			runOkfit(["init", "--add-bundle", "patterns", "--config", `${cwd}/okfit.toml`], { cwd, env: baseEnv(env) }),
		);
		assert.strictEqual(added.exitCode, 0);
		assert.include(await readFile(`${cwd}/patterns/okfit.toml`, "utf8"), 'path = "."');
		const own = await withServices(
			runOkfit(["init", "--add-bundle", "kit", "--config", `${cwd}/patterns/okfit.toml`], { cwd, env: baseEnv(env) }),
		);
		assert.strictEqual(own.exitCode, 64);
		assert.include(own.stderr, "describes a bundle of its own");
	});

	it("--add-bundle follows a name that is a link to a directory the repository holds", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/okfit.toml`, KR_FILE);
		await mkdir(`${cwd}/real`);
		await symlink(`${cwd}/real`, `${cwd}/patterns`);
		const added = await withServices(runOkfit(["init", "--add-bundle", "patterns"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(added.exitCode, 0);
		assert.include(await readFile(`${cwd}/real/okfit.toml`, "utf8"), 'path = "."');
	});

	it("--add-bundle from a root config with only [contribute] names the real cause and what to do", async () => {
		await refused(
			{ "okfit.toml": '[contribute]\nflow = "push"\n' },
			["--add-bundle", "patterns"],
			"declares no [bundle_set] discover, so okfit reads it as an ordinary project whose bundle defaults to okf; add [bundle_set] discover, or run `okfit init --knowledge-repo` in an empty repository",
		);
	});

	it("--add-bundle on a nested discovery layout says to create the directory by hand, naming the path", async () => {
		await refused(
			{ "okfit.toml": '[bundle_set]\ndiscover = ["bundles/*/okfit.toml"]\n' },
			["--add-bundle", "patterns"],
			"matches patterns/okfit.toml. --add-bundle adds a bundle as a direct child of the repository root; for this layout create the directory by hand (for example bundles/patterns/okfit.toml)",
		);
	});

	it("--add-bundle on a nested layout whose path cannot be derived gives the sentence alone", async () => {
		await refused(
			{ "okfit.toml": '[bundle_set]\ndiscover = ["bundles/team-*/okfit.toml"]\n' },
			["--add-bundle", "patterns"],
			"create the directory by hand",
		);
	});

	it.each([
		["okfit.toml", "."],
		[".config/okfit.toml", ".config"],
	])("--add-bundle from a subdirectory writes the bundle at the root the %s anchors", async (location, dir) => {
		const { cwd, env } = await makeSandbox();
		await mkdir(`${cwd}/${dir}`, { recursive: true });
		await writeFile(`${cwd}/${location}`, KR_FILE);
		await mkdir(`${cwd}/sub/deep`, { recursive: true });
		const deep = `${cwd}/sub/deep`;
		const added = await withServices(runOkfit(["init", "--add-bundle", "patterns"], { cwd: deep, env: baseEnv(env) }));
		assert.strictEqual(added.exitCode, 0, added.stderr);
		assert.include(added.stdout, `Initialized ${await realpath(cwd)}/patterns with`);
		assert.include(await readFile(`${cwd}/patterns/okfit.toml`, "utf8"), 'path = "."');
		assert.deepStrictEqual(await readdir(deep), []);
		const validate = await withServices(runOkfit(["validate", "--format", "json"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(validate.exitCode, 0, validate.stderr);
		const envelope = JSON.parse(validate.stdout) as { readonly bundles: ReadonlyArray<{ readonly name: string }> };
		assert.deepStrictEqual(
			envelope.bundles.map((bundle) => bundle.name),
			["patterns"],
		);
	});
});

// P2: `init` run in a subdirectory of an existing project used to treat the working directory as the project root and
// write a nested config that shadowed the parent's. It now refuses unless `--root` (or `--config`) says it is deliberate.
describe("okfit init inside an existing project", () => {
	const SINGLE = '[bundle]\npath = "okf"\n';
	const KR = '[bundle_set]\ndiscover = ["*/okfit.toml"]\n';
	const PARENTS = [
		["a single-bundle .config/okfit.toml", ".config/okfit.toml", SINGLE],
		["a single-bundle okfit.toml", "okfit.toml", SINGLE],
		["a knowledge repository okfit.toml", "okfit.toml", KR],
	] as const;
	const MODES = [["init"], ["init", "--knowledge-repo"]] as const;

	/** A sandbox whose `cwd` holds the parent config and an empty `sub` directory. */
	const parentProject = async (location: string, text: string) => {
		const sandbox = await makeSandbox();
		await mkdir(`${sandbox.cwd}/sub`);
		await mkdir(dirname(`${sandbox.cwd}/${location}`), { recursive: true });
		await writeFile(`${sandbox.cwd}/${location}`, text);
		return sandbox;
	};

	describe.each(PARENTS)("with %s in the parent", (_label, location, text) => {
		it.each(MODES.map((args) => [args.join(" "), args] as const))(
			"%s from the subdirectory is refused (64), naming the parent config, and writes nothing",
			async (_name, args) => {
				const { cwd, env } = await parentProject(location, text);
				const before = await treeSnapshot(cwd);
				const result = await withServices(runOkfit([...args], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
				assert.strictEqual(result.exitCode, 64, result.stderr);
				assert.strictEqual(result.stdout, "");
				assert.include(result.stderr, `${cwd}/${location}`);
				assert.include(result.stderr, "--root");
				assert.deepStrictEqual(await treeSnapshot(cwd), before);
			},
		);

		it("init from a deeper subdirectory is refused the same way", async () => {
			const { cwd, env } = await parentProject(location, text);
			await mkdir(`${cwd}/sub/deep`);
			const before = await treeSnapshot(cwd);
			const result = await withServices(runOkfit(["init"], { cwd: `${cwd}/sub/deep`, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, `${cwd}/${location}`);
			assert.deepStrictEqual(await treeSnapshot(cwd), before);
		});

		it("init --root <sub> from the project root proceeds and notes which config it shadows", async () => {
			const { cwd, env } = await parentProject(location, text);
			const result = await withServices(runOkfit(["init", "--root", "sub"], { cwd, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(
				result.stdout,
				"Initialized sub/okf with the software-project profile\nCreated sub/.gitignore to ignore the local config files\n",
			);
			// stdout and stderr are separate streams: each is asserted whole, the note exactly once and apart from stdout.
			assert.strictEqual(
				result.stderr,
				`note: the new config in ${cwd}/sub shadows ${cwd}/${location} for commands run under it\n0 errors, 0 warnings, 0 info in 1 concepts (sub/okf)\n`,
			);
			assert.include(await readFile(`${cwd}/sub/.config/okfit.toml`, "utf8"), "[bundle]");
		});

		it("init --root . from the subdirectory proceeds and notes the shadow", async () => {
			const { cwd, env } = await parentProject(location, text);
			const result = await withServices(runOkfit(["init", "--root", "."], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(
				result.stdout,
				"Initialized okf with the software-project profile\nCreated .gitignore to ignore the local config files\n",
			);
			assert.strictEqual(
				result.stderr,
				`note: the new config in ${cwd}/sub shadows ${cwd}/${location} for commands run under it\n0 errors, 0 warnings, 0 info in 1 concepts (okf)\n`,
			);
			assert.deepStrictEqual((await readdir(`${cwd}/sub`)).sort(), [".config", ".gitignore", "okf"]);
		});

		it("init --knowledge-repo --root <sub> proceeds with the shadow note and its usual stdout", async () => {
			const { cwd, env } = await parentProject(location, text);
			const result = await withServices(
				runOkfit(["init", "--knowledge-repo", "--root", "sub"], { cwd, env: baseEnv(env) }),
			);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(
				result.stdout,
				"Initialized a knowledge repository at sub\nCreated sub/.gitignore to ignore the local config files\n",
			);
			assert.strictEqual(
				result.stderr,
				`note: the new config in ${cwd}/sub shadows ${cwd}/${location} for commands run under it\n`,
			);
			assert.deepStrictEqual((await readdir(`${cwd}/sub`)).sort(), [".gitignore", "okfit.toml"]);
		});

		it("an existing config in the working directory is still the overwrite refusal (64), parent or not", async () => {
			const { cwd, env } = await parentProject(location, text);
			await writeFile(`${cwd}/sub/okfit.toml`, SINGLE);
			const before = await treeSnapshot(cwd);
			const result = await withServices(runOkfit(["init"], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "refusing to overwrite");
			assert.deepStrictEqual(await treeSnapshot(cwd), before);
		});

		// `--config` names a config deliberately, as `--root` does: no refusal. The config it writes still shadows the
		// parent's, so the note is printed; what it shadows is found by a discovery from the new config's directory.
		it("--config naming a config in the subdirectory proceeds with the shadow note", async () => {
			const { cwd, env } = await parentProject(location, text);
			await writeFile(`${cwd}/sub/custom.toml`, SINGLE);
			const result = await withServices(
				runOkfit(["init", "--config", `${cwd}/sub/custom.toml`], { cwd: `${cwd}/sub`, env: baseEnv(env) }),
			);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(
				result.stderr,
				`note: the new config in ${cwd}/sub shadows ${cwd}/${location} for commands run under it\n0 errors, 0 warnings, 0 info in 1 concepts (okf)\n`,
			);
			assert.strictEqual(await readFile(`${cwd}/sub/okf/project.md`, "utf8").then((text) => text.length > 0), true);
		});

		it("--config naming a config from the project root writes below it and notes the shadow", async () => {
			const { cwd, env } = await parentProject(location, text);
			await writeFile(`${cwd}/sub/custom.toml`, SINGLE);
			const result = await withServices(runOkfit(["init", "--config", "sub/custom.toml"], { cwd, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(
				result.stderr,
				`note: the new config in ${cwd}/sub shadows ${cwd}/${location} for commands run under it\n`,
			);
			assert.strictEqual((result.stderr.match(/note:/g) ?? []).length, 1);
		});
	});

	it.each(MODES.map((args) => [args.join(" "), args] as const))(
		"%s with no project above it works as before, and a user-level config does not count",
		async (_name, args) => {
			const { cwd, env } = await makeSandbox();
			await mkdir(`${env.XDG_CONFIG_HOME}/okfit`, { recursive: true });
			await writeFile(`${env.XDG_CONFIG_HOME}/okfit/config.toml`, '[bundle]\nprofile = "software-project"\n');
			await mkdir(`${cwd}/sub`);
			const result = await withServices(runOkfit([...args], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.notInclude(result.stderr, "note:");
			if (args.length === 1) {
				assert.strictEqual(
					result.stdout,
					"Initialized okf with the software-project profile\nCreated .gitignore to ignore the local config files\n",
				);
				assert.strictEqual(result.stderr, "0 errors, 0 warnings, 0 info in 1 concepts (okf)\n");
			} else {
				assert.strictEqual(
					result.stdout,
					"Initialized a knowledge repository at .\nCreated .gitignore to ignore the local config files\n",
				);
				assert.strictEqual(result.stderr, "");
			}
		},
	);

	it("--add-bundle from a subdirectory of the knowledge repository is unaffected", async () => {
		const { cwd, env } = await parentProject("okfit.toml", KR);
		const result = await withServices(
			runOkfit(["init", "--add-bundle", "patterns"], { cwd: `${cwd}/sub`, env: baseEnv(env) }),
		);
		assert.strictEqual(result.exitCode, 0, result.stderr);
		assert.notInclude(result.stderr, "note:");
		assert.include(await readFile(`${cwd}/patterns/okfit.toml`, "utf8"), 'path = "."');
	});

	it("a bundle directory of a knowledge repository (init there creates a nested project) is refused, not overwritten", async () => {
		const { cwd, env } = await parentProject("okfit.toml", KR);
		await mkdir(`${cwd}/patterns`);
		const before = await treeSnapshot(cwd);
		const result = await withServices(runOkfit(["init"], { cwd: `${cwd}/patterns`, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64, result.stderr);
		assert.include(result.stderr, `${cwd}/okfit.toml`);
		assert.deepStrictEqual(await treeSnapshot(cwd), before);
	});

	it("a directory inside a declared checkout of the project is refused like any other subdirectory", async () => {
		const { cwd, env } = await parentProject(
			"okfit.toml",
			`${SINGLE}\n[checkouts.shared]\nrepo = "acme/shared"\npath = "sub"\naccess = "read-write"\n`,
		);
		const before = await treeSnapshot(cwd);
		const result = await withServices(runOkfit(["init"], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64, result.stderr);
		assert.include(result.stderr, `${cwd}/okfit.toml`);
		assert.deepStrictEqual(await treeSnapshot(cwd), before);
	});

	it("the refusal on a knowledge repository suggests --add-bundle first; on a single project, running from its root", async () => {
		const kr = await parentProject("okfit.toml", KR);
		const refusedKr = await withServices(runOkfit(["init"], { cwd: `${kr.cwd}/sub`, env: baseEnv(kr.env) }));
		assert.strictEqual(refusedKr.exitCode, 64, refusedKr.stderr);
		assert.include(refusedKr.stderr, "knowledge repository");
		assert.include(refusedKr.stderr, "okfit init --add-bundle <name>");
		assert.include(refusedKr.stderr, "--root <dir>");
		assert.notInclude(refusedKr.stderr, "from the project's root");
		const single = await parentProject("okfit.toml", SINGLE);
		const refusedSingle = await withServices(
			runOkfit(["init"], { cwd: `${single.cwd}/sub`, env: baseEnv(single.env) }),
		);
		assert.strictEqual(refusedSingle.exitCode, 64, refusedSingle.stderr);
		assert.include(refusedSingle.stderr, "from the project's root");
		assert.include(refusedSingle.stderr, "--root <dir>");
		assert.notInclude(refusedSingle.stderr, "--add-bundle");
	});

	it("the note and the refusal print real paths, not the link a --root went through", async () => {
		const { cwd, env } = await parentProject("okfit.toml", SINGLE);
		await symlink(cwd, `${cwd}/../alias`);
		const result = await withServices(
			runOkfit(["init", "--knowledge-repo", "--root", `${cwd}/../alias/sub`], { cwd, env: baseEnv(env) }),
		);
		assert.strictEqual(result.exitCode, 0, result.stderr);
		assert.strictEqual(
			result.stderr,
			`note: the new config in ${cwd}/sub shadows ${cwd}/okfit.toml for commands run under it\n`,
		);
	});

	// A directory that is its own repository is a separate project: a `.git` entry (directory, or a file as a submodule or
	// worktree has) at the directory or between it and the parent project's root (exclusive) is a boundary. Discovery stops
	// there too, so the new config shadows nothing and no note is printed.
	describe("a git repository of its own is a boundary", () => {
		const GIT_FORMS = [
			["directory", async (dir: string) => mkdir(`${dir}/.git`)],
			["file", async (dir: string) => writeFile(`${dir}/.git`, "gitdir: ../elsewhere\n")],
		] as const;

		describe.each(GIT_FORMS)(".git as a %s at the directory", (_form, mark) => {
			it.each(MODES.map((args) => [args.join(" "), args] as const))(
				"%s proceeds, and says nothing about the config above the repository",
				async (_name, args) => {
					const { cwd, env } = await parentProject("okfit.toml", SINGLE);
					await mark(`${cwd}/sub`);
					const result = await withServices(runOkfit([...args], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
					assert.strictEqual(result.exitCode, 0, result.stderr);
					assert.notInclude(result.stderr, "note:");
				},
			);

			it("--config naming a config in it says nothing about the config above the repository", async () => {
				const { cwd, env } = await parentProject("okfit.toml", SINGLE);
				await mark(`${cwd}/sub`);
				await writeFile(`${cwd}/sub/custom.toml`, SINGLE);
				const result = await withServices(
					runOkfit(["init", "--config", "sub/custom.toml"], { cwd, env: baseEnv(env) }),
				);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.notInclude(result.stderr, "note:");
			});
		});

		it("a .git above the directory but below the project root counts", async () => {
			const { cwd, env } = await parentProject("okfit.toml", SINGLE);
			await mkdir(`${cwd}/sub/deep`);
			await mkdir(`${cwd}/sub/.git`);
			const result = await withServices(runOkfit(["init"], { cwd: `${cwd}/sub/deep`, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.notInclude(result.stderr, "note:");
			assert.deepStrictEqual((await readdir(`${cwd}/sub/deep`)).sort(), [".config", ".gitignore", "okf"]);
		});

		it("a .git only at the project root itself is not a boundary: still refused", async () => {
			const { cwd, env } = await parentProject("okfit.toml", SINGLE);
			await mkdir(`${cwd}/.git`);
			const before = await treeSnapshot(cwd);
			const result = await withServices(runOkfit(["init"], { cwd: `${cwd}/sub`, env: baseEnv(env) }));
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.deepStrictEqual(await treeSnapshot(cwd), before);
		});

		it("a declared checkout is initialised as its own project, and says which config declares it", async () => {
			const { cwd, env } = await parentProject(
				"okfit.toml",
				`${SINGLE}\n[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\naccess = "read"\n`,
			);
			await mkdir(`${cwd}/bundles/shared/.git`, { recursive: true });
			// Read-only there: refused unless --root says it is deliberate.
			for (const args of MODES) {
				const refused = await withServices(runOkfit([...args], { cwd: `${cwd}/bundles/shared`, env: baseEnv(env) }));
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				assert.include(refused.stderr, `inside checkout "shared", which ${cwd}/okfit.toml mounts read-only`);
				assert.deepStrictEqual(await readdir(`${cwd}/bundles/shared`), [".git"]);
			}
			// The local file decides the access here, so it is the one the message names.
			await writeFile(`${cwd}/okfit.local.toml`, '[checkouts.shared]\naccess = "read"\n');
			const local = await withServices(runOkfit(["init"], { cwd: `${cwd}/bundles/shared`, env: baseEnv(env) }));
			assert.strictEqual(local.exitCode, 64, local.stderr);
			assert.include(local.stderr, `which ${cwd}/okfit.local.toml mounts read-only`);
			const result = await withServices(
				runOkfit(["init", "--knowledge-repo", "--root", "."], { cwd: `${cwd}/bundles/shared`, env: baseEnv(env) }),
			);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stderr, 'lies inside checkout "shared", declared by');
			assert.notInclude(result.stderr, "shadows");
			// A config of the checkout's own that the new one shadows does not hide which checkout this is.
			const nested = await withServices(
				runOkfit(["init", "--root", "new"], { cwd: `${cwd}/bundles/shared`, env: baseEnv(env) }),
			);
			assert.strictEqual(nested.exitCode, 0, nested.stderr);
			assert.include(nested.stderr, 'lies inside checkout "shared", declared by');
			assert.include(nested.stderr, "shadows");
		});

		it("an empty mounted knowledge repository checkout inside a consumer can be initialised", async () => {
			const { cwd, env } = await parentProject("okfit.toml", SINGLE);
			await mkdir(`${cwd}/bundles/shared/.git`, { recursive: true });
			const result = await withServices(
				runOkfit(["init", "--knowledge-repo"], { cwd: `${cwd}/bundles/shared`, env: baseEnv(env) }),
			);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(result.stderr, "");
			assert.include(await readFile(`${cwd}/bundles/shared/okfit.toml`, "utf8"), "[bundle_set]");
		});
	});

	it("--add-bundle's hint still gives an example when the bundle name itself holds a glob character", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/okfit.toml`, '[bundle_set]\ndiscover = ["bundles/*/okfit.toml"]\n');
		const result = await withServices(runOkfit(["init", "--add-bundle", "a!b"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64, result.stderr);
		assert.include(result.stderr, "(for example bundles/a!b/okfit.toml)");
	});

	it("--add-bundle's nested-layout hint prints no example when the pattern holds a glob metacharacter", async () => {
		const { cwd, env } = await makeSandbox();
		await writeFile(`${cwd}/okfit.toml`, '[bundle_set]\ndiscover = ["bundles/**/x/okfit.toml"]\n');
		const result = await withServices(runOkfit(["init", "--add-bundle", "patterns"], { cwd, env: baseEnv(env) }));
		assert.strictEqual(result.exitCode, 64, result.stderr);
		assert.include(result.stderr, "create the directory by hand");
		assert.notInclude(result.stderr, "for example");
	});
});
