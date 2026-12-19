/**
 * The message of the finding a check's failed run leaves: `check "<id>" failed: <what it said>`. The runner builds it and
 * {@link isCheckFailure} recognises it, so the text is spelled in this one place; a front end folds the findings that
 * say the same (`foldCheckFailures`) only after it has narrowed a report to the documents it was asked about.
 *
 * @internal
 */
export const checkFailureMessage = (id: string, text: string): string => `check "${id}" failed: ${text}`;

/** Whether `message` is the text of {@link checkFailureMessage}. @internal */
export const isCheckFailure = (message: string): boolean => /^check "[^"]*" failed: /.test(message);
