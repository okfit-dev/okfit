import { UntrustedText } from "@effected/kit";
import { ToolFailure, ToolRefusal } from "@effected/mcp-kit";
import { Effect } from "effect";
import type { ToolContext } from "./servedSet.js";
import { markRemoved } from "./untrustedText.js";

/**
 * Whose config declares the names: the project's own, or the mounted bundle's. A mounted name is held to the bundle
 * name pattern when the set loads, so cleaning and cutting it here is defence in depth, not a repair.
 */
const configOf = (ctx: Pick<ToolContext, "own" | "name">): string =>
	ctx.own
		? "this project's okfit config"
		: `the okfit config of bundle "${ToolFailure.truncate(UntrustedText.verbatim(ctx.name))}"`;

/**
 * Deviation from the brief's literal snippet: `message` is composed through
 * `ToolFailure.message` (`@effected/mcp-kit`), and the raw message embeds the
 * full `valid` list rather than leaving it only on the schema's `valid`
 * field — a declared typed failure under `failureMode: "error"` never
 * reaches the wire with `structuredContent` (B1's finding), so `valid`
 * would otherwise be unreachable to a real caller reading only
 * `content[0].text`.
 *
 * @internal
 */
export const unknownName = (
	kind: "type" | "tag",
	requested: string,
	valid: ReadonlyArray<string>,
	ctx: Pick<ToolContext, "own" | "name">,
) => {
	const remediation = {
		hint: "Use one of the listed type names, or call describe_vocabulary.",
		suggestedTool: "describe_vocabulary",
	};
	const rawMessage = `"${ToolFailure.truncate(requested)}" is not a ${kind} declared by ${configOf(ctx)}. Valid ${kind}s: ${ToolFailure.truncate(valid.map((name) => ToolFailure.truncate(UntrustedText.verbatim(name))).join(", "), ToolFailure.ENGINE_ECHO_LIMIT)}.`;
	return ToolRefusal.refuse(rawMessage, remediation);
};

/** How many colliding keys the refusal writes out; the rest are counted. */
const COLLISION_SHOWN = 5;

/**
 * The declared key a requested name stands for. An agent only ever sees a vocabulary name cleaned by `UntrustedText.verbatim`
 * (`describe_vocabulary`, the refusal below), so the request is matched against the cleaned declared names. A declared
 * key that is exactly the request wins over one that only cleans to it. A request that matches nothing is left as it
 * is for the engine to refuse. Two declared keys that clean to the request, neither exact, are a true collision: the
 * request cannot say which was meant, so it is refused naming the first few, written with every character
 * `UntrustedText.verbatim` removes as a `<U+XXXX>` marker (`markRemoved`), and a count of the rest.
 *
 * @internal
 */
export const declaredKey = (
	kind: "type" | "tag",
	declared: Readonly<Record<string, unknown>> | undefined,
	requested: string,
	ctx: Pick<ToolContext, "own" | "name">,
): Effect.Effect<string, ToolRefusal> => {
	const keys = Object.keys(declared ?? {});
	if (keys.includes(requested)) return Effect.succeed(requested);
	const matches = keys.filter((key) => UntrustedText.verbatim(key) === requested);
	if (matches.length < 2) return Effect.succeed(matches[0] ?? requested);
	const shown = matches.slice(0, COLLISION_SHOWN).map((key) => `"${markRemoved(key)}"`);
	const more = matches.length - shown.length;
	const named = `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
	return Effect.fail(
		ToolRefusal.refuse(
			`"${ToolFailure.truncate(requested)}" is ambiguous: ${configOf(ctx)} declares ${named}, which read the same once their hidden characters are removed.`,
			{
				// No suggested tool: `describe_vocabulary` lists the colliding names alike, so it cannot tell them apart.
				hint: `Rename one of the ${kind} keys in that config so the names differ. A client reads only the cleaned name, so it cannot choose between them.`,
			},
		),
	);
};
