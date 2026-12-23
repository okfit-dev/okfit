// The set-up the `okfit bundles` e2e suites share. They run the built bin against real git and `file://` remotes in
// temp directories outside the repository, under an isolated git environment: no network, no host git config.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import type { Sandbox } from "./fixtures.js";
import { makeSandbox } from "./fixtures.js";
import { git } from "./mounts.js";
import { OWN_CONFIG, note } from "./set.js";

/** A remote repository whose root config discovers one bundle named `bundle`. */
export const remoteFiles = (bundle: string): Record<string, string> => ({
	"okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
	[`${bundle}/okfit.toml`]: OWN_CONFIG,
	[`${bundle}/index.md`]: "# Index\n",
	[`${bundle}/a.md`]: note(),
});

export interface Declared {
	readonly name: string;
	readonly url: string;
	readonly path: string;
	readonly kind: "submodule" | "clone" | "path";
	/** Declared in `okfit.local.toml` instead of `okfit.toml`. */
	readonly local?: boolean;
	readonly purpose?: string;
}

/**
 * The consumer: a committed repository with its own bundle `okf` and the checkouts `declared`; `okfit.local.toml`
 * (git-ignored, written after the commit) holds the local ones.
 */
export const writeConsumer = async (sandbox: Sandbox, declared: ReadonlyArray<Declared>): Promise<void> => {
	const block = (checkout: Declared) => [
		`[checkouts.${checkout.name}]`,
		`repo = "acme/${checkout.name}"`,
		`url = "${checkout.url}"`,
		`path = "${checkout.path}"`,
		`kind = "${checkout.kind}"`,
		'access = "read-write"',
		...(checkout.purpose === undefined ? [] : [`purpose = "${checkout.purpose}"`]),
		"",
	];
	await mkdir(join(sandbox.cwd, "okf"), { recursive: true });
	await writeFile(join(sandbox.cwd, "okf", "index.md"), "# Index\n");
	await writeFile(join(sandbox.cwd, "okf", "idea.md"), note());
	await writeFile(join(sandbox.cwd, ".gitignore"), "okfit.local.toml\n");
	await writeFile(
		join(sandbox.cwd, "okfit.toml"),
		[
			'repo = "acme/app"',
			"",
			"[bundle]",
			'path = "okf"',
			'profile = "none"',
			"",
			...declared.filter((c) => c.local !== true).flatMap(block),
		].join("\n"),
	);
	git(sandbox.cwd, ["init", "-q", "-b", "main"]);
	git(sandbox.cwd, ["add", "-A"]);
	git(sandbox.cwd, ["commit", "-qm", "consumer"]);
	const local = declared.filter((c) => c.local === true);
	if (local.length > 0) await writeFile(join(sandbox.cwd, "okfit.local.toml"), local.flatMap(block).join("\n"));
};

export const remotesDir = (sandbox: Sandbox) => join(dirname(sandbox.cwd), "remotes");

export const sandboxOf = () => Effect.promise(() => makeSandbox("okfit-bundles-"));

/** Splits stdout into lines. */
export const linesOf = (text: string): ReadonlyArray<string> => text.split("\n").filter((line) => line !== "");
