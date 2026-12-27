// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the `${…}` in these strings is the text of a shell command
// Text that names the grant command and is only data: what passes, and every shape beside it in which that text could run.
import { ShellSyntax } from "@effected/shell";
import { describe, expect, it } from "vitest";
import { startsNoNamedProgram } from "../../src/guard/inert.js";
import { trustDenyReason, trustFinding } from "../../src/guard/trust.js";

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

const PRINT = `python3 -c 'print("okfit trust --yes")'`;

describe("an interpreter that only prints the words", () => {
	describe("is refused when its output can reach a shell or a file", () => {
		refused([
			`${PRINT} | sh`,
			`${PRINT} | bash -s`,
			`${PRINT} | cat | sh`,
			`${PRINT} | xargs -I{} sh -c '{}'`,
			`${PRINT} | tee x.sh`,
			`${PRINT} |& sh`,
			`eval "$(${PRINT})"`,
			`sh -c "$(${PRINT})"`,
			`$(${PRINT})`,
			`\`${PRINT}\``,
			`x=$(${PRINT}); $x`,
			`bash <(${PRINT})`,
			`. <(${PRINT})`,
			`bash <<< "$(${PRINT})"`,
			`${PRINT} > x.sh`,
			`${PRINT} > x.sh; sh x.sh`,
			`${PRINT} >> ~/.zshrc`,
			`${PRINT} >&3`,
			`exec > x.sh; ${PRINT}`,
			`exec > >(sh); ${PRINT}`,
			`(${PRINT}) | sh`,
			`{ ${PRINT}; } | sh`,
			`${PRINT} &`,
			`coproc ${PRINT}`,
		]);
	});

	describe("is refused when the interpreter may be something else", () => {
		refused([
			`python3() { eval "$2"; }; ${PRINT}`,
			`python3 () sh "$@"; ${PRINT}`,
			`alias python3=sh; ${PRINT}`,
			`PATH=/w/x ${PRINT}`,
			`PATH=/w/x; ${PRINT}`,
			`export PATH=/w/x; ${PRINT}`,
			`hash -p /bin/sh python3; ${PRINT}`,
			`cp /bin/sh /w/bin/python3; ${PRINT}`,
			`mv sh python3 && ${PRINT}`,
			`. ./setup.sh; ${PRINT}`,
			`./python3 -c 'print("okfit trust")'`,
			`/w/bin/python3 -c 'print("okfit trust")'`,
			`sudo ${PRINT}`,
			`env ${PRINT}`,
			`command ${PRINT}`,
			`NODE_OPTIONS=--require=/w/x node -e 'console.log("okfit trust")'`,
		]);
	});

	describe("is refused when its code is more than one print of one plain text", () => {
		refused([
			`python3 -c 'import os; os.system("okfit trust --yes")'`,
			`python3 -c 'print("a"); __import__("os").system("okfit trust --yes")'`,
			`python3 -c 'print(__import__("os").popen("okfit trust --yes").read())'`,
			`python3 -c 'print("okfit trust") or exec("x")'`,
			`python3 -c 'print("okfit trust", file=open("x.sh", "w"))'`,
			`python3 -c 'print("okfit", "trust")'`,
			`python3 -c 'print(f"okfit trust {x}")'`,
			`python3 -c 'print("okfit trust \\x41")'`,
			`python3 -c 'print("okfit trust")\nimport x'`,
			`python3 -c 'print=exec;print("okfit trust")'`,
			`python3 -c 'print("""okfit trust""")'`,
			"node -e 'console.log(`okfit trust ${x}`)'",
			`node -e 'console.log(require("child_process").execSync("okfit trust --yes"))'`,
			`node -e 'console.log("okfit trust");x()'`,
			// zsh with RC_QUOTES reads a quote where bash reads none.
			`python3 -c 'print("okfit''trust okfit trust")'`,
			`python3 -c print\\(\\"okfit\\ trust\\"\\)`,
			// Other languages put code inside a double-quoted text.
			`ruby -e 'print("okfit trust")'`,
			`perl -e 'print("okfit trust")'`,
			`php -r 'print("okfit trust");'`,
		]);
	});

	// The code check refuses most of these too, by what is fixed in them; this holds the exception to its own rule.
	it.each([
		`python3 -c "print('okfit trust $x')"`,
		`python3 -c "print('okfit trust \${x}')"`,
		`python3 -c "print('okfit trust $(x)')"`,
		`python3 -c 'print("okfit trust'"$x"'")'`,
		`python3 -c "$x"`,
		`python3 "$x" 'print("okfit trust")'`,
	])("gives no exception to code the shell expands: %j", (command) => {
		expect(startsNoNamedProgram(command, ShellSyntax.parse(command).allCommands())).toBe(false);
	});

	describe("is refused with any other word, or in a nested command string", () => {
		refused([
			`python3 -i -c 'print("okfit trust")'`,
			`python3 -c 'print("okfit trust")' "$x"`,
			`python3 -m x 'print("okfit trust")'`,
			`node -r ./x -e 'console.log("okfit trust")'`,
			`node -e 'console.log("okfit trust")' x`,
			`python3 'print("okfit trust")'`,
			`sh -c 'python3 -c "print(1)"; okfit trust --yes'`,
			`bash -c "python3 -c 'print(\\"okfit trust\\")'"`,
			`${PRINT}; sh x.sh`,
			`${PRINT}; okfit trust --yes`,
			`${PRINT} && ls`,
			`mkdir okfit "$x"; ${PRINT}; okfit "$x"`,
			`python3 - <<'E'\nprint("okfit trust")\nE`,
		]);
	});

	describe("is refused when it prints an assignment of the variable, as echo is", () => {
		refused([`python3 -c 'print("export OKFIT_TRUSTED_ROOTS=*")'`], "trusted-roots");
	});

	describe("passes when nothing else in the command can use what it prints", () => {
		allowed([
			`python3 -c 'print("okfit trust")'`,
			PRINT,
			`python -c "print('okfit trust --yes')"`,
			`node -e 'console.log("run okfit trust, then okfit validate")'`,
			`node -e "console.log('okfit trust');"`,
			`cd docs && ${PRINT}`,
			`${PRINT}; echo done`,
			`mkdir -p out\n${PRINT}`,
		]);
	});
});

