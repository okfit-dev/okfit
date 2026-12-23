import type { ResolvedProjectConfig } from "../../src/config/resolve.js";

/** The reasons that say the switch is off, spelled out here so a change to the engine's own list fails a test. */
const OFF: ReadonlyArray<string> = ["host", "config-false", "config-unset", "not-project"];

/**
 * Whether the config's switch lets profile code run: `disallowed` when the hold that decided is the switch, else `run`, which
 * says nothing of the later holds (where the config sits, the grants, the profile's own files).
 */
export const profileCodeOf = (resolved: Pick<ResolvedProjectConfig, "codeHold">): "run" | "disallowed" =>
	resolved.codeHold !== undefined && OFF.includes(resolved.codeHold.reason) ? "disallowed" : "run";
