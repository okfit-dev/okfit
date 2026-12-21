/**
 * Why `value` holds a control character, or `undefined` when it holds none: a C0 character (newline, ESC and NUL
 * included), DEL, a C1 character, or the line and paragraph separators U+2028 and U+2029. A path with one is never a
 * real directory name here, and the agent plugin tells paths to a model, so a config must not carry one.
 */
export const controlCharacterProblem = (value: string): string | undefined => {
	for (const char of value) {
		const code = char.codePointAt(0) as number;
		if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
			return `contains a control character (U+${code.toString(16).toUpperCase().padStart(4, "0")})`;
		}
	}
	return undefined;
};