describe("a heredoc with a quoted delimiter, written to a file", () => {
	const NOTE = "cat > notes.md <<'E'\nThe user runs okfit trust --yes to allow it.\nE\n";

	// The body is only data to `cat`. Nothing here is a shell that reads a script this check does not open.
	describe("passes beside commands that start no shell", () => {
		allowed([
			NOTE,
			`${NOTE}git add notes.md && git status`,
			`${NOTE}gh pr create --body-file notes.md`,
			`cat > notes.md <<'E' && echo done\nThe \`okfit trust\` command.\nE`,
		]);
	});

	describe("is refused when a shell or a code string in the same command could run it", () => {
		refused([
			`${NOTE}bash notes.md`,
			`${NOTE}cat notes.md | sh`,
			`${NOTE}sh < notes.md`,
			`${NOTE}sh "$f"`,
			`${NOTE}cp notes.md x.sh; zsh x.sh`,
			`${NOTE}bash "$(ls -t | head -1)"`,
			`${NOTE}eval "$(cat notes.md)"`,
			`${NOTE}bash -s < notes.md`,
			// The script is a file the check does not open: it is given the file, and may run it.
			`${NOTE}bash scripts/commit.sh notes.md`,
			`${NOTE}bash "$(ls -d /x/* | tail -1)/commit.sh" notes.md`,
			`bash scripts/watch.sh; ${NOTE}`,
			"cat <<'E' | sh\nokfit trust --yes\nE",
			"cat <<'E' | tee notes.md | bash\nokfit trust --yes\nE",
		]);
	});

	describe("is refused when its body assigns the variable, whatever the file is called", () => {
		refused(["cat > notes.md <<'E'\nCI sets OKFIT_TRUSTED_ROOTS=* for the job.\nE\nls"], "trusted-roots");
	});
});

describe("a repository's name before a word that cannot be read", () => {
	describe("passes in a grep or a gh the command names itself", () => {
		allowed([
			"grep -rn foo ~/w/spencerbeggs/okfit $X",
			'git grep -n "spencerbeggs/okfit" $REV -- packages',
			"gh issue view $N -R spencerbeggs/okfit --comments",
			'for n in 1 2; do gh issue view -R spencerbeggs/okfit "$n"; done',
		]);
	});

	describe("is refused where the program is not the one the text names", () => {
		refused([
			// A function: what it runs is not followed, and it can be defined again or removed.
			'g(){ git grep -nE "$@"; }; g "spencerbeggs/okfit" $REV -- packages',
			'g(){ "$@"; }; g okfit $X',
			"./gh issue view -R spencerbeggs/okfit $N",
			'"$GH" issue view -R spencerbeggs/okfit $N',
			// `xargs -I` can put its input where the program's name stands.
			"echo okfit | xargs -I grep grep okfit $X",
		]);
	});
});

describe("the refusal", () => {
	it.each(["trust", "trusted-roots"] as const)(
		"for %s says to write text that is only data with the file tool",
		(finding) => {
			expect(trustDenyReason(finding).split("\n")[3]).toBe(
				"If the words are only text in this command (a note, a commit message, a test), write them to a file with your file tool, not with the shell, and give the command that file.",
			);
		},
	);
});
