import { describe, expect, it } from "vitest";
import { plainLabel } from "../src/plain-label.js";
import { statusFor } from "../src/status.js";
import type { TreeNode } from "../src/tree/model.js";
import { buildTree, contextValueFor, viewMessage } from "../src/tree/model.js";
import { readOnlyReasonFor } from "../src/tree/read-only.js";
import type { BundleSummary, ConceptSummary, ConceptsResult, DeclaredBundle } from "../src/tree/wire.js";

const REASON = 'The bundle "infra" is read-only.';

const concept = (root: string): ConceptSummary => ({
	id: "modules/a",
	uri: `file://${root}/modules/a.md`,
	title: "A",
	type: "Module",
	status: "stable",
	rawStatus: undefined,
	stale: false,
	tier: "unverified",
	integrity: "none",
});

const summary = (over: Partial<BundleSummary> & { readonly root: string }): BundleSummary => ({
	rootUri: `file://${over.root}`,
	profile: "software-project",
	concepts: [concept(over.root)],
	own: false,
	access: "read-write",
	...over,
});

const row = (over: Partial<DeclaredBundle> & { readonly root: string; readonly name: string }): DeclaredBundle => ({
	rootUri: `file://${over.root}`,
	path: over.root.slice(3),
	own: false,
	access: "read-write",
	state: "present",
	purpose: null,
	description: null,
	concepts: 1,
	...over,
});

const OWN = summary({ root: "/w/okf", name: "docs", own: true });
const INFRA = summary({ root: "/w/mounts/k/infra", name: "infra", access: "read" });
const result: ConceptsResult = { bundles: [INFRA, OWN] };
const rows: ReadonlyArray<DeclaredBundle> = [
	row({ root: "/w/okf", name: "docs", own: true }),
	row({ root: "/w/mounts/k/infra", name: "infra", access: "read", readOnlyReason: REASON, purpose: "How we run" }),
	row({ root: "/w/mounts/n/api", name: "api", state: "not-mounted", concepts: null, mount: "notes" }),
	row({ root: "/w/mounts/n/broken", name: "broken", state: "invalid", concepts: null }),
];

