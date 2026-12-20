import { describe, expect, it, vi } from "vitest";
import { commandSupport, runRefresh } from "../src/server-commands.js";
import { OKFIT_COMMANDS, REFRESH_COMMAND } from "../src/tree/wire.js";

const BASE = ["okfit.lsp.setStatus", "okfit.lsp.markVerified", "okfit.lsp.revalidate"];

describe("commandSupport", () => {
	it("enables every key against a server that advertises every command", () => {
		expect(commandSupport([...OKFIT_COMMANDS])).toEqual({
			hasActions: true,
			hasVerifyAndMarkStable: true,
			hasRefresh: true,
		});
	});

	it("keeps the actions enabled against a server that predates the refresh command", () => {
		const advertised = OKFIT_COMMANDS.filter((command) => command !== REFRESH_COMMAND);
		expect(commandSupport(advertised)).toEqual({
			hasActions: true,
			hasVerifyAndMarkStable: true,
			hasRefresh: false,
		});
	});

	it("keeps the other actions enabled against a server that predates verifyAndMarkStable", () => {
		expect(commandSupport([...BASE, REFRESH_COMMAND])).toEqual({
			hasActions: true,
			hasVerifyAndMarkStable: false,
			hasRefresh: true,
		});
	});

	it("enables refresh on its own advertisement, not on the actions", () => {
		expect(commandSupport([REFRESH_COMMAND])).toEqual({
			hasActions: false,
			hasVerifyAndMarkStable: false,
			hasRefresh: true,
		});
	});

	it("disables everything when the server advertised nothing", () => {
		const none = { hasActions: false, hasVerifyAndMarkStable: false, hasRefresh: false };
		expect(commandSupport(undefined)).toEqual(none);
		expect(commandSupport([])).toEqual(none);
	});
});

describe("runRefresh", () => {
	const deps = (over: Partial<Parameters<typeof runRefresh>[0]> = {}) => ({
		execute: vi.fn(async () => undefined),
		supports: (command: string) => command === REFRESH_COMMAND,
		log: vi.fn(),
		showError: vi.fn(),
		refreshTree: vi.fn(async () => undefined),
		...over,
	});

	it("asks the server to run okfit.lsp.refresh with no arguments, then refreshes the tree", async () => {
		const d = deps();
		await runRefresh(d);
		expect(d.execute).toHaveBeenCalledOnce();
		expect(d.execute).toHaveBeenCalledWith("okfit.lsp.refresh", []);
		expect(d.refreshTree).toHaveBeenCalledOnce();
		expect(d.showError).not.toHaveBeenCalled();
	});

	it("only logs, and still refreshes the tree, while the server is not running", async () => {
		const d = deps({ execute: undefined });
		await runRefresh(d);
		expect(d.log).toHaveBeenCalledOnce();
		expect(d.refreshTree).toHaveBeenCalledOnce();
		expect(d.showError).not.toHaveBeenCalled();
	});

	it("never calls a server that does not advertise the command", async () => {
		const d = deps({ supports: () => false });
		await runRefresh(d);
		expect(d.execute).not.toHaveBeenCalled();
		expect(d.log).toHaveBeenCalledOnce();
		expect(d.refreshTree).toHaveBeenCalledOnce();
	});

	it("reports a failed request as one error dialog and still refreshes the tree", async () => {
		const d = deps({
			execute: vi.fn(async () => {
				throw new Error("boom");
			}),
		});
		await runRefresh(d);
		expect(d.showError).toHaveBeenCalledOnce();
		expect(d.showError).toHaveBeenCalledWith("boom");
		expect(d.refreshTree).toHaveBeenCalledOnce();
	});

	it("reports a non-Error rejection as its string form", async () => {
		const d = deps({
			execute: vi.fn(async () => {
				throw "plain";
			}),
		});
		await runRefresh(d);
		expect(d.showError).toHaveBeenCalledWith("plain");
	});
});
