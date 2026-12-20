import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initializationOptionsOf, restartOnTrustGrant } from "../src/workspace-trust.js";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
	capabilities?: {
		untrustedWorkspaces?: { supported?: unknown; description?: unknown; restrictedConfigurations?: Array<string> };
	};
	contributes?: { configuration?: { properties?: Record<string, { type?: string; markdownDescription?: string }> } };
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

	it("restricts every contributed setting that names a program to run, so a workspace's value is ignored until it is trusted", () => {
		const restricted = manifest.capabilities?.untrustedWorkspaces?.restrictedConfigurations ?? [];
		expect(restricted).toContain("okfit.lsp.serverPath");
		// A setting that holds a path or a command is code the repository's author could point the extension at.
		const namesAProgram = Object.entries(manifest.contributes?.configuration?.properties ?? {})
			.filter(
				([key, spec]) =>
					/path|command|exec|binary|bin\b/i.test(key) || /executable/i.test(spec.markdownDescription ?? ""),
			)
			.map(([key]) => key);
		expect(namesAProgram.length).toBeGreaterThan(0);
		for (const key of namesAProgram) expect(restricted).toContain(key);
		// Nothing else belongs in the list: the trace level is not a program.
		expect(restricted).toEqual(["okfit.lsp.serverPath"]);
	});

	describe("restartOnTrustGrant", () => {
		const fakeHost = () => {
			const listeners = new Set<() => unknown>();
			return {
				listeners,
				host: {
					onDidGrantWorkspaceTrust: (listener: () => unknown) => {
						listeners.add(listener);
						return { dispose: () => listeners.delete(listener) };
					},
				},
				grant: () => {
					for (const listener of [...listeners]) listener();
				},
			};
		};

		it("restarts once per grant, and not before one", () => {
			const { host, grant } = fakeHost();
			let restarts = 0;
			restartOnTrustGrant(host, () => {
				restarts += 1;
			});
			expect(restarts).toBe(0);
			grant();
			expect(restarts).toBe(1);
			grant();
			expect(restarts).toBe(2);
		});

		it("returns the subscription, which stops the restarts when disposed", () => {
			const { host, grant } = fakeHost();
			let restarts = 0;
			const subscription = restartOnTrustGrant(host, () => {
				restarts += 1;
			});
			subscription.dispose();
			grant();
			expect(restarts).toBe(0);
		});
	});
});