describe("buildTree over every declared bundle", () => {
	const tree = buildTree(result, rows);

	it("has one node per declared bundle, named by its name, in declaration order", () => {
		expect(tree.map((node) => node.label)).toEqual(["docs", "infra", "api", "broken"]);
	});

	it("locks a read-only bundle and says why", () => {
		const infra = tree[1];
		expect(infra?.kind === "bundle" && [infra.readOnly, infra.description]).toEqual([
			REASON,
			"read-only \u00b7 /w/mounts/k/infra",
		]);
		expect(infra?.kind === "bundle" && infra.tooltip).toBe(`How we run\n${REASON}`);
		const docs = tree[0];
		expect(docs?.kind === "bundle" && docs.readOnly).toBeUndefined();
	});

	it("gives a concept of a read-only bundle its own context value and the reason", () => {
		const concepts = tree
			.flatMap((node) => (node.kind === "bundle" ? node.children : []))
			.flatMap((node) => (node.kind === "type" ? node.children : []));
		expect(concepts.map(contextValueFor)).toEqual(["okfit.concept", "okfit.concept.readOnly"]);
		expect(concepts.map((node) => node.kind === "concept" && node.readOnly)).toEqual([undefined, REASON]);
	});

	it("shows a bundle that is not there as a leaf with its state, and a mount only where one would help", () => {
		expect(tree.slice(2)).toEqual([
			{
				kind: "absent",
				root: "/w/mounts/n/api",
				label: "api",
				description: "not mounted",
				state: "not-mounted",
				tooltip: "/w/mounts/n/api",
				mount: "notes",
			},
			{
				kind: "absent",
				root: "/w/mounts/n/broken",
				label: "broken",
				description: "invalid",
				state: "invalid",
				tooltip: "/w/mounts/n/broken",
				mount: undefined,
			},
		]);
		expect(tree.slice(2).map(contextValueFor)).toEqual(["okfit.bundle.mountable", "okfit.bundle.absent"]);
	});

	it("says in the tooltip why a bundle is not mounted", () => {
		const [, api] = buildTree(result, [
			rows[0] as DeclaredBundle,
			row({ root: "/w/api", name: "api", state: "not-mounted", reason: "nothing is at its path" }),
		]);
		expect(api?.kind === "absent" && api.tooltip).toBe("nothing is at its path\n/w/api");
	});

	it("is read-only when either answer says so", () => {
		const [, infra] = buildTree(result, [rows[0] as DeclaredBundle, row({ root: INFRA.root, name: "infra" })]);
		expect(infra?.kind === "bundle" && infra.readOnly).toBe('Bundle "infra" is read-only.');
	});

	it("keeps a loaded bundle the declared ones do not name", () => {
		expect(buildTree(result, rows.slice(0, 1)).map((node) => node.label)).toEqual(["docs", "infra"]);
	});

	it("keeps the type groups at the top for one writable bundle, and shows the node of a read-only one", () => {
		expect(buildTree({ bundles: [OWN] }, rows.slice(0, 1)).map((node) => node.kind)).toEqual(["type"]);
		expect(buildTree({ bundles: [INFRA] }, rows.slice(1, 2)).map((node) => node.kind)).toEqual(["bundle"]);
	});

	it("shows nothing for a folder without okfit, whose own bundle is only the default one, missing", () => {
		const missing = row({ root: "/w/okf", name: "okf", own: true, state: "not-mounted", concepts: null });
		expect(buildTree({ bundles: [] }, [missing])).toEqual([]);
	});

	it("is today's tree when the server does not answer okfit/bundles", () => {
		const tree = buildTree(result);
		expect(tree.map((node) => [node.label, node.kind === "bundle" && node.description])).toEqual([
			["infra", "/w/mounts/k/infra"],
			["okf", "/w/okf"],
		]);
		expect(tree.map(contextValueFor)).toEqual(["okfit.bundle", "okfit.bundle"]);
	});
});

describe("text of another repository in the tree", () => {
	// Built from code points, so no editing tool can turn an escape into the character.
	const RLO = String.fromCodePoint(0x202e);
	const HOSTILE = `a${RLO}gnp.exe\nsecond`;
	const root = `/w/mounts/${HOSTILE}/kit`;
	const shown = (node: TreeNode): ReadonlyArray<string> => [
		node.label,
		...("description" in node ? [node.description] : []),
		...("tooltip" in node ? (node.tooltip ?? "").split("\n") : []),
		...("readOnly" in node ? [node.readOnly ?? ""] : []),
		...("children" in node ? node.children.flatMap(shown) : []),
	];
	const hostile = summary({
		root,
		name: HOSTILE,
		access: "read",
		concepts: [{ ...concept(root), id: HOSTILE, title: HOSTILE, type: HOSTILE, status: HOSTILE }],
	});
	const { name: _name, own: _own, access: _access, ...older } = hostile;
	const declared = row({ root, name: HOSTILE, access: "read", readOnlyReason: HOSTILE, purpose: HOSTILE });

	it.each<[string, ReadonlyArray<TreeNode>, number]>([
		["a loaded bundle", buildTree({ bundles: [hostile] }, [declared]), 4],
		["a bundle that is not there", buildTree({ bundles: [] }, [{ ...declared, state: "invalid" }]), 1],
		["an older server's bundles", buildTree({ bundles: [older, { ...older, root: `${root}2` }] }), 4],
	])("is one clean line each for %s", (_case, tree, least) => {
		const lines = tree.flatMap(shown).filter((line) => line !== "");
		expect(lines.filter((line) => line.includes("agnp.exe second")).length).toBeGreaterThanOrEqual(least);
		expect(lines.filter((line) => line.includes(RLO) || line.includes("\n"))).toEqual([]);
	});

	it("keeps the raw root as what a node is identified by", () => {
		expect(buildTree({ bundles: [hostile] }, [declared])[0]?.kind).toBe("bundle");
		expect(buildTree({ bundles: [hostile] }, [declared])[0]).toMatchObject({ root });
	});

	it("has no hidden character or link in what a status item shows", () => {
		expect(plainLabel(`${root}/[x]${String.fromCodePoint(0x200b)}(command:evil)`)).toBe(
			"/w/mounts/agnp.exe second/kit/[x] (command:evil)",
		);
	});
});

