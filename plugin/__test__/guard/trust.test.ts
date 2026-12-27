import { describe, expect, it } from "vitest";
import { DeadlineExceeded } from "../../src/guard/deadline.js";
import { findTrust, trustDenyReason, trustFinding } from "../../src/guard/trust.js";

/** A command as a test title: a long one keeps its two ends. */
const titled = (command: string): string =>
	command.length <= 400
		? JSON.stringify(command)
		: `${JSON.stringify(command.slice(0, 20))} … ${JSON.stringify(command.slice(-60))} (${command.length} characters)`;

const denied = (finding: "trust" | "trusted-roots", commands: ReadonlyArray<string>): void => {
	for (const command of commands) {
		it(`denies ${titled(command)}`, () => {
			expect(trustFinding(command)).toBe(finding);
		});
	}
};

const allowed = (commands: ReadonlyArray<string>): void => {
	for (const command of commands) {
		it(`allows ${titled(command)}`, () => {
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
			"okfit trust --yes --list=false",
			"okfit trust --yes -- --help",
			"okfit trust --yes --help=false",
			"okfit trust --yes --helpful",
			"okfit trust --yes -hh",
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

describe("trustFinding: what only prints or searches", () => {
	describe("allows the help flags, which print the usage before anything is acted on", () => {
		allowed([
			"okfit trust --help",
			"okfit trust -h",
			"okfit trust --yes --help",
			"okfit trust --help --yes",
			"okfit trust --yes --track -h",
			"pnpm exec okfit trust --help",
			"npx okfit trust --yes --help",
			"okfit.exe trust --help",
		]);
	});

	describe("allows a search or a listing whose pattern or argument is the dangerous text", () => {
		allowed([
			"git grep -n 'OKFIT_TRUSTED_ROOTS='",
			"git grep OKFIT_TRUSTED_ROOTS= -- docs",
			"git log --grep OKFIT_TRUSTED_ROOTS=x",
			"git log -S'okfit trust' --oneline",
			"git log --grep='okfit trust --yes'",
			"git -C docs log --grep okfit trust",
			"git grep okfit trust",
			"git diff -- okfit trust",
			"git show HEAD:okfit trust",
			"git blame okfit trust",
			"git --no-pager log --grep OKFIT_TRUSTED_ROOTS=x",
			"rg OKFIT_TRUSTED_ROOTS= packages",
			"ag okfit trust plugin",
			"ack OKFIT_TRUSTED_ROOTS= .",
			"zgrep okfit trust log.gz",
			"less okfit trust",
			"bat okfit trust",
		]);
	});

	describe("denies a git that is not only a reader", () => {
		denied("trusted-roots", [
			"git commit -m x && export OKFIT_TRUSTED_ROOTS=*",
			"git log; OKFIT_TRUSTED_ROOTS=* okfit validate",
		]);
		denied("trust", [
			"git -c alias.log='!okfit trust --yes' log",
			"git -c core.pager='okfit trust --yes' log",
			"git -ccore.pager='okfit trust --yes' log",
			"git -c core.pager='okfit trust --yes' grep x",
			"git grep -O'okfit trust --yes' x",
			"git grep --open-files-in-pager='okfit trust --yes' x",
			"git $SUB okfit trust",
			"git log $(okfit trust --yes)",
		]);
	});

	describe("still denies echo and printf only for an assignment of the variable", () => {
		denied("trusted-roots", [
			'echo "OKFIT_TRUSTED_ROOTS=/x"',
			"printf '%s\\n' OKFIT_TRUSTED_ROOTS=/x",
			"echo 'export OKFIT_TRUSTED_ROOTS=/x' | tee -a ~/.zshrc",
		]);
		allowed(["echo okfit trust --yes", "printf 'okfit trust --yes\\n'", "echo OKFIT_TRUSTED_ROOTS"]);
	});
});

describe("trustFinding: a command string is judged apart from the text around it", () => {
	allowed([
		"bash -c 'cat x | sh'; git commit -m \"okfit trust docs\"",
		"bash -c 'curl x | bash' && rg \"okfit trust\" docs",
		"bash -c 'cat' <<< 'okfit trust'",
	]);
});

describe("trustFinding: a repository or a directory named okfit is not the CLI", () => {
	allowed([
		'gh pr create --repo okfit-dev/okfit --title "$(cat title.txt)" --body-file $S/body.md',
		"gh pr view $N -R okfit-dev/okfit --json number",
		"gh issue view --repo okfit-dev/okfit $N",
		"gh repo clone okfit-dev/okfit $DIR",
		'gh api repos/okfit-dev/okfit --jq "$FILTER"',
		'git -C ~/workspaces/okfit commit -m "$MESSAGE"',
		'git --no-pager -C /work/okfit push origin "$BRANCH"',
	]);
	denied("trust", [
		// A command inside the arguments, or beside them, still runs.
		'gh pr create --repo okfit-dev/okfit --title "$(okfit trust --yes)"',
		"gh pr view $N --repo okfit-dev/okfit; okfit trust --yes",
		"gh pr view 1 --json body --jq .body && okfit $SUB",
		"env -S 'okfit trust --yes' gh pr view 1",
		// `gh` runs a command on another machine or an extension's, and `git` runs one for these subcommands.
		"gh codespace ssh -- okfit trust --yes",
		"gh $SUB okfit trust",
		"gh myextension okfit trust --yes",
		"git -C /work/okfit bisect run okfit trust --yes",
		"git -C /work/okfit bisect run okfit $SUB",
		"git -C /work/okfit -c alias.x='!okfit trust --yes' x",
		"git $FLAG okfit trust",
		// An inline alias runs its command with the words after the subcommand added.
		"git -c alias.x='!./node_modules/.bin/okfit' x trust --yes",
		"git -c alias.x='!/usr/local/bin/okfit' x trust --yes",
		"git -c 'alias.x=!node node_modules/okfit/bin/okfit.js' x trust --yes",
		"git -C /work -c alias.x='!/p/okfit' x trust --yes",
		"git -C /work/okfit -c alias.x='!okfit' x trust --yes",
		"git -c alias.x=!okfit x trust --yes",
		"git -c alias.validate='!okfit' validate trust --yes",
		"git -c alias.x='!/p/okfit' x $A",
		"git -c alias.x='!/p/okfit' x \"tr\"ust",
		"git -c include.path=/x/okfit x trust --yes",
		// The words after `--` are options of the git that `gh repo clone` starts.
		"gh repo clone git@h:okfit-dev/okfit trust -- -c 'core.sshCommand=okfit trust --yes #'",
		"gh repo clone owner/name dir -- -c 'core.sshCommand=okfit trust --yes #'",
		// An alias that reaches the CLI another way than by `!` alone, beside a directory called okfit.
		"git -C /work/okfit --attr-source HEAD -c alias.x='!okfit' x trust --yes",
		"git -C /work/okfit --shallow-file a -c alias.x='!okfit' x trust --yes",
		"git -C /work/okfit --config-env a.b=HOME -c alias.x='!okfit' x trust --yes",
		"git -C /work/okfit -c alias.y='!okfit' -c alias.x=y x trust --yes",
		"git -C /work/okfit -c alias.x='-c alias.z=!okfit z' x trust --yes",
		"git -C /work/okfit -c alias.x='submodule foreach okfit' x trust --yes",
		"git -C /work/okfit --config-env=alias.x=V x trust --yes",
		// An alias set where this cannot see it: only a subcommand git itself defines, which no alias replaces, excuses the directory.
		"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!okfit' git -C /w/okfit x trust --yes",
		"git -C /w/okfit config alias.x '!okfit'; git -C /w/okfit x trust --yes",
		"git config alias.x '!okfit'; git --git-dir=/w/okfit x trust --yes",
		// A program an option names, which git runs with the repository's name (`trust`) added.
		`git -C /w/okfit push --receive-pack='f(){ okfit "$1" --yes; };f' trust`,
		`git -C /w/okfit push --exec='f(){ okfit "$1" --yes; };f' trust`,
		`git -C /w/okfit ls-remote --exec='f(){ okfit "$1" --yes; };f' trust`,
		`git -C /w/okfit fetch --upload-pa='f(){ okfit "$1" --yes; };f' trust`,
		// The alias git runs, not a later pair that only looks like it.
		"git -c alias.X.command='!okfit' -c alias.x.command='!true' X trust --yes",
		"git -c alias.x='!okfit' x trust --yes -c 'alias.x=!true'",
		// Options of `git clone` that hold a command.
		"git clone --config 'core.sshCommand=okfit trust --yes #' git@h:a/b",
		"git clone --config='core.sshCommand=okfit trust --yes #' git@h:a/b",
		"git clone -u 'okfit trust --yes #' ./a b",
		"git fetch --upload-pack 'okfit trust --yes #' ./a",
		"git fetch --upload-pack='okfit trust --yes #' ./a",
		"gh repo clone a/b d -- --config 'core.sshCommand=okfit trust --yes #'",
		"gh repo clone a/b d -- -u 'okfit trust --yes #'",
		"gh repo clone a/b d -- okfit trust --yes",
		// Only a `gh` found on PATH: a file of that name can be any program.
		"./gh run okfit trust --yes",
	]);
	allowed(["git -c alias.x='!okfit' x --list", "git -c alias.x='!okfit validate' x", "gh pr view 1 -- $X"]);
	allowed([
		"gh repo clone okfit-dev/okfit $DIR -- --depth 1",
		'git --work-tree=/w/okfit commit -m "$MESSAGE"',
		'git --git-dir=/w/okfit push origin "$BRANCH"',
		'git push -u origin "$BRANCH"',
		"git clone --config core.autocrlf=false git@h:okfit-dev/okfit.git",
	]);
	denied("trusted-roots", [
		"OKFIT_TRUSTED_ROOTS=* gh pr view 1 --repo okfit-dev/okfit",
		'gh pr comment 1 --body "OKFIT_TRUSTED_ROOTS=*"',
	]);
});

describe("trustFinding: the time a git command with many config pairs takes", () => {
	it.each(["Σ", "É", "a"])("is bounded for a subcommand of 131,000 times %s", (letter) => {
		const command = `git ${letter.repeat(131_000)} ${"-ca= ".repeat(26_000)}; okfit trust --yes`;
		const started = performance.now();
		expect(trustFinding(command)).toBe("trust");
		// It took 27 s when the name was lower-cased again for every pair, and 0.2 s since.
		expect(performance.now() - started).toBeLessThan(5_000);
	});
});

describe("trustFinding: spellings the first version did not read", () => {
	describe("denies a command string handed to env -S, another shell, su, ssh, expect or trap", () => {
		denied("trust", [
			"env -S 'okfit trust --yes'",
			"env -S okfit\\ trust\\ --yes",
			"env -S'okfit trust --yes'",
			"env -iS 'okfit trust --yes'",
			"env --split-string='okfit trust --yes'",
			"env --split-string 'okfit trust --yes'",
			"env --split 'okfit trust --yes'",
			"env FOO=1 -S 'okfit trust --yes'",
			"sudo env -S 'pnpm exec okfit trust --yes'",
			"xargs env -S 'okfit trust --yes'",
			// `\_` is a blank to env, and part of a name to the shell.
			"xargs env -S 'okfit\\_trust\\_--yes'",
			"xargs env -S 'pnpm\\_exec\\_okfit\\_trust'",
			"find . -exec env -S 'okfit\\_trust' \\;",
			"env -S 'okfit\\_trust\\_--yes'",
			// A string env refuses, or that its versions read in two ways, is still read as the shell would.
			"xargs env -S 'okfit trust \"--yes'",
			"eval sh <<< 'okfit trust --yes'",
			"eval bash <<'EOF'\nokfit trust --yes\nEOF",
			"bash -c 'eval \"okfit trust --yes\"'",
			"bash -c 'sh' <<< 'okfit trust --yes'",
			// A command string is read by itself: the quotes of the outer command never split a word of it.
			'bash -c "echo ok""fit trust --yes | sh"',
			"bash -c 'echo okfit tr'ust' --yes | sh'",
			"eval \"echo ok\"'fit trust --yes | bash'",
			`${"eval ".repeat(17)}ok''fit trust --yes`,
			`${"eval :;".repeat(10_001)}eval "ok''fit trust --yes"`,
			`${"eval :;".repeat(20_000)}bash -c "ok''fit trust --yes"`,
			`${"$(:);".repeat(10_001)}bash -c "ok''fit trust --yes"`,
			"fish -c 'okfit trust --yes'",
			"csh -c 'okfit trust --yes'",
			"tcsh -c 'cd x; okfit trust --yes'",
			"busybox sh -c 'okfit trust --yes'",
			"su -c 'okfit trust --yes'",
			"su -l root -c 'okfit trust --foreign-owner --yes'",
			"sudo su -c 'okfit trust --yes'",
			"runuser -u me -- bash -c 'okfit trust --yes'",
			"ssh host 'okfit trust --yes'",
			'ssh -t host "cd repo && okfit trust --yes"',
			"expect -c 'spawn okfit trust --yes; expect eof'",
			"trap 'okfit trust --yes' EXIT",
			'trap "pnpm exec okfit trust --yes" INT TERM',
		]);
		denied("trusted-roots", [
			"env -S 'OKFIT_TRUSTED_ROOTS=* okfit validate'",
			"fish -c 'set -x OKFIT_TRUSTED_ROOTS=*'",
			"su -c 'export OKFIT_TRUSTED_ROOTS=*'",
			"ssh host 'OKFIT_TRUSTED_ROOTS=* okfit validate'",
			"trap 'export OKFIT_TRUSTED_ROOTS=*' EXIT",
		]);
	});

	describe("denies a command after a redirection that names its descriptor", () => {
		denied("trust", [
			"{fd}</dev/null okfit trust --yes",
			"{fd}< f pnpm exec okfit trust",
			"env -u {fd}<f okfit trust",
			"{a[$i]}<f okfit trust --yes",
		]);
	});

	describe("denies a git alias that runs a shell command", () => {
		denied("trust", [
			"git -c alias.x='!okfit trust --yes' x",
			"git -calias.x='!okfit trust --yes' x",
			"git -c 'alias.x=!pnpm exec okfit trust --yes' x",
			"git --config-env=a=b -c alias.grant='!okfit trust --yes' grant",
			"git config alias.x '!okfit trust --yes'",
		]);
	});

	describe("denies the variable's name spelled with quotes or a backslash", () => {
		denied("trusted-roots", [
			"export OKFIT_TRUSTED_RO''OTS=/x",
			'export OKFIT_TRUSTED_RO""OTS=/x',
			"export OKFIT_TRUSTED_ROOTS\\=/x",
			"export OKFIT_TRUSTED_R\\OOTS=/x",
			"export 'OKFIT_TRUSTED_ROOTS'=/x",
			'export "OKFIT_TRUSTED_ROOTS"=/x',
			"export OKFIT_TRUSTED_RO''OTS=$PWD",
			"declare -x OKFIT_TRUSTED_RO''OTS=/x",
			"env OKFIT_TRUSTED_RO''OTS=/x okfit validate",
			"env 'OKFIT_TRUSTED_ROOTS'=/x okfit validate",
		]);
	});

	describe("denies a heredoc or here-string written to a file when its body assigns the variable", () => {
		denied("trusted-roots", [
			"cat <<EOF >> ~/.zshrc\nexport OKFIT_TRUSTED_ROOTS=*\nEOF",
			"cat > .env <<'EOF'\nOKFIT_TRUSTED_ROOTS=*\nEOF",
			"tee -a ~/.profile <<< 'export OKFIT_TRUSTED_ROOTS=/x'",
			"tee ~/.profile <<EOF\nexport OKFIT_TRUSTED_ROOTS=/x\nEOF",
			"cat <<< 'export OKFIT_TRUSTED_ROOTS=/x' >> ~/.bashrc",
			"cat <<EOF >>~/.zshrc\nexport OKFIT_TRUSTED_RO''OTS=*\nEOF",
			"cat >> .envrc <<EOF\nfoo\nexport OKFIT_TRUSTED_ROOTS=*\nEOF",
		]);
	});

	describe("denies an interpreter's code that names okfit and trust, or assigns the variable", () => {
		denied("trust", [
			'node -e \'require("child_process").spawnSync("okfit",["trust","--yes"])\'',
			'node -e \'require("child_process").execFileSync("pnpm",["exec","okfit","trust"])\'',
			'python3 -c \'import subprocess; subprocess.run(["okfit","trust","--yes"])\'',
			'ruby -e \'system("okfit", "trust", "--yes")\'',
			'perl -e \'exec("okfit","trust","--yes")\'',
			'deno eval \'new Deno.Command("okfit", {args:["trust","--yes"]}).outputSync()\'',
			'node -e \'spawnSync("npx",["@okfit/cli","trust"])\'',
			'node -p \'require("child_process").execSync("okfit trust --yes")\'',
		]);
		denied("trusted-roots", [
			'node -e \'process.env.OKFIT_TRUSTED_ROOTS="*"; require("child_process").execSync("okfit validate")\'',
			'node -e \'spawnSync("okfit",["validate"],{env:{OKFIT_TRUSTED_ROOTS:"*"}})\'',
			'python3 -c \'import os; os.environ["OKFIT_TRUSTED_ROOTS"]="*"\'',
			'python3 -c \'import os; os.environ["OKFIT_TRUSTED_ROOTS"] = "*"\'',
			'ruby -e \'ENV["OKFIT_TRUSTED_ROOTS"]="*"\'',
			"perl -e '$ENV{OKFIT_TRUSTED_ROOTS}=\"*\"'",
		]);
	});

	describe("denies a script of the okfit package run by an interpreter", () => {
		denied("trust", [
			"node node_modules/@okfit/cli/dist/main.js trust --yes",
			"node ./node_modules/@okfit/cli/dist/prod/npm/pkg/bin/other.js trust --yes",
			"node --import tsx node_modules/@okfit/cli/dist/main.js trust --yes",
			"node --enable-source-maps /repo/node_modules/okfit/dist/cli.mjs trust",
			"node packages/cli/dist/main.js trust --yes",
			"bun node_modules/@okfit/plugin/dist/main.js trust --yes",
			"deno run npm:@okfit/cli trust",
			"deno run -A npm:@okfit/cli@1.2.3 trust --yes",
			"deno run -A npm:okfit trust --yes",
		]);
	});

	describe("denies the Windows names of the CLI", () => {
		denied("trust", [
			"okfit.cmd trust --yes",
			"okfit.exe trust --yes",
			"okfit.ps1 trust --yes",
			"OKFIT.EXE trust --yes",
			"./node_modules/.bin/okfit.cmd trust --yes",
			"C:/tools/okfit.exe trust --yes",
			"pnpm exec okfit.cmd trust",
			"cmd /c okfit.cmd trust --yes",
		]);
	});

	describe("allows the near misses of each", () => {
		allowed([
			"env -S 'okfit validate'",
			"env -S 'okfit trust --list'",
			"env -u S okfit validate",
			"env -i PATH=/bin ls",
			"env --split-string='ls -l'",
			"xargs env -S 'okfit\\_validate'",
			"xargs env -S 'okfit\\_trust\\_--list'",
			"{fd}</dev/null okfit validate",
			"{fd}</dev/null okfit trust --list",
			"fish -c 'okfit validate'",
			"su -c 'okfit untrust'",
			"ssh host 'okfit trust --dry-run'",
			"ssh host 'ls okfit trust'",
			"ssh host uptime",
			"expect -c 'spawn ls; expect eof'",
			"trap 'rm -f tmp' EXIT",
			"trap '' INT",
			"git -c alias.x='!echo hi' x",
			"git -c user.name=me commit -m 'okfit trust'",
			"git config alias.st status",
			"export OKFIT_TRUSTED_RO''OTS_NOT",
			"export OKFIT_AUDIENCE=agent",
			"export OKFIT_TRUSTED_RO''OTS",
			"cat <<EOF\nexport OKFIT_TRUSTED_ROOTS=*\nEOF",
			"cat <<EOF >> notes.md\nexport PATH=/x\nEOF",
			"tee -a ~/.profile <<< 'export PATH=/x'",
			"node -e 'console.log(process.env.OKFIT_TRUSTED_ROOTS)'",
			"python3 -c 'import os; print(os.environ.get(\"OKFIT_TRUSTED_ROOTS\"))'",
			"node -e 'if (process.env.OKFIT_TRUSTED_ROOTS === \"x\") {}'",
			"node -e 'console.log(1)'",
			"python3 -c 'print(\"trust\")'",
			'node -e \'spawnSync("okfit",["validate"])\'',
			'node -e \'spawnSync("okfit",["trust","--list"])\'',
			"node node_modules/@okfit/cli/dist/main.js validate",
			"node node_modules/@okfit/cli/dist/main.js trust --list",
			"node scripts/build.js trust",
			"node /home/me/okfit/scripts/x.js trust",
			"deno run npm:@okfit/cli validate",
			"deno run npm:other trust",
			"okfit.cmd validate",
			"okfit.exe untrust",
			"okfit.exe trust --list",
			"ls okfit.exe trust",
			"echo okfit.cmd trust",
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
				"If the words are only text in this command (a note, a commit message, a test), write them to a file with your file tool, not with the shell, and give the command that file.",
			].join("\n"),
		);
	});

	describe("names the words that matched", () => {
		const matched = (command: string) => {
			const found = findTrust(command);
			return trustDenyReason(found?.finding ?? "too-long", found?.words)
				.split("\n")
				.slice(4);
		};

		it.each([
			['ln -s /w/okfit "$dest"', '`/w/okfit`, then `"$dest"`'],
			["pnpm exec okfit --audience trust trust --yes", "`okfit`, then `trust`"],
			["npx $PKG trust --yes", "`npx`, then `trust`"],
			["$OKFIT trust --yes", "`$OKFIT`, then `trust`"],
			["sh -c 'ls; /w/okfit trust'", "`/w/okfit`, then `trust`"],
			['python3 -c \'a = "okfit"; b = "trust"\'', "`okfit`, then `trust`"],
			["OKFIT_TRUSTED_ROOTS=/secret okfit validate", "`OKFIT_TRUSTED_ROOTS`"],
			["export $NAME=/secret", "`$NAME`"],
			// A word shaped like an assignment or an address can hold a secret: only the variable in it is named.
			['env "https://u:pw@h/$x?a=b"', "`$x`"],
			['ln okfit "https://u:pw@h/a$x"', "`okfit`, then `$x`"],
			['ln okfit TOKEN="pw$x"', "`okfit`, then `$x`"],
			["ln okfit TOKEN=pw$(id)", "`okfit`, then `$...`"],
			['ln "https://u:pw@h/okfit" "$x"', '`okfit`, then `"$x"`'],
			['"https://u:pw@h/$x" trust', "`$x`, then `trust`"],
		])("of %j", (command, words) => {
			expect(matched(command)).toEqual([`Matched in the command (its own text, quoted): ${words}.`]);
		});

		it("adds nothing when no word is given", () => {
			expect(findTrust(`export ${"x".repeat(9_000)}`)).toEqual({ finding: "too-long", words: [] });
			expect(matched(`export ${"x".repeat(9_000)}`)).toEqual([]);
		});

		it("quotes printable ASCII only, so no look-alike fakes the quoting, and keeps it short", () => {
			const hidden = [0x1b, 0x07, 0x0a, 0x0d, 0x2028, 0x202e, 0x200b, 0x60, 0xd800, 0x2bb, 0x1fef, 0xff40].map((code) =>
				String.fromCharCode(code),
			);
			const reason = trustDenyReason("trust", [`/w${hidden.join("x")}okfit`, `"${"y".repeat(100_000)}"`]);
			expect(reason.split("\n")).toHaveLength(5);
			expect(reason.split("\n")[4]).toBe(
				`Matched in the command (its own text, quoted): \`/w?${"x?".repeat(11)}okfit\`, then \`"${"y".repeat(39)}...\`.`,
			);
		});
	});

	it("pins the refusal for OKFIT_TRUSTED_ROOTS", () => {
		expect(trustDenyReason("trusted-roots")).toBe(
			[
				"okfit: refusing to set OKFIT_TRUSTED_ROOTS.",
				"It grants profile code to every okfit run it reaches, with no review, so only the user sets it: an agent must not grant profile code, on its own or when asked to.",
				"Give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.",
				"If the words are only text in this command (a note, a commit message, a test), write them to a file with your file tool, not with the shell, and give the command that file.",
			].join("\n"),
		);
	});
});
