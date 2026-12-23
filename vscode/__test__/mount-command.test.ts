import { describe, expect, it } from "vitest";
import { mountCommandFrom } from "../src/mount-command.js";

const node = (mount: unknown) => ({ kind: "absent", root: "/w/a", label: "a", state: "not-mounted", mount });

describe("mountCommandFrom", () => {
	it("is the command that mounts the node's checkout", () => {
		expect(mountCommandFrom(node("knowledge-base2"))).toBe("okfit bundles mount knowledge-base2");
	});

	// The text is pasted in a shell, so a name that is not one the config accepts is withheld, never quoted.
	it.each([
		"a; rm -rf ~",
		"a && b",
		"$(evil)",
		"`evil`",
		"notes\nevil",
		"notes\n",
		"notes\r",
		"--help",
		"-x",
		"a b",
		"'a'",
		"a|b",
		"a>b",
		"~",
		"Notes",
		"n\u00f6tes",
		"",
		"a",
		`a${"b".repeat(32)}`,
	])("withholds the unsafe name %j", (name) => {
		expect(mountCommandFrom(node(name))).toBeUndefined();
	});

	it("is nothing for a node with no mount, another node, or no argument (the palette, a keybinding)", () => {
		expect(mountCommandFrom(node(undefined))).toBeUndefined();
		expect(mountCommandFrom(node(["notes"]))).toBeUndefined();
		expect(mountCommandFrom({ kind: "bundle", mount: "notes" })).toBeUndefined();
		expect(mountCommandFrom(undefined)).toBeUndefined();
		expect(mountCommandFrom("notes")).toBeUndefined();
	});
});
