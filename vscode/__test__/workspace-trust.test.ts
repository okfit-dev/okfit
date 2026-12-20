import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initializationOptionsOf } from "../src/workspace-trust.js";

const root = join(import.meta.dirname, "..");
const read = (relative: string): string => readFileSync(join(root, relative), "utf8");
const manifest = JSON.parse(read("package.json")) as {
	capabilities?: { untrustedWorkspaces?: { supported?: unknown; description?: unknown } };
};

describe("workspace trust", () => {
	it("tells the server a restricted workspace is untrusted, and a trusted one trusted", () => {
		expect(initializationOptionsOf(false)).toEqual({ workspaceTrusted: false });
		expect(initializationOptionsOf(true)).toEqual({ workspaceTrusted: true });
	});

	it("declares limited support in an untrusted workspace, with the words VS Code shows", () => {
		const declared = manifest.capabilities?.untrustedWorkspaces;
		expect(declared?.supported).toBe("limited");
		expect(typeof declared?.description).toBe("string");
		expect(String(declared?.description)).toContain("profile");
	});

	it("sends the option to the server and restarts it when the workspace is trusted", () => {
		// `client.ts` and `extension.ts` import `vscode`, so they cannot run here: the wiring is pinned by what each file says.
		expect(read("src/client.ts")).toContain(
			"initializationOptions: initializationOptionsOf(vscode.workspace.isTrusted)",
		);
		expect(read("src/extension.ts")).toContain("vscode.workspace.onDidGrantWorkspaceTrust(restart)");
	});
});
