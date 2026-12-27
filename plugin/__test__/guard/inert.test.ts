// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the `${…}` in these strings is the text of a shell command
import { describe, expect, it } from "vitest";
import { trustFinding } from "../../src/guard/trust.js";

const allowed = (commands: ReadonlyArray<string>): void => {
	it.each(commands)("allows %j", (command) => {
		expect(trustFinding(command)).toBeUndefined();
	});
};

/** Each of these was refused before the lists in `inert.ts` existed, and has to stay so. */
const refused = (commands: ReadonlyArray<string>): void => {
	it.each(commands)("refuses %j", (command) => {
		expect(trustFinding(command)).toBe("trust");
	});
};

const CLONE = "git clone https://github.com/okfit-dev/okfit";

describe("a path or a repository named okfit, beside a word that cannot be read", () => {
	describe("is not the CLI in a command that starts no program", () => {
		allowed([
			'for f in version time; do npm view @okfit/cli "$f" --json; done',
			'cp /w/okfit "$dest"',
			'mkdir -p okfit "$x"',
			'for d in /w/okfit "$other"; do ls "$d"; done',
			`${CLONE} "$dir"`,
			'npm view @okfit/cli "$field"',
			"cp -R /w/okfit $dest",
			'mv /w/okfit "${dest}/old"',
			'rm -rf /w/okfit "$x" *.log',
			'mkdir -p "$out" && cp -R /w/okfit "$out/copy" 2>/dev/null && cd "$out" && pwd',
			'dest=$(mktemp -d); cp -R /w/okfit "$dest"',
			"dest=$(mktemp -d)\ncp -R /w/okfit $dest\necho done",
			'if ls "$d" >/dev/null 2>&1; then rm -r okfit "$d"; fi',
			'for d in ~/w/okfit "$other"\ndo\n\techo "$d: $(ls "$d" | wc -l)"\ndone',
			`${CLONE} -- $dir`,
			'git clone --depth 1 --branch=main https://github.com/okfit-dev/okfit "/w/$USER/x"',
			`${CLONE} "$dir" && cd "$dir"`,
			`dir=/w/$USER; ${CLONE} "$dir"`,
			'npm view okfit@latest "$field" --json | head -5',
			'npm view @okfit/plugin@1.2.3 version "$field"',
		]);
	});

	describe("is refused when the command word may be something else", () => {
		refused([
			'cp() { "$@"; }; cp /w/okfit "$x"',
			'cp () ls; cp /w/okfit "$x"',
			'function cp mv { "$2" "$3"; }; cp /w/okfit "$x"',
			'alias cp=; cp /w/okfit "$x"',
			'alias -g X=; cp /w/okfit "$x"',
			'hash -p /w/bin/okfit cp; cp /w/okfit "$x"',
			'enable -f ./x.so cp; cp /w/okfit "$x"',
			'PATH=/w/x cp /w/okfit "$x"',
			'PATH=/w/x; cp /w/okfit "$x"',
			'path=/w/x; cp /w/okfit "$x"',
			'fpath=/w/x; cp /w/okfit "$x"',
			'aliases[cp]=okfit; cp /w/okfit "$x"',
			'functions[cp]=\'okfit "$2"\'; cp /w/okfit "$x"',
			'aliases=(cp okfit); cp /w/okfit "$x"',
			'x=1 cp /w/okfit "$x"',
			'for path do mkdir okfit "$x"; done',
			'export PATH=/w/x; cp /w/okfit "$x"',
			'LD_PRELOAD=/w/x.so cp /w/okfit "$x"',
			'command -p cp /w/okfit "$x"',
			'sudo cp /w/okfit "$x"',
			'env -S "$y" cp /w/okfit "$x"',
			'./cp /w/okfit "$x"',
			'/w/bin/cp /w/okfit "$x"',
			'$cp /w/okfit "$x"',
			'"$y" cp /w/okfit "$x"',
			'c$y /w/okfit "$x"',
			'. ./setup.sh; cp /w/okfit "$x"',
			'source "$rc"; mkdir okfit "$x"',
			'eval "$y"; mkdir okfit "$x"',
			'trap "$y" EXIT; mkdir okfit "$x"',
			// `for path in …` sets `PATH` in zsh, and `ls` is then looked up in the directory named okfit.
			'for path in /w/okfit "$other"; do ls "$d"; done',
			'for PATH in /w/okfit "$other"; do ls "$d"; done',
			'for a path in 1 /w/okfit "$other"; do ls; done',
		]);
	});

	describe("is refused when a later command may be the CLI under another name", () => {
		refused([
			'cp /w/okfit "$HOME/.local/bin/ls"; ls "$x" --yes',
			'mv /w/okfit "$HOME/.local/bin/ls" && ls "$x" --yes',
			'cp /w/okfit "$HOME/bin/cp"; cp "$x" --yes',
			'cp /w/okfit "$d"; "$d" "$x" --yes',
			'cp /w/okfit "$d"; "$d"',
			'cp /w/okfit "$d"; $d',
			'cp /w/okfit "$d"; "$d/x" "$y"',
			'cp /w/okfit "$d"; exec "$d" "$y"',
			'cp /w/okfit "$d"; sh "$d"',
			'cp /w/okfit "$d"; /tmp/x "$y"',
			'cp /w/okfit "$d"; pnpm exec x "$y"',
			'cp /w/okfit "$d"; sudo "$y"',
			'cp /w/okfit "$HOME/bin/ls"; echo "$(ls "$x")"',
			'cp /w/okfit "$HOME/bin/ls"; y=$(ls "$x")',
			'cp /w/okfit "$HOME/bin/ls"; echo `ls "$x"`',
			'cd "$(cp /w/okfit "$HOME/bin/ls")"; ls "$x"',
			'echo "$(cp /w/okfit "$HOME/bin/ls"; ls "$x")"',
			// Written before the copy, run after it.
			'(ls -R /; ls "$x") & cp /w/okfit "$HOME/bin/ls"',
			'(ls -R /; ls "$x") | cp /w/okfit "$HOME/bin/ls"',
			'y=$( (ls -R /; ls "$x") & ); cp /w/okfit "$HOME/bin/ls"',
			'echo() { ls "$x"; }; cp /w/okfit "$HOME/bin/ls"; echo',
			'cd() ls "$x"; cp /w/okfit "$HOME/bin/ls"; cd',
			'coproc ls "$x"; cp /w/okfit "$HOME/bin/ls"',
			'while true; do ls "$x"; cp /w/okfit "$HOME/bin/ls"; done',
			'for y in 1 2; do ls "$x"; cp /w/okfit "$HOME/bin/ls"; done',
			'until ls "$x"; do cp /w/okfit "$HOME/bin/ls"; done',
			'repeat 2 cp /w/okfit "$HOME/bin/cp"',
			'ln -s /w/okfit "$HOME/bin/ls"; ls "$x"',
			'install /w/okfit "$HOME/bin/ls"; ls "$x"',
			// `ugrep` and `bat` often stand behind these names, and run a command an option gives.
			'y="--filter=*:$z"; mkdir okfit "$x"; grep "$y" f',
			'y="--pager=$z"; mkdir okfit "$x"; cat "$y"',
			'cp /w/okfit "$x"; cp /w/other "$y"',
			'mkdir okfit "$y"; cp x "$HOME/bin/ls"; ls "$x"',
			'echo x > "$HOME/bin/ls"; mkdir okfit "$x"; ls',
			`${CLONE} "$HOME/bin"; ls "$x"`,
			// The CLI's own file, copied under a name the check does not know.
			'cp node_modules/.bin/okfit "$x"',
			'mv /usr/local/bin/okfit "$x"',
			'cp ./node_modules/okfit/bin/okfit.js "$x"',
		]);
	});

	describe("is refused in a loop whose body runs its values", () => {
		refused([
			'for d in /w/okfit "$other"; do "$d" "$x"; done',
			'for d in /w/okfit "$other"; do $d; done',
			'for d in /w/okfit "$other"; do "$d/okfit" "$x"; done',
			'for d in okfit "$x"; do y="$y $d"; done; $y',
			'for d in okfit "$x"; do set -- "$@" "$d"; done; "$@"',
			'for d in okfit "$x"; do echo "$d"; done | xargs env',
			'for d in okfit "$x"; do echo "$d"; done | sh',
			'for d in okfit "$x"; do echo "$d" >> run.sh; done',
			'for d in okfit "$x"; do printf -v "$d" x; done',
			'for d in okfit "$x"; do git -C "$d" status; done',
			'for d in okfit "$x"; do [[ $d -eq 0 ]]; done',
			'for d in okfit "$x"; do ls ${d@P}; done',
			'for d in okfit "$x"; do ls "${(e)d}"; done',
			'for d in okfit "$x"; do ls "$z[$d]"; done',
			'for d in okfit "$x"; do ls $((d)); done',
			'for d in okfit "$x"; do ls <("$d"); done',
			'foreach d (okfit "$x") $d; end',
			'select d in okfit "$x"; do $d; done',
			// Quoted, `for` is a program's name and no loop.
			"'for' d in okfit \"$x\"",
		]);
	});

	describe("is refused when a word of the command is evaluated by the shell", () => {
		refused([
			'cp /w/okfit "$(okfit trust --yes)"',
			'cp /w/okfit "$x" $(okfit "$y")',
			'cp /w/okfit "$x" $("$y")',
			'cp /w/okfit "${(e)x}"',
			"x='$(okfit trust --yes)'; cp /w/okfit \"${(e)x}\"",
			"x='$(okfit trust --yes)'; cp /w/okfit \"${x@P}\"",
			'cp /w/okfit "$x" "${y:-$(okfit trust --yes)}"',
			// A glob qualifier of zsh runs code, written out or from a variable.
			"cp /w/okfit \"$x\" *(e:'okfit trust --yes':)",
			'y=\'*(e:"okfit trust --yes":)\'; cp /w/okfit "$x" $~y',
			'cp /w/okfit "$x" =(okfit trust --yes)',
			'cp /w/okfit "$x" <(okfit trust --yes)',
			'cp /w/okfit "$x" # ; okfit trust --yes',
			'mkdir okfit "$x" <<EOF\n$(okfit trust --yes)\nEOF',
			'echo \'#!/bin/sh\' > "$HOME/bin/mkdir"; mkdir okfit "$x"',
			'echo x >| "$y"; mkdir okfit "$x"',
			'echo x >&$y; mkdir okfit "$x"',
			'mkdir okfit "$x',
			'mkdir okfit "$x" $(',
			'mkdir okfit "$x" && && ls',
			'y="${(e)z}"; mkdir okfit "$x"',
			'mkdir okfit "$x" {fd}>&1',
			'mkdir okfit "$x" ~[name]',
			'mkdir okfit "$x" ~name',
			'mkdir okfit "$x" $"y$z"',
			'mkdir okfit "$x" "$+y"',
			`mkdir okfit "$x" ${"$(echo ".repeat(20)}"$("$y")"${")".repeat(20)}`,
			// Written out, the word still counts.
			'mkdir okfit "$x" trust',
			"cp /w/okfit trust",
		]);
	});

	describe("is refused in a clone that may start a program", () => {
		refused([
			`dir='--upload-pack=sh -c x'; ${CLONE} "$dir"`,
			`dir=--template=/w/x; ${CLONE} "$dir"`,
			`dir="$y"; ${CLONE} "$dir"`,
			`dir=$(echo --config=core.hooksPath=/w/x); ${CLONE} "$dir"`,
			`dir=/w/x; dir=--bare; ${CLONE} "$dir"`,
			`echo --config=core.hooksPath=/w/x; ${CLONE} "$_"`,
			`: --config=core.hooksPath=/w/x; ${CLONE} "$_"`,
			`${CLONE} "$@"`,
			`${CLONE} "$1"`,
			`${CLONE} "$a$b"`,
			`${CLONE} $dir`,
			`${CLONE} /w/$dir`,
			`${CLONE} "$(cat x)"`,
			`${CLONE} "--config=$x"`,
			`${CLONE} -"$x"`,
			`${CLONE} ''"$x"`,
			`${CLONE} --config "$x"`,
			`${CLONE} -c "$x" y`,
			`${CLONE} --conf core.hooksPath=/w/x "$dir"`,
			`${CLONE} -u /w/x "$dir"`,
			`${CLONE} --upload-pack=/w/x "$dir"`,
			`${CLONE} --templ=/w/x "$dir"`,
			`${CLONE} --recurse-submodules "$dir"`,
			`${CLONE} --depth -- "$dir"`,
			`${CLONE} --depth "$x" "$dir"`,
			'git clone "$x" /w/okfit "$dir"',
			'git clone ext::/w/okfit "$dir"',
			"git clone 'ext::sh -c /w/okfit' \"$dir\"",
			'git clone /w/okfit "$dir"',
			'git clone file:///w/okfit "$dir"',
			'git clone ssh://-oProxyCommand=x/okfit "$dir"',
			'git clone git@h:okfit-dev/okfit "$dir"',
			`git -c core.hooksPath=/w/x clone https://github.com/okfit-dev/okfit "$dir"`,
			`git -C "$x" clone https://github.com/okfit-dev/okfit "$dir"`,
			`git "$x" clone https://github.com/okfit-dev/okfit "$dir"`,
			`${CLONE} "$dir" "$dir2" "$dir3"`,
			`${CLONE} -- "$dir" "$dir2"`,
			`GIT_TEMPLATE_DIR=/w/x ${CLONE} "$dir"`,
			`export GIT_TEMPLATE_DIR=/w/x; ${CLONE} "$dir"`,
			`HOME=/w/x; ${CLONE} "$dir"`,
			`git config --global core.hooksPath /w/x; ${CLONE} "$dir"`,
			`cp x "$HOME/.gitconfig"; ${CLONE} "$dir"`,
			'git submodule foreach okfit "$x"',
			'git bisect run okfit "$x"',
		]);
	});

	describe("is refused in an npm command that may start a program", () => {
		refused([
			'npm exec okfit "$x"',
			'npm x @okfit/cli "$x"',
			'npm "$y" @okfit/cli "$x"',
			'npm --prefix "$y" view @okfit/cli "$x"',
			'npm --call="$y" view @okfit/cli "$x"',
			// A package by an address or a path is fetched, and may run its scripts.
			'npm view "$y" @okfit/cli "$x"',
			// npm 6 loads a script and starts a program its options name, for every command.
			"npm view okfit $x",
			'x=--onload-script=/w/x.js; npm view okfit "$x"',
			'for x in --onload-script=/w/x.js; do npm view okfit "$x"; done',
			'for x in /w/$y; do npm view okfit "$x"; done',
			'for x in "$y"; do npm view okfit "$x"; done',
			'npm view okfit "$x" --onload-script=/w/x.js',
			'npm view okfit "$x" --usage --viewer=browser --browser=/w/x',
			'npm view git+https://h/w/okfit "$x"',
			'npm view /w/okfit "$x"',
			'npm view ./okfit "$x"',
			'npm view okfit@x.tgz "$x"',
			'npm view a/okfit "$x"',
			'NODE_OPTIONS=--require=/w/x npm view okfit "$x"',
			'npm_config_git=/w/x; npm view okfit "$x"',
			'npx view okfit "$x"',
			'npm view okfit "$x"; npx "$y"',
			'npm view okfit trust "$x"',
			'pnpm view @okfit/cli "$x"',
		]);
	});

	describe("is refused in a nested command string, whose surroundings can redefine anything", () => {
		refused(["bash -c 'cp /w/okfit \"$x\"'", "eval 'mkdir okfit \"$x\"'", "env -S 'cp /w/okfit' \"$x\""]);
	});
});
