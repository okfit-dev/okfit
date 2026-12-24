import type { SettleOutcome, SettleReport } from "@okfit/engine";
import { Option } from "effect";

/** A `Settled` report for the checkout `kb` holding `outcomes`, every other field at its quiet value. */
export const settled = (
	outcomes: ReadonlyArray<SettleOutcome>,
	over: Partial<Extract<SettleReport, { _tag: "Settled" }>> = {},
): SettleReport => ({
	_tag: "Settled",
	checkout: "kb",
	outcomes,
	behind: 0,
	pinDrift: false,
	onFollowed: true,
	conflicted: [],
	saved: [],
	unapplied: [],
	leftover: [],
	overwrittenGenerated: [],
	...over,
});

/** One outcome of every tag, for the tables that run each through a renderer. */
export const EVERY_OUTCOME: ReadonlyArray<SettleOutcome> = [
	{ _tag: "Landed", topic: "fix-a", pr: 12 },
	{ _tag: "Repaired", topic: "fix-b", pr: 13 },
	{ _tag: "Requeued", topic: "fix-c", pr: 14 },
	{ _tag: "Waiting", topic: "fix-d", pr: 15, on: "checks" },
	{
		_tag: "NeedsResolution",
		topic: "fix-e",
		pr: 16,
		reason: "a required check failed",
		paths: ["alpha/idea.md"],
		check: Option.some("ci / test"),
	},
	{ _tag: "Withdrawn", topic: "fix-f", pr: 17, patch: "okfit-settle/fix-f-17.patch" },
	{ _tag: "NeedsForeground", topic: "fix-g", pr: 18, action: "land" },
	{ _tag: "Failed", topic: "fix-h", operation: "push", message: "boom" },
	{ _tag: "Dropped", topic: "fix-i", patch: Option.some("okfit-settle/fix-i.patch") },
	{
		_tag: "Restored",
		topic: "fix-j",
		pr: 19,
		paths: ["alpha/idea.md", "beta/idea.md"],
		conflicted: ["beta/idea.md"],
	},
];

/** Whether a text holds a C0 control character (other than a tab), DEL, or a Unicode line or paragraph separator. */
export const hasControl = (text: string): boolean =>
	[...text].some((char) => {
		const code = char.charCodeAt(0);
		return (code < 0x20 && code !== 0x09) || code === 0x7f || code === 0x2028 || code === 0x2029;
	});
