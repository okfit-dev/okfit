import { INTEGRITY_KEY } from "../Integrity.js";

/**
 * The frontmatter keys a scaffold may never write: `type` (the scaffold's own type) and `generated` (the config's actor
 * and the clock) are okfit's, `verified` and the integrity block are a human's and `okfit sync`'s. The config refuses a
 * declaration that sets one, and `Scaffold.render` leaves one out of a definition built in code.
 */
export const SCAFFOLD_RESERVED_KEYS: ReadonlyArray<string> = ["type", "generated", "verified", INTEGRITY_KEY];
