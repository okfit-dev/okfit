import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, it } from "@effect/vitest";

const PACKAGE = join(import.meta.dirname, "../..");
const REPOSITORY = join(PACKAGE, "../..");

// Run from source, okfit compiles its screens with the tsconfig of the folder it is started in, and only this package's says
// how JSX compiles. Each screen module has to say so itself, or its first element is `React is not defined`.
describe("a screen module run from source at the repository root", () => {
	for (const file of globSync("src/**/*.tsx", { cwd: PACKAGE })) {
		it(`${file} compiles its elements without a React in scope`, () => {
			const script = `const m = await import(${JSON.stringify(pathToFileURL(join(PACKAGE, file)).href)});
				process.stdout.write(Object.values(m).filter((value) => typeof value === "function").map(String).join("\\n"));`;
			const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
				cwd: REPOSITORY,
				encoding: "utf8",
			});
			assert.strictEqual(child.status, 0, child.stderr);
			assert.notInclude(child.stdout, "React.createElement");
			assert.match(child.stdout, /\bjsxs?\)?\(/, "the exported functions hold elements at all");
		}, 60_000);
	}

	it("control: there is such a module", () => {
		assert.isAbove(globSync("src/**/*.tsx", { cwd: PACKAGE }).length, 0);
	});
});
