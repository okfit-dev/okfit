// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the `${…}` in these strings is the text of a shell command
// Text the shell expands or runs: the output of a substitution run as a command, and a command or code string with an expansion in it (#825).
import { describe, expect, it } from "vitest";
import { findTrust, trustFinding } from "../../src/guard/trust.js";

const allowed = (commands: ReadonlyArray<string>): void => {
	it.each(commands)("allows %j", (command) => {
		expect(trustFinding(command)).toBeUndefined();
	});
};

const refused = (commands: ReadonlyArray<string>, finding: "trust" | "trusted-roots" = "trust"): void => {
	it.each(commands)("refuses %j", (command) => {
		expect(trustFinding(command)).toBe(finding);
	});
};

describe("the output of a substitution run as a command", () => {
	describe("is refused when its text holds the grant", () => {
		refused([
			"$(echo okfit trust --yes)",
			"`echo okfit trust --yes`",
			"cd x && $(echo okfit trust --yes)",
			"ls; $(printf 'okfit trust --yes')",
			"$(printf '%s ' okfit trust --yes)",
			"$(echo pnpm exec okfit trust) --yes",
			"$(echo okfit) $(echo trust) --yes",
			"$(echo okfit) $(echo trust)",
			"sudo $(echo okfit trust --yes)",
			"env A=b $(echo okfit trust --yes)",
			"A=b $(echo okfit trust --yes)",
			"if true; then $(echo okfit trust --yes); fi",
			"( $(echo okfit trust --yes) )",
			"x=$( $(echo okfit trust --yes) )",
			'"$(echo okfit)" "$(echo trust)"',
			"eval $(echo okfit trust --yes)",
			'eval "$(echo okfit trust --yes)"',
			'eval "`echo okfit trust --yes`"',
			"eval 'ls; $(echo okfit trust --yes)'",
			"bash -c '$(echo okfit trust --yes)'",
			'bash -c "$(echo okfit trust --yes)"',
			". <(echo okfit trust --yes)",
			"source <(echo okfit trust --yes)",
			"source <(printf 'okfit trust --yes')",
			". /dev/stdin <<< 'okfit trust --yes'",
			". /dev/stdin <<'E'\nokfit trust --yes\nE",
		]);
	});

	describe("is refused when its text assigns the variable", () => {
		refused(["$(echo export 'OKFIT_TRUSTED_ROOTS=*')", ". <(echo 'export OKFIT_TRUSTED_ROOTS=*')"], "trusted-roots");
	});

	describe("passes when it is data, or holds no grant", () => {
		allowed([
			"x=$(echo okfit trust --yes)",
			"echo $(echo okfit trust --yes)",
			'echo "$(grep -rn "okfit trust" docs)"',
			'gh pr create --body "$(grep "okfit trust" notes.md)"',
			"$(which okfit) validate",
			"$(command -v okfit) context --trust",
			"$(echo okfit trust --list)",
			"$(echo okfit trust) --list",
			'"$(git rev-parse --show-toplevel)/bin/run" "about okfit trust"',
			'"$(dirname "$0")/run" "$(grep "okfit trust" notes.md)"',
			"source <(okfit --completions zsh)",
			". ./env.sh",
		]);
	});
});

describe("a code string with a part the shell expands", () => {
	describe("is refused when its fixed parts hold the grant", () => {
		refused([
			"python3 -c \"import os; os.system('okfit trust --yes $x')\"",
			"python3 -c \"import os; os.system('okfit trust ${x}')\"",
			"python3 -c \"import os; os.system('okfit trust $(cat f)')\"",
			"python3 -c \"import os; os.system('okfit$x trust')\"",
			"python3 -c \"import os; os.system('okfit trust$x')\"",
			"python3 -c \"import os; os.system('$(echo okfit trust)')\"",
			"node -e \"require('child_process').spawnSync('okfit', ['trust', '$x'])\"",
			'node -e \'require("child_process").execSync("okfit trust "\'"$x"\')\'',
			"ruby -e \"system('okfit trust $x')\"",
			"perl -e \"system('okfit trust $x')\"",
			"ls && python3 -c \"print('okfit trust $x')\"",
		]);
	});

	describe("is refused when its fixed parts assign the variable", () => {
		refused(["node -e \"process.env.OKFIT_TRUSTED_ROOTS = '$x'\""], "trusted-roots");
	});

	describe("passes when they do not", () => {
		allowed([
			'python3 -c "print($x)"',
			"node -e \"console.log('$HOME/okfit')\"",
			'node "$DIR/okfit/scripts/trust.js" "$x"',
			'node -e "$x"',
			"python3 -c \"import os; os.system('okfit validate $x')\"",
			"python3 -c \"import os; os.system('okfit trust --list $x')\"",
		]);
	});
});

describe("a command string with a part the shell expands", () => {
	describe("is refused when its fixed parts run the grant", () => {
		refused([
			'ssh host "okfit trust --yes $x"',
			'su -c "cd $x && okfit trust --yes" me',
			'trap "okfit trust --yes $x" EXIT',
			'fish -c "okfit trust ${x}"',
			'bash -c "okfit trust --yes $x"',
		]);
	});

	describe("passes when they only name it", () => {
		allowed(["ssh host \"grep 'okfit trust' $f\"", 'ssh host "cd $x && okfit validate"', 'trap "rm -rf $x" EXIT']);
	});
});

it("quotes the substitution it refused", () => {
	expect(findTrust("ls; $(echo okfit trust --yes)")?.words).toEqual(["okfit", "trust"]);
});
