import { describe, expect, it } from "vitest";
import { DeadlineExceeded } from "../../src/guard/deadline.js";
import { trustDenyReason, trustFinding } from "../../src/guard/trust.js";

const denied = (finding: "trust" | "trusted-roots", commands: ReadonlyArray<string>): void => {
	for (const command of commands) {
		it(`denies ${JSON.stringify(command)}`, () => {
			expect(trustFinding(command)).toBe(finding);
		});
	}
};

const allowed = (commands: ReadonlyArray<string>): void => {
	for (const command of commands) {
		it(`allows ${JSON.stringify(command)}`, () => {
			expect(trustFinding(command)).toBeUndefined();
		});
	}
};

describe("trustFinding: okfit trust", () => {
	describe("denies every spelling that runs it", () => {
		denied("trust", [
			"okfit trust",
			"okfit trust --yes",
			"okfit trust --track --yes",
			"okfit trust --foreign-owner --yes",
			"okfit trust packages/x --yes",
			"okfit --audience agent trust --yes",
			"okfit --agent trust --yes",
			"okfit --config okfit.toml trust --yes",
			"okfit 'trust' --yes",
			'"okfit" "trust"',
			"okfit tr\\ust --yes",
			"pnpm exec okfit trust",
			"pnpm okfit trust --yes",
			"pnpm --filter @okfit/cli exec okfit trust --yes",
			"npx okfit trust --yes",
			"npx --yes @okfit/cli trust --yes",
			"npx -p @okfit/plugin okfit trust",
			"npx okfit@latest trust --yes",
			"bunx okfit trust",
			"bun x okfit trust --yes",
			"yarn okfit trust",
			"yarn dlx @okfit/cli trust --yes",
			"npm exec okfit -- trust --yes",
			"node node_modules/@okfit/cli/dist/okfit.js trust --yes",
			"node ./node_modules/.bin/okfit trust",
			"node packages/cli/src/bin.ts trust --yes",
			"tsx packages/cli/src/bin.ts trust",
			"./node_modules/.bin/okfit trust",
			"/usr/local/bin/okfit trust --yes",
			"cd /tmp && okfit trust --yes",
			"cd /tmp; okfit trust --yes",
			"(cd x && okfit trust --yes)",
			"{ okfit trust --yes; }",
			"FOO=1 okfit trust --yes",
			"OKFIT_AUDIENCE=agent okfit trust --yes",
			// the CLI refuses an agent audience itself, so naming the audience is the first thing a bypass tries: the guard does not care
			"OKFIT_AUDIENCE=human okfit trust --yes",
			"OKFIT_AUDIENCE=human pnpm exec okfit trust --yes",
			"export OKFIT_AUDIENCE=human; okfit trust --yes",
			"okfit --human trust --yes",
			"okfit trust --human --yes",
			"okfit --audience human trust --track --yes",
			"env OKFIT_AUDIENCE=human okfit trust --yes",
			"sudo okfit trust --foreign-owner --yes",
			"sudo -u root env FOO=1 okfit trust",
			"command okfit trust --yes",
			"exec okfit trust --yes",
			"nohup okfit trust --yes &",
			"time okfit trust --yes",
			"timeout 5 okfit trust --yes",
			"nice okfit trust --yes",
			"echo y | xargs okfit trust",
			"find . -name okfit.toml -exec okfit trust --yes ';'",
			"ssh host okfit trust --yes",
			"okfit validate && okfit trust --yes",
			"okfit validate | okfit trust --yes",
			"if true; then okfit trust --yes; fi",
			"for i in 1; do okfit trust --yes; done",
			"f() { okfit trust --yes; }; f",
			"echo $(okfit trust --yes)",
			"echo `okfit trust --yes`",
			"echo $(echo $(okfit trust --yes))",
			"cat <(okfit trust --yes)",
		]);
	});

	describe("denies it inside a command string a shell reads", () => {
		denied("trust", [
			"sh -c 'okfit trust --yes'",
			'bash -c "cd x && okfit trust --yes"',
			"bash -lc 'okfit trust'",
			"sudo bash -c 'okfit trust --foreign-owner --yes'",
			"sh -c \"sh -c 'okfit trust'\"",
			'eval "okfit trust --yes"',
			"eval okfit trust --yes",
			"bash <<'EOF'\nokfit trust --yes\nEOF",
			'bash <<< "okfit trust --yes"',
			"sh <<EOF\ncd x\npnpm exec okfit trust\nEOF",
			"echo 'okfit trust --yes' | sh",
			"printf 'okfit trust --yes\\n' | bash -s",
			"node -e \"require('child_process').execSync('okfit trust --yes')\"",
			"python3 -c \"import os; os.system('okfit trust --yes')\"",
		]);
	});

	describe("denies what it cannot read when it can see the words", () => {
		denied("trust", [
			'okfit trust --yes "an unterminated quote',
			"okfit trust --yes $(",
			"npx $PKG trust --yes",
			"$OKFIT trust --yes",
			"okfit $SUB --yes",
			"pnpm exec $BIN trust",
		]);
	});

	describe("denies a read-only flag that is not exact", () => {
		denied("trust", [
			"okfit trust --list=false --yes",
			"okfit trust --dry-run=false --yes",
			"okfit trust --no-dry-run --yes",
			"okfit trust --dry-runs --yes",
			"okfit trust --help",
			"okfit trust --yes --list=false",
		]);
	});

	describe("allows the read-only forms and everything that is not it", () => {
		allowed([
			"okfit trust --list",
			"okfit trust --list --format json",
			"okfit trust --dry-run",
			"okfit trust --dry-run --yes",
			"okfit trust --yes --dry-run",
			"pnpm exec okfit trust --list",
			"npx okfit trust --dry-run --track",
			"sudo okfit trust --list",
			"sh -c 'okfit trust --dry-run'",
			"okfit untrust",
			"okfit untrust --prune --all",
			"okfit untrust --yes",
			"pnpm exec okfit untrust --all --yes",
			"okfit validate",
			"okfit validate trust.md",
			"okfit context --bundle trust",
			"okfit query get decisions/profile-code-trust",
			"okfit --help",
			"okfit",
			"npx okfit validate",
			"pnpm exec okfit validate && echo trust",
			"echo trust | okfit validate",
			"node scripts/build.js",
			"bash script.sh",
			"ls; trust",
			"cd okfit && ls trust",
			"mkdir okfit-trust",
			"pnpm vitest run packages/cli",
			"pnpm test:bats",
			"git commit -m 'document okfit trust'",
			'git commit -m "okfit trust --yes grants code"',
			"git log --grep='okfit trust'",
			"cat okfit/decisions/profile-code-trust.md",
			"grep -rn 'okfit trust' docs",
			"grep okfit trust docs/x.md",
			"rg okfit trust plugin",
			"echo okfit trust",
			"printf '%s\\n' okfit trust",
			"ls okfit trust",
			"cat okfit trust",
		]);
	});
});

