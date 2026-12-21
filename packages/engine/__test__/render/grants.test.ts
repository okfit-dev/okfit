import { assert, describe, it } from "@effect/vitest";
import type { ProfileGrant } from "../../src/grants/store.js";
import { trustEnvelope, trustGrantRow } from "../../src/render/grants.js";

// A root is an own-machine path a program reads back (`okfit untrust <root>`, a comparison with what it granted): it is
// carried exactly as stored, so two roots that differ only by a control or bidi character stay two roots.

const ESC = String.fromCodePoint(0x1b);
const RLO = String.fromCodePoint(0x202e);
const HOSTILE = `/work/h${ESC}[31mred${RLO}x`;
const PLAIN = "/work/h[31mredx";

const grant = (root: string): ProfileGrant => ({
	root,
	at: "2026-12-20T00:00:00.000Z",
	mode: "track",
	owner: null,
	profiles: [],
});

describe("trust JSON roots", () => {
	it("a grant row carries the exact stored root, so a hostile name and its cleaned twin are two roots", () => {
		assert.strictEqual(trustGrantRow(grant(HOSTILE)).root, HOSTILE);
		assert.notStrictEqual(trustGrantRow(grant(HOSTILE)).root, trustGrantRow(grant(PLAIN)).root);
	});

	it("the envelope's root and removed roots are exact too, and survive a JSON round trip", () => {
		const envelope = trustEnvelope({
			okfitVersion: "0.0.0",
			command: "untrust",
			root: HOSTILE,
			action: "removed",
			removed: [HOSTILE],
			grants: [grant(HOSTILE)],
		});
		const back = JSON.parse(JSON.stringify(envelope)) as typeof envelope;
		assert.strictEqual(back.root, HOSTILE);
		assert.deepStrictEqual(back.removed, [HOSTILE]);
		assert.strictEqual(back.grants[0]?.root, HOSTILE);
		// the wire form holds no raw escape character: JSON writes it as \u001b
		assert.notInclude(JSON.stringify(envelope), ESC);
	});
});
