import { basename } from "node:path";
import { plainLine } from "../plain-label.js";
import { bundleNameOf, readOnlyReasonOf } from "./read-only.js";
import type { BundleSummary, ConceptSummary, ConceptsResult, DeclaredBundle } from "./wire.js";

export type Status = "draft" | "stable" | "deprecated";

/** What the server derives (OKF 0.3 section 5.4): `unknown` is a `status` outside the vocabulary. */
export type DerivedStatus = Status | "unknown";

export type TreeNode =
	| {
			readonly kind: "bundle";
			readonly root: string;
			readonly label: string;
			readonly description: string;
			/** Plain text: a purpose and a description are another repository's. */
			readonly tooltip?: string | undefined;
			/** Why the server refuses to edit it; `undefined` for a bundle that can be edited. */
			readonly readOnly?: string | undefined;
			readonly children: ReadonlyArray<TreeNode>;
	  }
	| {
			/** A declared bundle with nothing loaded: a leaf that says why. */
			readonly kind: "absent";
			readonly root: string;
			readonly label: string;
			readonly description: string;
			readonly state: DeclaredBundle["state"];
			readonly tooltip: string;
			/** The checkout `okfit bundles mount` would put in place; `undefined` when none would help. */
			readonly mount: string | undefined;
	  }
	| {
			readonly kind: "type";
			readonly root: string;
			readonly type: string;
			readonly label: string;
			readonly count: number;
			readonly children: ReadonlyArray<TreeNode>;
	  }
	| {
			readonly kind: "concept";
			readonly id: string;
			readonly uri: string;
			readonly label: string;
			readonly description: string;
			readonly type: string;
			readonly stale: boolean;
			readonly drifted: boolean;
			readonly status: DerivedStatus;
			/** Why the server refuses to edit its bundle; `undefined` when it can be edited. */
			readonly readOnly?: string | undefined;
	  };

const ICONS: Readonly<Record<string, string>> = {
	Consumer: "plug",
	Convention: "checklist",
	DataModel: "database",
	Decision: "law",
	Glossary: "book",
	Gotcha: "warning",
	Incident: "flame",
	Interface: "symbol-interface",
	Invariant: "shield",
	Limitation: "circle-slash",
	Measurement: "graph",
	Module: "package",
	Project: "home",
	Reference: "link-external",
	Roadmap: "milestone",
	Runbook: "list-ordered",
};

export const iconFor = (type: string): string => ICONS[type] ?? "symbol-misc";

/**
 * The status and its display text for a summary off the wire. A current server sends the derived status
 * (`unknown` with `rawStatus`). A workspace server that predates the field sends the raw frontmatter value
 * instead: nothing for a concept with no status line, which is an interop shim read as `stable` (what that
 * server's own consumers meant by an absent status), and a string outside the four known values, which is an
 * `unknown` status whose raw text is that string.
 */
export const normalizeStatus = (
	c: Pick<ConceptSummary, "status" | "rawStatus">,
): { readonly status: DerivedStatus; readonly shown: string } => {
	const raw = c.status;
	if (raw === undefined) return { status: "stable", shown: "stable" };
	if (raw === "draft" || raw === "stable" || raw === "deprecated") return { status: raw, shown: raw };
	return { status: "unknown", shown: `unknown(${raw === "unknown" ? (c.rawStatus ?? "") : raw})` };
};

/**
 * The status the concept's file writes, for the "Set status" picker: `undefined` when it writes none (so `stable`
 * can still be offered, making an implicit stable explicit) or when it is outside the vocabulary. A server that
 * predates `explicitStatus` sent no `status` for such a concept.
 */
export const writtenStatus = (
	c: Pick<ConceptSummary, "status" | "rawStatus" | "explicitStatus">,
): Status | undefined => {
	if (!(c.explicitStatus ?? c.status !== undefined)) return undefined;
	const { status } = normalizeStatus(c);
	return status === "unknown" ? undefined : status;
};

const conceptNode = (c: ConceptSummary, readOnly: string | undefined): Extract<TreeNode, { kind: "concept" }> => {
	const { status, shown } = normalizeStatus(c);
	return {
		kind: "concept",
		id: c.id,
		uri: c.uri,
		label: plainLine(c.title),
		description: plainLine(c.integrity === "drifted" ? `${shown} \u00b7 drifted` : shown),
		type: c.type,
		stale: c.stale,
		drifted: c.integrity === "drifted",
		status,
		...(readOnly === undefined ? {} : { readOnly }),
	};
};

const typeNodes = (
	root: string,
	concepts: ReadonlyArray<ConceptSummary>,
	readOnly?: string,
): ReadonlyArray<TreeNode> => {
	const groups = new Map<string, Array<Extract<TreeNode, { kind: "concept" }>>>();
	for (const c of concepts) {
		const list = groups.get(c.type) ?? [];
		list.push(conceptNode(c, readOnly));
		groups.set(c.type, list);
	}
	return [...groups.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([type, children]) => ({
			kind: "type",
			root,
			type,
			label: plainLine(type),
			count: children.length,
			children,
		}));
};

/** The tree of a server that answers loaded bundles only: one node per root when more than one is live, else the type groups. */
const loadedTree = (bundles: ConceptsResult["bundles"]): ReadonlyArray<TreeNode> => {
	const [only, ...rest] = bundles;
	if (only !== undefined && rest.length === 0) return typeNodes(only.root, only.concepts);
	return bundles.map((b) => ({
		kind: "bundle",
		root: b.root,
		label: plainLine(basename(b.root)),
		description: plainLine(b.root),
		children: typeNodes(b.root, b.concepts),
	}));
};

