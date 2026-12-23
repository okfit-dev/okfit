import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `src/tree/wire.ts` copies the server's wire types rather than importing them: each copied interface is held to the
 * server's source here, member by member. The copy may make a member optional, for a server that predates it.
 */
const root = join(import.meta.dirname, "..");
const read = (...parts: ReadonlyArray<string>) => readFileSync(join(root, ...parts), "utf8");
const mirror = read("src", "tree", "wire.ts");
const serverConcepts = read("..", "packages", "lsp", "src", "features", "concepts.ts");

const serverBundles = read("..", "packages", "lsp", "src", "features", "bundles.ts");

/** The members of `interface <name>` in `source`, as `name: type`, with comments, layout and optionality gone. */
const membersOf = (source: string, name: string): ReadonlyArray<string> => {
	const body = new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`, "u").exec(source)?.[1];
	if (body === undefined) throw new Error(`no interface ${name}`);
	return body
		.replace(/\/\*\*[\s\S]*?\*\//gu, "")
		.split(";")
		.map((member) =>
			member
				.replace(/\s+/gu, " ")
				.replace(/^ ?readonly (\w+)\??:/u, "$1:")
				.replace(/ \| undefined$/u, "")
				.trim(),
		)
		.filter((member) => member !== "");
};

describe("the wire types copied from the language server", () => {
	it.each([
		["BundleSummary", serverConcepts],
		["ConceptsResult", serverConcepts],
		["BundleChangedParams", serverConcepts],
		["DeclaredBundle", serverBundles],
		["BundlesResult", serverBundles],
	])("%s is the server's", (name, server) => {
		const members = membersOf(server, name);
		expect(members.length).toBeGreaterThan(0);
		expect(membersOf(mirror, name)).toEqual(members);
	});

	it("the method names are the server's", () => {
		for (const [constant, server] of [
			["CONCEPTS_REQUEST", serverConcepts],
			["BUNDLE_CHANGED_NOTIFICATION", serverConcepts],
			["BUNDLES_REQUEST", serverBundles],
		] as const) {
			const line = new RegExp(`^export const ${constant} = "okfit/[A-Za-z]+";$`, "mu");
			expect(line.exec(server)?.[0]).toBeDefined();
			expect(line.exec(mirror)?.[0]).toBe(line.exec(server)?.[0]);
		}
	});

	it("ConceptSummary has the server's members (the copy reads `status` and the vocabularies more loosely)", () => {
		const names = (source: string) => membersOf(source, "ConceptSummary").map((member) => member.split(":")[0]);
		expect(names(mirror)).toEqual(names(serverConcepts));
	});

	it("fails on a member the copy lacks", () => {
		const without = mirror.replace(/\treadonly own\?: boolean \| undefined;\n/u, "");
		expect(without).not.toBe(mirror);
		expect(membersOf(without, "BundleSummary")).not.toEqual(membersOf(serverConcepts, "BundleSummary"));
	});
});
