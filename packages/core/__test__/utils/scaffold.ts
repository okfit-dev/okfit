import { Result } from "effect";
import type { OkfitConfig } from "../../src/OkfitConfig.js";
import type { ScaffoldDefinition } from "../../src/Scaffold.js";
import { Scaffold } from "../../src/Scaffold.js";

/** `Scaffold.of` for a test that expects the definition to build: it throws the typed failure when it does not. */
export const definitionOf = (
	typeName: string,
	config: OkfitConfig,
	options: { readonly directory?: string } = {},
): ScaffoldDefinition => Result.getOrThrow(Scaffold.of(typeName, config, options));
