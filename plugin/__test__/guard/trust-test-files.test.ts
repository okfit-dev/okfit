// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the `${…}` in these strings is the text of a shell command
// A test file of the CLI's own source is not the CLI, so a word beside it that cannot be read is no hidden grant (#812's false refusals).
import { describe, expect, it } from "vitest";
import { trustFinding } from "../../src/guard/trust.js";

const HELPER = "packages/cli/__test__/e2e/utils/okfit.ts";

describe("a test file of the CLI beside a word that cannot be read", () => {
	it.each([
		`cp ${HELPER} $S/okfit.bak; cp packages/mcp/__test__/e2e/utils/session.ts $S/session.bak`,
		`r(){ pnpm vitest run "$@" 2>&1; }\ncp ${HELPER} $S/okfit.bak\ngit diff --stat | cat`,
		"git restore packages/cli/__test__/e2e/utils/settle.ts packages/engine/__test__/utils/{resolveWorld,settleWorld}.ts",
		"pnpm vitest run packages/cli/__test__/e2e/fifo.e2e.test.ts $T",
		`sed -i '' "$expr" /w/okfit/packages/plugin/__test__/bin.test.ts "$other"`,
	])("allows %j", (command) => {
		expect(trustFinding(command)).toBeUndefined();
	});
});

describe("what stays refused", () => {
	it.each([
		`node ${HELPER} trust --yes`,
		`node ${HELPER} $x trust`,
		'node packages/cli/src/bin.ts "$x"',
		'node packages/cli/__test__/../src/bin.ts "$x"',
		'node packages/cli/__test__/e2e/../../dist/okfit.js "$x"',
		`node --import ./${HELPER} packages/cli/src/bin.ts "$x"`,
		`cp ${HELPER} "$x" && okfit "$x"`,
		'packages/cli/__test__/okfit "$x"',
		'node node_modules/@okfit/cli/__test__/okfit.js "$x"',
		'node __test__/okfit.js "$x"',
		`bash -c 'node packages/cli/src/bin.ts "$x"'`,
	])("refuses %j", (command) => {
		expect(trustFinding(command)).toBe("trust");
	});
});
