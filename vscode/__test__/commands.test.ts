import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
	handlers: new Map<string, (arg?: unknown) => Promise<void>>(),
	warnings: [] as Array<string>,
	copied: [] as Array<string>,
	picks: 0,
}));

vi.mock("reactive-vscode", () => ({
	useCommand: (id: string, handler: (arg?: unknown) => Promise<void>) => void fake.handlers.set(id, handler),
}));
vi.mock("vscode", () => ({
	window: {
		activeTextEditor: undefined,
		showWarningMessage: async (message: string) => void fake.warnings.push(message),
		showErrorMessage: async () => undefined,
		showInformationMessage: async () => undefined,
		showQuickPick: async (items: ReadonlyArray<unknown>) => {
			fake.picks += 1;
			return items[0];
		},
	},
	workspace: { openTextDocument: async () => ({ isDirty: false, save: async () => true }) },
	env: { clipboard: { writeText: async (text: string) => void fake.copied.push(text) } },
	Uri: { parse: (value: string) => ({ toString: () => value }) },
}));

const { registerCommands } = await import("../src/commands.js");

const READ_ONLY = "file:///w/mounts/k/infra/a.md";
const EDITS = ["okfit.setStatus", "okfit.markVerified", "okfit.verifyAndMarkStable"];
const sent: Array<string> = [];

registerCommands(
	() =>
		({
			current: { bundles: [] },
			readOnlyReason: (uri: string) => (uri === READ_ONLY ? "infra is read-only [x](command:evil)" : undefined),
		}) as never,
	() =>
		({
			sendRequest: async (_method: string, params: { readonly command: string }) => {
				sent.push(params.command);
				return { applied: true };
			},
		}) as never,
	() => undefined,
);

const run = (id: string, arg?: unknown) => fake.handlers.get(id)?.(arg);

beforeEach(() => {
	sent.length = 0;
	fake.warnings.length = 0;
	fake.copied.length = 0;
	fake.picks = 0;
});

describe("the edit commands", () => {
	it.each(EDITS)(
		"%s refuses a concept of a read-only bundle: a reason in plain text, no picker, no request",
		async (id) => {
			await run(id, { kind: "concept", uri: READ_ONLY });
			expect(fake.warnings).toEqual(["infra is read-only [x] (command:evil)"]);
			expect([fake.picks, sent]).toEqual([0, []]);
		},
	);

	it.each(EDITS)("%s asks the server for a concept that can be edited", async (id) => {
		await run(id, { kind: "concept", uri: "file:///w/okf/a.md" });
		expect(fake.warnings).toEqual([]);
		expect(sent).toEqual([id.replace("okfit.", "okfit.lsp.")]);
	});
});

describe("okfit.copyMountCommand", () => {
	it("copies the command for a safe name and nothing for any other argument", async () => {
		await run("okfit.copyMountCommand", { kind: "absent", mount: "notes" });
		await run("okfit.copyMountCommand", { kind: "absent", mount: "notes; evil" });
		await run("okfit.copyMountCommand");
		expect(fake.copied).toEqual(["okfit bundles mount notes"]);
	});
});
