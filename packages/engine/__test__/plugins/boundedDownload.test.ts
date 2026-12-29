import { assert, describe, it } from "@effect/vitest";
import { tarProgram } from "../../src/plugins/boundedDownload.js";

// The choice alone: no test runs on Windows. What is read and unpacked is in install.test.ts.

describe("tarProgram", () => {
	it("is Windows' own, by its whole path", () => {
		assert.strictEqual(tarProgram({ SystemRoot: "D:\\Win" }, true), "D:\\Win\\System32\\tar.exe");
		assert.strictEqual(tarProgram({ SYSTEMROOT: "D:\\Win" }, true), "D:\\Win\\System32\\tar.exe");
		for (const root of [undefined, "", "Win", ".\\Win", "\\Win", "C:Win"]) {
			assert.strictEqual(tarProgram({ SystemRoot: root }, true), "C:\\Windows\\System32\\tar.exe", String(root));
		}
	});

	it("is the one on PATH anywhere else", () => {
		assert.strictEqual(tarProgram({ SystemRoot: "D:\\Win" }, false), "tar");
	});
});
