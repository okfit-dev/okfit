import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../src/tree/model.js";
import type { BundlesResult, ConceptsResult } from "../src/tree/wire.js";
import { BUNDLES_REQUEST, CONCEPTS_REQUEST } from "../src/tree/wire.js";

const contexts = vi.hoisted(() => new Map<string, unknown>());
/** The document of the active editor; `undefined` for no editor. */
const editor = vi.hoisted(() => ({ uri: undefined as string | undefined }));

vi.mock("vscode", () => ({
	EventEmitter: class {
		readonly event = () => ({ dispose: () => undefined });
		fire() {}
		dispose() {}
	},
	TreeItem: class {
		constructor(
			readonly label: string,
			readonly collapsibleState: number,
		) {}
	},
	TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
	ThemeIcon: class {
		constructor(readonly id: string) {}
	},
	Uri: { parse: (value: string) => ({ toString: () => value.replaceAll("@", "%40") }) },
	window: {
		get activeTextEditor() {
			const { uri } = editor;
			return uri === undefined ? undefined : { document: { uri: { toString: () => uri } } };
		},
	},
	commands: {
		executeCommand: async (_command: string, key: string, value: unknown) => void contexts.set(key, value),
	},
}));

const { ConceptsProvider } = await import("../src/tree/provider.js");
const { updateIsConcept } = await import("../src/tree/is-concept.js");

const REASON = 'Bundle "infra" is read-only here.';

const bundle = (root: string, name: string, access: "read" | "read-write") => ({
	root,
	rootUri: `file://${root}`,
	name,
	own: access === "read-write",
	access,
	profile: undefined,
	concepts: [
		{
			id: "modules/a",
			uri: `file://${root}/modules/a.md`,
			title: "A",
			type: "Module",
			status: "stable",
			rawStatus: undefined,
			stale: false,
			tier: "unverified" as const,
			integrity: "none" as const,
		},
	],
});

const concepts: ConceptsResult = {
	bundles: [bundle("/w/okf", "docs", "read-write"), bundle("/w/m@k/infra", "infra", "read")],
};
const declared = (root: string, name: string) => ({
	root,
	rootUri: `file://${root}`,
	name,
	path: name,
	own: false,
	access: "read-write" as const,
	state: "present" as const,
	purpose: null,
	description: null,
	concepts: 1,
});
const bundles: BundlesResult = {
	bundles: [
		{ ...declared("/w/okf", "docs"), own: true },
		{ ...declared("/w/m@k/infra", "infra"), access: "read", readOnlyReason: REASON },
		{ ...declared("/w/m/api", "api"), state: "not-mounted", concepts: null, mount: "notes" },
		{ ...declared("/w/m/broken", "broken"), state: "invalid", concepts: null },
	],
};

/** A provider over a client that answers the two requests, refreshed once; `answers` replaces either answer. */
const refreshed = async (
	options: { readonly supportsBundles?: boolean; readonly bundles?: () => BundlesResult } = {},
) => {
	const requests: Array<string> = [];
	const logged: Array<unknown> = [];
	const client = {
		initializeResult: {
			capabilities: { experimental: { okfitConcepts: true, okfitBundles: options.supportsBundles ?? true } },
		},
		onNotification: () => ({ dispose: () => undefined }),
		sendRequest: async (method: string) => {
			requests.push(method);
			return method === CONCEPTS_REQUEST ? concepts : (options.bundles ?? (() => bundles))();
		},
	};
	const provider = new ConceptsProvider(client as never, { update: () => undefined } as never, (error) =>
		logged.push(error),
	);
	await provider.refresh();
	return { provider, requests, logged };
};

type Provider = Awaited<ReturnType<typeof refreshed>>["provider"];

/** Every node of the tree with the item the editor shows for it. */
const items = (provider: Provider, node?: TreeNode): ReadonlyArray<Record<string, unknown>> =>
	provider
		.getChildren(node)
		.flatMap((child) => [provider.getTreeItem(child) as unknown as Record<string, unknown>, ...items(provider, child)]);