describe("why a bundle was not checked for secrets", () => {
	const secrets = "Not checked for secrets (no build)";
	const messageOf = (bundles: ReadonlyArray<BundleSummary>, declared: ReadonlyArray<DeclaredBundle>) =>
		viewMessage(buildTree({ bundles }, declared), declared);

	it("is in the bundle's tooltip, and above the tree when the only bundle has no node", () => {
		const own = row({ root: "/w/okf", name: "docs", own: true, secrets });
		const [docs] = buildTree(result, [own, ...rows.slice(1)]);
		expect(docs?.kind === "bundle" && docs.tooltip).toBe(secrets);
		expect(messageOf([OWN, INFRA], [own, ...rows.slice(1)])).toBeUndefined();
		expect(messageOf([OWN], [own])).toBe(secrets);
		expect(messageOf([OWN], [{ ...own, secrets: undefined }])).toBeUndefined();
		expect(messageOf([], [])).toBeUndefined();
	});
});

describe("readOnlyReasonFor", () => {
	const same = (uri: string) => uri;

	it("answers the server's reason for a file of a read-only bundle and nothing for a writable one", () => {
		expect(readOnlyReasonFor(result, rows, "file:///w/mounts/k/infra/modules/a.md", same)).toBe(REASON);
		expect(readOnlyReasonFor(result, rows, "file:///w/okf/modules/a.md", same)).toBeUndefined();
		expect(readOnlyReasonFor(result, rows, "file:///elsewhere/a.md", same)).toBeUndefined();
	});

	it("still refuses when only okfit/concepts was answered", () => {
		expect(readOnlyReasonFor(result, undefined, "file:///w/mounts/k/infra/a.md", same)).toBe(
			'Bundle "infra" is read-only.',
		);
	});

	it("answers for the innermost bundle", () => {
		const inner = summary({ root: "/w/okf/inner", name: "inner", access: "read" });
		const nested: ConceptsResult = { bundles: [OWN, inner] };
		expect(readOnlyReasonFor(nested, undefined, "file:///w/okf/inner/a.md", same)).toBeDefined();
		expect(readOnlyReasonFor(nested, undefined, "file:///w/okf/a.md", same)).toBeUndefined();
	});

	it("compares both sides in the form the caller normalizes to", () => {
		const at = summary({ root: "/w/a@b", rootUri: "file:///w/a@b", name: "at", access: "read" });
		const encode = (uri: string) => uri.replaceAll("@", "%40");
		expect(readOnlyReasonFor({ bundles: [at] }, undefined, "file:///w/a%40b/x.md", encode)).toBeDefined();
	});
});

describe("the status item", () => {
	it("names the bundle, not its directory", () => {
		const status = statusFor({ documentUri: "file:///w/okf/modules/a.md", result, diagnostics: [] });
		expect(status?.text).toBe("OKF: docs (software-project)");
	});

	// VS Code reads `[label](command:...)` as a link and `$(name)` as an icon in a status item and in a notification.
	it.each(["[x](command:evil)", "![x](command:evil)", "$(alert)"])("shows %s as text", (hostile) => {
		const named: ConceptsResult = { bundles: [{ ...OWN, name: hostile }] };
		const text = statusFor({ documentUri: "file:///w/okf/a.md", result: named, diagnostics: [] })?.text ?? "";
		expect(text).toBe(plainLabel(text));
		expect(text).not.toMatch(/\]\(|\$\(/u);
	});
});