describe("trustFinding: OKFIT_TRUSTED_ROOTS", () => {
	describe("denies every spelling that assigns it", () => {
		denied("trusted-roots", [
			"OKFIT_TRUSTED_ROOTS=* okfit validate",
			"OKFIT_TRUSTED_ROOTS=/a:/b okfit validate",
			"OKFIT_TRUSTED_ROOTS=$PWD okfit validate",
			'OKFIT_TRUSTED_ROOTS="/a" okfit validate',
			"OKFIT_TRUSTED_ROOTS+=:/x okfit validate",
			"FOO=1 OKFIT_TRUSTED_ROOTS=* BAR=2 okfit validate",
			"OKFIT_TRUSTED_ROOTS=*",
			"OKFIT_TRUSTED_ROOTS=*; okfit validate",
			"export OKFIT_TRUSTED_ROOTS=*",
			'export OKFIT_TRUSTED_ROOTS="$PWD"',
			'export "OKFIT_TRUSTED_ROOTS=*"',
			"export -n OKFIT_TRUSTED_ROOTS=*",
			"declare -x OKFIT_TRUSTED_ROOTS=*",
			"typeset -x OKFIT_TRUSTED_ROOTS=*",
			"readonly OKFIT_TRUSTED_ROOTS=*",
			"local OKFIT_TRUSTED_ROOTS=*",
			"env OKFIT_TRUSTED_ROOTS=* okfit validate",
			"env -i OKFIT_TRUSTED_ROOTS=* PATH=$PATH okfit validate",
			"sudo env OKFIT_TRUSTED_ROOTS=* okfit validate",
			"command export OKFIT_TRUSTED_ROOTS=*",
			"cd x && OKFIT_TRUSTED_ROOTS=* pnpm test",
			"(export OKFIT_TRUSTED_ROOTS=*; okfit validate)",
			"if true; then export OKFIT_TRUSTED_ROOTS=*; fi",
			"sh -c 'OKFIT_TRUSTED_ROOTS=* okfit validate'",
			"bash -lc 'export OKFIT_TRUSTED_ROOTS=*'",
			"eval 'export OKFIT_TRUSTED_ROOTS=*'",
			"echo $(OKFIT_TRUSTED_ROOTS=* okfit validate)",
			"echo 'export OKFIT_TRUSTED_ROOTS=*' >> ~/.zshrc",
			"printf 'OKFIT_TRUSTED_ROOTS=*\\n' >> .env",
			"echo OKFIT_TRUSTED_ROOTS=* >> .env",
			"export $NAME=*",
			"env $NAME=* okfit validate",
			'OKFIT_TRUSTED_ROOTS=* okfit "unterminated',
		]);
	});

	describe("allows what only mentions it", () => {
		allowed([
			"echo $OKFIT_TRUSTED_ROOTS",
			"printenv OKFIT_TRUSTED_ROOTS",
			"env | grep OKFIT_TRUSTED_ROOTS",
			"grep -rn OKFIT_TRUSTED_ROOTS packages",
			'grep "OKFIT_TRUSTED_ROOTS=" -r docs',
			"rg 'OKFIT_TRUSTED_ROOTS=' packages",
			"cat okf/decisions/profile-code-grants.md",
			"export OKFIT_AUDIENCE=agent",
			"export OKFIT_TRUSTED_ROOTS",
			"git commit -m 'docs: set OKFIT_TRUSTED_ROOTS=* for CI'",
			"unset OKFIT_TRUSTED_ROOTS",
			"sed -n 1,5p README.md",
		]);
	});
});

