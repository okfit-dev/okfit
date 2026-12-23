import { UntrustedText } from "@effected/kit";

/** The longest line of another repository's text the extension shows, as the server cuts its own. */
const LINE_CAP = 500;

/**
 * `text` as one line with no control, bidi or hidden character, for a tree item's label, description or tooltip, which VS
 * Code shows as they are. The server cleans what it names and describes, but not a root, nor what an older server sends.
 */
export const plainLine = (text: string): string => UntrustedText.line(text, { limit: LINE_CAP });

/**
 * {@link plainLine} with nothing VS Code would read as markup in a status item, a notification or a quick pick: it turns
 * `[label](command:...)` into a link and `$(name)` into an icon there, and a bundle's name or path can hold either. The
 * hidden characters go first, so none is left to keep the two halves of a link apart until it is shown.
 */
export const plainLabel = (text: string): string => plainLine(text).replaceAll("](", "] (").replaceAll("$(", "$ (");
