import { assert, describe, it } from "@effect/vitest";
import type { ContextCheckout } from "@okfit/engine";
import { ContextEnvelope, contextEnvelope } from "@okfit/engine";
import { Effect, Schema } from "effect";

const checkout = (over: Partial<ContextCheckout> = {}): ContextCheckout => ({
	name: "kb",
	repo: "github.com/o/kb",
	path: "kb",
	kind: "clone",
	managed: true,
	access: "read-write",
	state: "present",
	declaredIn: "project",
	...over,
});

const envelopeOf = (checkouts: ReadonlyArray<ContextCheckout>) =>
	Schema.encodeSync(ContextEnvelope)(
		contextEnvelope({
			cliVersion: "1.0.0",
			projectRoot: "/repo",
			bundleRoot: "/repo/okf",
			configPath: "/repo/okfit.toml",
			profile: null,
			profileRequested: null,
			indexPath: "/repo/okf/index.md",
			indexExists: true,
			config: { extensions: {} },
			checkouts,
			checks: [],
			configStates: [],
		}),
	);

describe("context JSON: checkouts[].submit", () => {
	it.effect("carries flow, sign, rules and mismatches, and decodes through its own schema", () =>
		Effect.sync(() => {
			const submit = {
				flow: "pull-request" as const,
				sign: true,
				rules: "checked" as const,
				mismatches: [
					"the branch rules require signed commits; enable signing in [submit] or signed = true in [contribute]",
				],
			};
			const encoded = envelopeOf([checkout({ submit })]);
			assert.deepStrictEqual(encoded.checkouts?.[0]?.submit, submit);
			Schema.decodeUnknownSync(ContextEnvelope)(JSON.parse(JSON.stringify(encoded)));
		}),
	);

	it.effect("is omitted, not null, for a checkout without one", () =>
		Effect.sync(() => {
			const encoded = envelopeOf([checkout()]);
			assert.isFalse("submit" in (encoded.checkouts?.[0] ?? {}));
		}),
	);
});
