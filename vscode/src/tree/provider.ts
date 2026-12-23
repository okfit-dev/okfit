import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { Debouncer } from "../debounce.js";
import { createDebouncer } from "../debounce.js";
import { plainLine } from "../plain-label.js";
import type { ConceptDecorations } from "./decorations.js";
import type { TreeNode } from "./model.js";
import { attentionCount, buildTree, contextValueFor, iconFor, shouldApplyRefresh, viewMessage } from "./model.js";
import { readOnlyReasonFor } from "./read-only.js";
import type { BundlesResult, ConceptsResult, DeclaredBundle } from "./wire.js";
import { BUNDLES_REQUEST, BUNDLE_CHANGED_NOTIFICATION, CONCEPTS_REQUEST } from "./wire.js";

/** Trailing debounce window for a `bundleChanged`-driven refresh: one request per burst, not one per notification. */
const REFRESH_DEBOUNCE_MS = 250;

/**
 * `vscode.TreeDataProvider` for the "OKF Concepts" explorer view. Built once
 * per client (Task 4 brief decision 3): a restart disposes the previous
 * provider and view, then rebuilds both against the new client, inside the
 * same queued restart that replaces the client itself.
 */
export class ConceptsProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
	readonly onDidChangeTreeData = this.changed.event;
	private result: ConceptsResult = { bundles: [] };
	/** Every declared bundle; `undefined` from a server that does not answer `okfit/bundles`. */
	private declared: ReadonlyArray<DeclaredBundle> | undefined;
	private roots: ReadonlyArray<TreeNode> = [];
	private readonly subscriptions: Array<vscode.Disposable> = [];

	private view: vscode.TreeView<TreeNode> | undefined;
	// Bumped by every `refresh()` call; a resolving request applies its
	// result only when its own generation is still the current one, so an
	// earlier, slower `sendRequest` that resolves after a later one (the
	// `bundleChanged` handler and `attach()` can both fire `refresh()`
	// without waiting on each other) cannot clobber a newer result or badge.
	private generation = 0;
	private disposed = false;
	// A burst of `bundleChanged` notifications (a settling concept tree
	// across many workspace folders, say) used to fire one `okfit/concepts`
	// request per notification; this coalesces a burst into one trailing
	// request 250ms after it goes quiet. `attach()`'s first refresh bypasses
	// it -- the initial population should not wait out a debounce window.
	private readonly refreshDebouncer: Debouncer;

	constructor(
		private readonly client: LanguageClient,
		private readonly decorations: ConceptDecorations,
		private readonly log: (error: string | Error) => void,
	) {
		this.refreshDebouncer = createDebouncer(REFRESH_DEBOUNCE_MS, () => void this.refresh());
		this.subscriptions.push(client.onNotification(BUNDLE_CHANGED_NOTIFICATION, () => this.refreshDebouncer.trigger()));
	}

	/** Called once right after `createTreeView`; the badge needs the view and the view needs this provider. */
	attach(view: vscode.TreeView<TreeNode>): void {
		this.view = view;
		void this.refresh();
	}

	get current(): ConceptsResult {
		return this.result;
	}

	/** Every declared bundle, from a server that advertises `experimental.okfitBundles`; `undefined` from one that does not. */
	private async requestDeclared(): Promise<ReadonlyArray<DeclaredBundle> | undefined> {
		if (this.client.initializeResult?.capabilities.experimental?.okfitBundles !== true) return undefined;
		try {
			return (await this.client.sendRequest<BundlesResult>(BUNDLES_REQUEST, {})).bundles;
		} catch (error) {
			// The concepts are here already, and their bundles say their own name and access: show those.
			this.logFailure(error);
			return [];
		}
	}

	private logFailure(error: unknown): void {
		// A request on a stopping or already-stopped client (a restart's
		// `disposeTree()` + `stopQuietly()` raced the call) rejects; log it
		// once instead of letting it surface as an unhandled rejection, but
		// only while the provider is still meant to be live -- once
		// `dispose()` has run, the rejection is expected noise from teardown,
		// not something worth a log line.
		if (!this.disposed) this.log(error instanceof Error ? error : String(error));
	}

	/** Whether the document at `uri` is a concept of the tree whose bundle can be edited. */
	isEditableConcept(uri: string): boolean {
		// The server spells a URI its own way (`LspUri.fromPath`), so both sides go through VS Code's.
		const target = vscode.Uri.parse(uri).toString();
		return (
			this.result.bundles.some((b) => b.concepts.some((c) => vscode.Uri.parse(c.uri).toString() === target)) &&
			this.readOnlyReason(uri) === undefined
		);
	}

	/** Why the server refuses to edit the bundle that holds the document at `uri`; `undefined` when it can be edited. */
	readOnlyReason(uri: string): string | undefined {
		return readOnlyReasonFor(this.result, this.declared, uri, (value) => vscode.Uri.parse(value).toString());
	}

	async refresh(): Promise<void> {
		const generation = ++this.generation;
		let result: ConceptsResult;
		try {
			result = await this.client.sendRequest<ConceptsResult>(CONCEPTS_REQUEST, {});
		} catch (error) {
			this.logFailure(error);
			return;
		}
		const declared = await this.requestDeclared();
		// The request may have resolved after a later `refresh()` started (or
		// after this provider was disposed mid-flight); either way, an
		// out-of-order or torn-down result must never overwrite a newer one
		// or write into a disposed view.
		if (!shouldApplyRefresh(generation, this.generation, this.disposed)) return;
		this.result = result;
		this.declared = declared;
		this.roots = buildTree(this.result, this.declared);
		this.decorations.update(this.roots);
		const { stale, drifted } = attentionCount(this.result);
		if (this.view !== undefined) {
			this.view.message = viewMessage(this.roots, this.declared) ?? "";
			const total = stale + drifted;
			this.view.badge =
				total > 0
					? { value: total, tooltip: `${stale} stale, ${drifted} drifted concept${total === 1 ? "" : "s"}` }
					: undefined;
		}
		// A project whose only bundles are not mounted has a tree, so it is not "no bundle found".
		await vscode.commands.executeCommand(
			"setContext",
			"okfit.hasBundle",
			this.result.bundles.length > 0 || this.roots.length > 0,
		);
		this.changed.fire(undefined);
	}

	// `vscode.ProviderResult`'s array member is mutable (`T[]`), while `roots`
	// and a node's `children` are `ReadonlyArray<TreeNode>` (model.ts) -- VS
	// Code only ever reads this array to render the view, so a cast avoids
	// copying the array on every call instead of spreading into a fresh one.
	getChildren(node?: TreeNode): Array<TreeNode> {
		if (node === undefined) return this.roots as Array<TreeNode>;
		return node.kind === "concept" || node.kind === "absent" ? [] : (node.children as Array<TreeNode>);
	}

	getTreeItem(node: TreeNode): vscode.TreeItem {
		if (node.kind === "concept") {
			const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
			item.id = `${node.uri}`;
			item.description = node.description;
			item.resourceUri = vscode.Uri.parse(node.uri);
			item.iconPath = new vscode.ThemeIcon(iconFor(node.type));
			item.contextValue = contextValueFor(node);
			// A string, never a `MarkdownString`: the reason names a bundle another repository describes.
			item.tooltip = [
				plainLine(`${node.type} · ${node.id}`),
				...(node.readOnly === undefined ? [] : [node.readOnly]),
			].join("\n");
			item.command = { command: "vscode.open", title: "Open", arguments: [item.resourceUri] };
			return item;
		}
		if (node.kind === "absent") {
			const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
			item.id = node.root;
			item.description = node.description;
			item.tooltip = node.tooltip;
			item.iconPath = new vscode.ThemeIcon(node.state === "not-mounted" ? "circle-outline" : "circle-slash");
			item.contextValue = contextValueFor(node);
			return item;
		}
		const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
		item.id = node.kind === "type" ? `${node.root}::${node.type}` : node.root;
		item.description = node.kind === "type" ? String(node.count) : node.description;
		item.iconPath = new vscode.ThemeIcon(
			node.kind === "type" ? iconFor(node.type) : node.readOnly === undefined ? "root-folder" : "lock",
		);
		if (node.kind === "bundle" && node.tooltip !== undefined) item.tooltip = node.tooltip;
		item.contextValue = contextValueFor(node);
		return item;
	}

	dispose(): void {
		this.disposed = true;
		this.refreshDebouncer.dispose();
		for (const s of this.subscriptions) s.dispose();
		this.changed.dispose();
	}
}