const show = (provider: Provider) =>
	items(provider).map((item) => [
		item.label,
		(item.iconPath as { readonly id: string }).id,
		item.contextValue,
		item.collapsibleState,
	]);

beforeEach(() => contexts.clear());

describe("ConceptsProvider", () => {
	it("shows a lock on a read-only bundle and gives each kind of node its own menu", async () => {
		const { provider } = await refreshed();
		expect(show(provider)).toEqual([
			["docs", "root-folder", "okfit.bundle", 2],
			["Module", "package", "okfit.type", 2],
			["A", "package", "okfit.concept", 0],
			["infra", "lock", "okfit.bundle", 2],
			["Module", "package", "okfit.type", 2],
			["A", "package", "okfit.concept.readOnly", 0],
			["api", "circle-outline", "okfit.bundle.mountable", 0],
			["broken", "circle-slash", "okfit.bundle.absent", 0],
		]);
		expect(items(provider)[5]?.tooltip).toBe(`Module \u00b7 modules/a\n${REASON}`);
	});

	it("asks a server that does not advertise okfit/bundles for concepts only and shows the loaded bundles", async () => {
		const { provider, requests } = await refreshed({ supportsBundles: false });
		expect(requests).toEqual([CONCEPTS_REQUEST]);
		expect(show(provider).map(([label, icon, context]) => [label, icon, context])).toEqual([
			["okf", "root-folder", "okfit.bundle"],
			["Module", "package", "okfit.type"],
			["A", "package", "okfit.concept"],
			["infra", "root-folder", "okfit.bundle"],
			["Module", "package", "okfit.type"],
			["A", "package", "okfit.concept"],
		]);
	});

	it("keeps the concepts, the lock and the badge of what loaded when okfit/bundles fails", async () => {
		const { provider, requests, logged } = await refreshed({
			bundles: () => {
				throw new Error("no answer");
			},
		});
		expect(requests).toEqual([CONCEPTS_REQUEST, BUNDLES_REQUEST]);
		expect(logged).toEqual([new Error("no answer")]);
		expect(show(provider).map(([label, icon, context]) => [label, icon, context])).toEqual([
			["docs", "root-folder", "okfit.bundle"],
			["Module", "package", "okfit.type"],
			["A", "package", "okfit.concept"],
			["infra", "lock", "okfit.bundle"],
			["Module", "package", "okfit.type"],
			["A", "package", "okfit.concept.readOnly"],
		]);
		expect(contexts.get("okfit.hasBundle")).toBe(true);
	});

	it("offers the edit commands of the palette on a concept that can be edited, and on nothing else", async () => {
		const { provider } = await refreshed();
		expect(provider.isEditableConcept("file:///w/okf/modules/a.md")).toBe(true);
		expect(provider.isEditableConcept("file:///w/m%40k/infra/modules/a.md")).toBe(false);
		expect(provider.readOnlyReason("file:///w/m%40k/infra/modules/a.md")).toBe(REASON);
		expect(provider.isEditableConcept("file:///w/okf/index.md")).toBe(false);
		expect(provider.isEditableConcept("file:///elsewhere.md")).toBe(false);
	});

	it("sets okfit.isConcept from the document of the active editor", async () => {
		const { provider } = await refreshed();
		const keyFor = async (uri: string | undefined) => {
			editor.uri = uri;
			await updateIsConcept(provider);
			return contexts.get("okfit.isConcept");
		};
		expect(await keyFor("file:///w/okf/modules/a.md")).toBe(true);
		expect(await keyFor("file:///w/m%40k/infra/modules/a.md")).toBe(false);
		expect(await keyFor("file:///w/okf/index.md")).toBe(false);
		expect(await keyFor("file:///w/okf/modules/a.md")).toBe(true);
		expect(await keyFor(undefined)).toBe(false);
	});

	it("clears okfit.isConcept while no server is running", async () => {
		editor.uri = "file:///w/okf/modules/a.md";
		await updateIsConcept(undefined);
		expect(contexts.get("okfit.isConcept")).toBe(false);
	});
});
