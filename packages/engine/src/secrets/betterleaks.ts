import { Effect, Layer } from "effect";
import type { SecretEngineShape } from "./engine.js";
import { SecretEngine, SecretEngineError } from "./engine.js";

/** How many layers of encoding (base64, URL, hex) a secret is looked for under: what the SDK's own redactor uses. */
const DECODE_DEPTH = 5;

/** The SDK's own numbers for a failure: 1 argument, 2 config, 3 scan, 4 limit, 5 internal. */
const STATUS_REASON: ReadonlyMap<unknown, "config" | "limit"> = new Map([
	[2, "config"],
	[4, "limit"],
]);

const memberOf = (value: unknown, name: string): unknown =>
	typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

/**
 * What a failure of the SDK comes to. Its message can hold the config's text or a path, so only its number and the codes of
 * Node's own loader are read.
 *
 * @internal
 */
export const reasonOf = (error: unknown): SecretEngineError["reason"] => {
	const status = memberOf(error, "status");
	if (typeof status === "number") return STATUS_REASON.get(status) ?? "scan";
	if (memberOf(error, "code") === "ERR_DLOPEN_FAILED") return "load";
	// A wrong option is a bug here, not a platform.
	if (error instanceof TypeError) return "scan";
	// The SDK's own check of the platform, and its failed `require` of the build for it: both throw before any scan.
	return "platform";
};

const failed = (error: unknown): SecretEngineError => new SecretEngineError({ reason: reasonOf(error) });

/** The SDK, imported on first use: it is an optional peer dependency, and most runs of okfit need no scanner. */
const load = Effect.tryPromise({
	try: () => import("@betterleaks/sdk"),
	catch: () => new SecretEngineError({ reason: "missing" }),
});

const make: SecretEngineShape["make"] = ({ toml, path, markers }) =>
	Effect.gen(function* () {
		const sdk = yield* load;
		const scanner = yield* Effect.acquireRelease(
			Effect.tryPromise({
				try: () =>
					sdk.createScanner({
						redact: true,
						maxDecodeDepth: DECODE_DEPTH,
						...(toml === undefined ? {} : { configToml: toml }),
						...(path === undefined ? {} : { configPath: path }),
						...(markers ? {} : { allowSignatures: [] }),
					}),
				catch: failed,
			}),
			(made) => Effect.sync(() => made.close()),
		);
		return {
			scan: (text, file) =>
				Effect.tryPromise({
					try: () => scanner.scanText(text, file === undefined ? {} : { path: file }),
					catch: failed,
				}).pipe(
					Effect.map(({ findings, summary }) => ({
						findings: findings.map(({ rule_id, location }) => ({ rule: rule_id, location })),
						skipped: text !== "" && summary.bytes_inspected === 0,
					})),
				),
		};
	});

/**
 * The Betterleaks SDK as the secret scanner. It is loaded when the first scanner is made. `validate` and `analyze`, which
 * send a credential to its provider, are never turned on.
 *
 * @public
 */
export const betterleaksLayer: Layer.Layer<never> = Layer.succeed(SecretEngine, { make });
