import { Git } from "@effected/git";
import { Effect } from "effect";
import type { SubmitPolicy } from "./policy.js";
import { SubmitRefusal } from "./policy.js";

/**
 * How a submit's commit is signed: not at all, or with this git config (as `-c` entries, for
 * `Git.withRunOptions({ config })`) together with `sign: true` on `Git.commit`.
 *
 * @public
 */
export type Signing =
	{ readonly sign: false } | { readonly sign: true; readonly config: Readonly<Record<string, string>> };

/** The user's and the machine's scopes, never the checkout's own (it is another repository's content), in git's read order. */
const USER_SCOPES: ReadonlyArray<string> = ["system", "global"];

/**
 * Keys whose value is a program git runs. When no user scope sets one the git default is pinned, so a program named
 * by the checkout's own `.git/config` cannot fill the gap.
 */
const PROGRAM_DEFAULTS: Readonly<Record<string, string>> = {
	"gpg.format": "openpgp",
	"gpg.program": "gpg",
	"gpg.x509.program": "gpgsm",
	"gpg.ssh.program": "ssh-keygen",
};

/** git reads these two as one setting: whichever it reads last wins. */
const OPENPGP_PROGRAM_KEYS: ReadonlyArray<string> = ["gpg.program", "gpg.openpgp.program"];

/**
 * The effective user-scope values: one `--includes` read of the merged config, keeping the `system` and `global`
 * entries (an included file reports its including file's scope), later entries over earlier ones as git does.
 */
const userValues = (cwd: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const entries = yield* git.configListWithScope(cwd);
		const values = new Map<string, string>();
		let openpgp: string | undefined;
		for (const scope of USER_SCOPES) {
			for (const entry of entries) {
				if (entry.scope !== scope || entry.value === "") continue;
				values.set(entry.key, entry.value);
				if (OPENPGP_PROGRAM_KEYS.includes(entry.key)) openpgp = entry.value;
			}
		}
		return { values, openpgp };
	});

/**
 * Resolve how the commits of a submit are signed, from the user's global then system git config only; the
 * checkout's own config is never read, so its `gpg.program` or `user.signingkey` cannot choose what runs.
 *
 * @remarks
 * With `policy.sign` false the answer is `{ sign: false }` and no config is read. Otherwise the returned config
 * holds `user.signingkey` and the `gpg.*` keys (a key no user scope sets gets git's default for the program keys, so
 * the checkout's local value is overridden). `commit.gpgsign` is not part of it: the caller passes `sign: true` to
 * `Git.commit`, which signs whatever the config says. A git failure while reading config is a defect.
 *
 * @public
 */
export const resolveSigning = (policy: SubmitPolicy, cwd: string): Effect.Effect<Signing, SubmitRefusal, Git> =>
	Effect.gen(function* () {
		if (!policy.sign) return { sign: false } as const;
		const { values, openpgp } = yield* userValues(cwd);
		const key = values.get("user.signingkey");
		if (key === undefined) {
			const why = policy.repoRequiresSign ? "this repository requires signed commits" : "[submit] sign is set";
			return yield* new SubmitRefusal({
				checkout: cwd,
				code: "signing-not-set-up",
				message: `${why}, but no signing key is set up: set user.signingkey in your global git config (git config --global user.signingkey <key>); a checkout's own git config is never used for signing`,
			});
		}
		const config: Record<string, string> = { "user.signingkey": key };
		for (const [name, fallback] of Object.entries(PROGRAM_DEFAULTS)) config[name] = values.get(name) ?? fallback;
		// Both keys carry the one effective program, so neither a local value nor the order git reads them in matters.
		config["gpg.program"] = openpgp ?? PROGRAM_DEFAULTS["gpg.program"] ?? "gpg";
		config["gpg.openpgp.program"] = config["gpg.program"];
		return { sign: true, config } as const;
	}).pipe(
		Effect.catchTags({
			GitCommandError: Effect.die,
			NotARepositoryError: Effect.die,
		}),
	);
