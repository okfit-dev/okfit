import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectSeed } from "../../../../engine/__test__/fixtures/bundles.js";
import type { Sandbox } from "./fixtures.js";
import { makeSandbox, writeSeedInto } from "./fixtures.js";
import { OWN_CONFIG, note } from "./set.js";

/** A type whose concepts need a verification: what makes a `note` a candidate of `okfit verify`. */
export const REQUIRE_VERIFIED = "\n[types.Note]\nrequire_verified = true\n";

/** The `[actors]` table that refuses Ada, the identity every scenario's git config gives. */
export const ACTORS_REFUSE_ADA = '\n[actors]\nhumans = ["human:bob"]\n';

/**
 * Two writable bundles of one project: `okf` (its own) and `team` (declared in the local config), each holding a
 * `same` note (one id in two bundles) and one note of its own. Every note needs verifying.
 */
export const twoBundles = (over: ProjectSeed = {}): ProjectSeed => ({
	"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${REQUIRE_VERIFIED}`,
	"okfit.local.toml": '[bundles.team]\npath = "team"\n',
	"okf/index.md": "# Index\n",
	"okf/same.md": note(),
	"okf/only-okf.md": note(),
	"team/okfit.toml": `${OWN_CONFIG}${REQUIRE_VERIFIED}`,
	"team/index.md": "# Index\n",
	"team/same.md": note(),
	"team/only-team.md": note(),
	...over,
});

/** The environment of a run that verifies as Ada, with git kept to the sandbox: the identity is in its own global config. */
export const verifyEnv = (sandbox: Sandbox, extra: Readonly<Record<string, string>> = {}): Record<string, string> => ({
	...sandbox.env,
	GIT_CONFIG_GLOBAL: join(sandbox.env.HOME ?? "", ".gitconfig"),
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_ALLOW_PROTOCOL: "file",
	OKFIT_NOW: "2026-10-09T12:00:00Z",
	...extra,
});

/** A sandbox holding `seed` and a git identity for `verify`: Ada Lovelace. */
export const verifySandbox = async (seed: ProjectSeed, prefix = "okfit-verify-set-"): Promise<Sandbox> => {
	const sandbox = await makeSandbox(prefix);
	await writeSeedInto(sandbox.cwd, seed);
	await writeFile(
		join(sandbox.env.HOME ?? "", ".gitconfig"),
		"[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n[commit]\n\tgpgsign = false\n",
		"utf8",
	);
	return sandbox;
};

/** A note of another type, for a bundle that may or may not declare that type. */
export const scrap = (): string => note().replace("type: Note", "type: Scrap");

/** A bundle's own config that declares `Scrap` as a type whose concepts need verifying. */
export const DECLARES_SCRAP = `${OWN_CONFIG}${REQUIRE_VERIFIED}\n[types.Scrap]\nrequire_verified = true\n`;

/**
 * Three writable bundles that all hold a `Scrap`: `okf` and `vendor` declare the type, `team` does not, so
 * `verify --type Scrap` plans `team` as ready and its writer then fails with a usage error (exit 64). `over` replaces
 * any file, for example to make `vendor` refuse the user (exit 64).
 */
export const threeBundles = (over: ProjectSeed = {}): ProjectSeed => ({
	...twoBundles(),
	"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${REQUIRE_VERIFIED}\n[types.Scrap]\nrequire_verified = true\n`,
	"okfit.local.toml": '[bundles.team]\npath = "team"\n\n[bundles.vendor]\npath = "vendor"\n',
	"okf/a.md": scrap(),
	"team/b.md": scrap(),
	"vendor/okfit.toml": DECLARES_SCRAP,
	"vendor/index.md": "# Index\n",
	"vendor/c.md": scrap(),
	...over,
});
