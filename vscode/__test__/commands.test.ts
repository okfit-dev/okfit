import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
	handlers: new Map<string, (arg?: unknown) => Promise<void>>(),
	warnings: [] as Array<string>,
	errors: [] as Array<string>,
	copied: [] as Array<string>,
	quickPicks: [] as Array<unknown>,
	picks: 0,
}));

vi.mock("reactive-vscode", () => ({
	useCommand: (id: string, handler: (arg?: unknown) => Promise<void>) => void fake.handlers.set(id, handler),
}));
vi.mock("vscode", () => ({
	window: {
		activeTextEditor: undefined,
		showWarningMessage: async (message: string) => void fake.warnings.push(message),
		showErrorMessage: async (message: string) => void fake.errors.push(message),
		showInformationMessage: async () => undefined,
		showTextDocument: async () => undefined,
		showQuickPick: async (items: ReadonlyArray<unknown>) => {
			fake.picks += 1;
			fake.quickPicks.push(...items);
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
/** What the server answers the next command with; throws to refuse it. */
let answer: () => unknown = () => ({ applied: true });
// Built from code points, so no editing tool can turn an escape into the character: a right-to-left override and a zero-width space.
const RLO = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);
/** A concept type another repository's config names, as the server quotes it in a refusal; the second link hides its joint. */
const HOSTILE = `types.[Fix it](command:workbench.action.terminal.new)\n${RLO}[y]${ZWSP}(command:evil)`;
const HARMLESS = "types.[Fix it] (command:workbench.action.terminal.new) [y] (command:evil)";

registerCommands(
	() =>
		({
			current: { bundles: [{ concepts: [{ title: HOSTILE, type: HOSTILE, id: HOSTILE, uri: "file:///w/okf/a.md" }] }] },
			refresh: async () => undefined,
			readOnlyReason: (uri: string) => (uri === READ_ONLY ? "infra is read-only [x](command:evil)" : undefined),
		}) as never,
	() =>
		({
			sendRequest: async (_method: string, params: { readonly command: string }) => {
				sent.push(params.command);
				return answer();
			},
			initializeResult: {
				capabilities: { executeCommandProvider: { commands: ["okfit.lsp.revalidate", "okfit.lsp.refresh"] } },
			},
		}) as never,
	() => undefined,
);

const run = (id: string, arg?: unknown) => fake.handlers.get(id)?.(arg);

beforeEach(() => {
	sent.length = 0;
	fake.warnings.length = 0;
	fake.errors.length = 0;
	fake.quickPicks.length = 0;
	answer = () => ({ applied: true });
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

describe("text of the server or a bundle in the editor's own messages", () => {
	const refuse = () => {
		throw new Error(HOSTILE);
	};

	it.each([...EDITS, "okfit.validateBundle", "okfit.refresh"])("%s shows a refusal without its links", async (id) => {
		answer = refuse;
		await run(id, { kind: "concept", uri: "file:///w/okf/a.md" });
		expect(fake.errors).toEqual([HARMLESS]);
	});

	it.each(EDITS)("%s shows why an edit was not applied without its links", async (id) => {
		answer = () => ({ applied: false, failureReason: HOSTILE });
		await run(id, { kind: "concept", uri: "file:///w/okf/a.md" });
		expect(fake.errors).toEqual([HARMLESS]);
	});

	it("lists concepts to open as plain text", async () => {
		await run("okfit.openConcept");
		expect(fake.quickPicks).toEqual([
			expect.objectContaining({ label: HARMLESS, description: HARMLESS, detail: HARMLESS }),
		]);
	});
});
