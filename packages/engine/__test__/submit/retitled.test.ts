import { assert, describe, it } from "@effect/vitest";
import { hasTrailers } from "../../src/settle/trust.js";
import { retitled } from "../../src/submit/publish.js";

const TRAILERS = "Okfit-Topic: fix-a\nOkfit-Consumer: o/app";

describe("retitled", () => {
	it("replaces the subject and keeps the body and the trailer block", () => {
		assert.strictEqual(
			retitled(`Old\n\nWhy.\n\nMore.\n\n${TRAILERS}\n`, "New"),
			`New\n\nWhy.\n\nMore.\n\n${TRAILERS}\n`,
		);
	});
	it("a blank title changes nothing", () => {
		for (const title of ["", "  "]) assert.strictEqual(retitled(`Old\n\n${TRAILERS}`, title), `Old\n\n${TRAILERS}`);
	});
	it("a message that is only its trailer block keeps it", () => {
		const message = retitled(TRAILERS, "New");
		assert.strictEqual(message, `New\n\n${TRAILERS}`);
		assert.isTrue(hasTrailers(message, ["Okfit-Topic: fix-a"]));
	});
});