const STATE_TEXT: Readonly<Record<DeclaredBundle["state"], string>> = {
	present: "not loaded",
	"not-mounted": "not mounted",
	invalid: "invalid",
};

/** The texts there are, each one clean line: a break inside one would pass it off as another. */
const tooltipOf = (...texts: ReadonlyArray<string | null | undefined>): string =>
	texts.flatMap((text) => (typeof text === "string" ? [plainLine(text)] : [])).join("\n");

const bundleNode = (bundle: BundleSummary, row: DeclaredBundle | undefined): TreeNode => {
	const readOnly = readOnlyReasonOf(bundle, row);
	const root = plainLine(bundle.root);
	return {
		kind: "bundle",
		root: bundle.root,
		label: plainLine(row?.name ?? bundleNameOf(bundle)),
		description: [
			...(row === undefined || row.state === "present" ? [] : [STATE_TEXT[row.state]]),
			...(readOnly === undefined ? [] : ["read-only"]),
			root,
		].join(" \u00b7 "),
		tooltip: tooltipOf(row?.purpose, row?.description, readOnly, row?.secrets) || root,
		readOnly,
		children: typeNodes(bundle.root, bundle.concepts, readOnly),
	};
};

const absentNode = (row: DeclaredBundle): TreeNode => ({
	kind: "absent",
	root: row.root,
	label: plainLine(row.name),
	description: STATE_TEXT[row.state],
	state: row.state,
	tooltip: tooltipOf(row.purpose, row.reason, row.root),
	mount: row.mount,
});

/**
 * The tree over the loaded bundles and, from a server that answers `okfit/bundles`, every declared one (`declared`, in its
 * order): a loaded bundle is a node named by its name, one that is not loaded a leaf with its state. A single bundle that
 * can be edited puts its type groups at the top. A project's own bundle that is not there is left out: the server lists the
 * default `okf` for any folder, okfit's or not, and there is nothing to mount.
 */
export const buildTree = (
	result: ConceptsResult,
	declared?: ReadonlyArray<DeclaredBundle>,
): ReadonlyArray<TreeNode> => {
	if (declared === undefined) return loadedTree(result.bundles);
	const loaded = new Map(result.bundles.map((bundle) => [bundle.root, bundle]));
	const nodes: Array<TreeNode> = [];
	for (const row of declared) {
		const bundle = loaded.get(row.root);
		loaded.delete(row.root);
		if (bundle !== undefined) nodes.push(bundleNode(bundle, row));
		else if (!(row.own && row.state === "not-mounted")) nodes.push(absentNode(row));
	}
	for (const bundle of loaded.values()) nodes.push(bundleNode(bundle, undefined));
	const [only, ...rest] = nodes;
	return only?.kind === "bundle" && only.readOnly === undefined && rest.length === 0 ? only.children : nodes;
};

/**
 * What the view says above its tree: why the one bundle whose type groups are at the top was not checked for secrets, since
 * its own node, and the tooltip that says it for every other bundle, is not shown.
 */
export const viewMessage = (
	roots: ReadonlyArray<TreeNode>,
	declared?: ReadonlyArray<DeclaredBundle>,
): string | undefined => {
	if (roots.some(({ kind }) => kind === "bundle" || kind === "absent")) return undefined;
	const why = declared?.find(({ secrets }) => secrets !== undefined)?.secrets;
	return why === undefined || roots.length === 0 ? undefined : plainLine(why);
};

/** The `viewItem` the menus in `package.json` match: a read-only concept has its own, so no edit is offered on it. */
export const contextValueFor = (node: TreeNode): string => {
	switch (node.kind) {
		case "concept":
			return node.readOnly === undefined ? "okfit.concept" : "okfit.concept.readOnly";
		case "absent":
			return node.mount === undefined ? "okfit.bundle.absent" : "okfit.bundle.mountable";
		default:
			return `okfit.${node.kind}`;
	}
};

/** How many concepts across all bundles need attention: past stale_after, or drifted from a human verification. */
export const attentionCount = (result: ConceptsResult): { stale: number; drifted: number } => {
	let stale = 0;
	let drifted = 0;
	for (const b of result.bundles) {
		for (const c of b.concepts) {
			if (c.stale) stale += 1;
			if (c.integrity === "drifted") drifted += 1;
		}
	}
	return { stale, drifted };
};

export const decorationFor = (
	node: Extract<TreeNode, { kind: "concept" }>,
): { badge: string; tooltip: string } | undefined => {
	if (node.drifted) return { badge: "!", tooltip: "Drifted: changed since a human verified it" };
	if (node.stale) return { badge: "S", tooltip: "Stale" };
	if (node.status === "draft") return { badge: "D", tooltip: "Draft" };
	if (node.status === "deprecated") return { badge: "X", tooltip: "Deprecated" };
	return undefined;
};

/**
 * Whether an in-flight `refresh()`'s result -- minted at generation
 * `requested` -- should still be applied. A later `refresh()` call bumps the
 * provider's own generation past `requested` before this one resolves, so an
 * out-of-order response is dropped rather than clobbering a newer one; a
 * disposed provider never applies anything, regardless of generation. Pure,
 * so `ConceptsProvider.refresh()` can be exercised without a live `vscode`
 * host or a real `LanguageClient`.
 */
export const shouldApplyRefresh = (requested: number, current: number, disposed: boolean): boolean =>
	!disposed && requested === current;
