/**
 * `text` with nothing VS Code would read as markup in a status item or a notification: it turns `[label](command:...)`
 * into a link there and `$(name)` into an icon, and a bundle's name or path can hold either. A tree item's label,
 * description and string tooltip are plain already.
 */
export const plainLabel = (text: string): string => text.replaceAll("](", "] (").replaceAll("$(", "$ (");
