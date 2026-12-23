import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "src");

describe("the editor's notifications", () => {
	// VS Code turns `[x](command:...)` in one into a command link, so every one goes through `notify.ts`, which breaks them.
	it("are raised in notify.ts alone", () => {
		const raising = readdirSync(src, { recursive: true, encoding: "utf8" })
			.filter((file) => file.endsWith(".ts"))
			.filter((file) => /\.show(Error|Warning|Information)Message\(/u.test(readFileSync(join(src, file), "utf8")));
		expect(raising).toEqual(["notify.ts"]);
	});
});