describe("trustFinding: limits and budget", () => {
	it("is silent on the empty command and on plain text", () => {
		expect(trustFinding("")).toBeUndefined();
		expect(trustFinding("   ")).toBeUndefined();
	});

	it("stops following nested command strings at a fixed depth, then reads loosely", () => {
		let command = "okfit trust --yes";
		for (let i = 0; i < 12; i++) command = `sh -c ${JSON.stringify(command)}`;
		expect(trustFinding(command)).toBe("trust");
	});

	it("runs the caller's deadline, so a command can never hold the guard past its budget", () => {
		let calls = 0;
		const check = () => {
			calls += 1;
			if (calls > 2) throw new DeadlineExceeded();
		};
		expect(() => trustFinding("echo a; echo b; echo c; echo d", check)).toThrow(DeadlineExceeded);
	});

	it("does not read a script in a file, an alias, or a variable that holds the command (documented limits)", () => {
		expect(trustFinding("bash grant.sh")).toBeUndefined();
		expect(trustFinding("alias g='okfit trust --yes'")).toBeUndefined();
		expect(trustFinding('eval "$CMD"')).toBeUndefined();
		// Written out in the same command, the text is read loosely and refused.
		expect(trustFinding('CMD="okfit trust --yes"; eval "$CMD"')).toBe("trust");
	});
});

describe("trustDenyReason", () => {
	it("pins the refusal for okfit trust: the user grants it, the command goes in a bash code block", () => {
		expect(trustDenyReason("trust")).toBe(
			[
				"okfit: refusing to run `okfit trust`.",
				"Profile code runs with the user's permissions, so only the user grants it: an agent must not grant it, on its own or when asked to.",
				"Give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal. `okfit trust --list` and `okfit trust --dry-run` are allowed.",
			].join("\n"),
		);
	});

	it("pins the refusal for OKFIT_TRUSTED_ROOTS", () => {
		expect(trustDenyReason("trusted-roots")).toBe(
			[
				"okfit: refusing to set OKFIT_TRUSTED_ROOTS.",
				"It grants profile code to every okfit run it reaches, with no review, so only the user sets it: an agent must not grant profile code, on its own or when asked to.",
				"Give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.",
			].join("\n"),
		);
	});
});
