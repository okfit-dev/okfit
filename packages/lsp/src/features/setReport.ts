import { UntrustedText } from "@effected/kit";
/**
 * The findings of a bundle set itself, grouped by the file each is published on.
 *
 * @packageDocumentation
 */

import type { RenderedDiagnostic } from "@okfit/engine";
import { collect, setLevelFindings } from "@okfit/engine";
import type { Path } from "effect";
import { Option } from "effect";

import { isUnder } from "../internal/paths.js";

import type { SetResolution } from "../session/registry.js";

/** The longest set-level message sent: a checkout's refusal names a path and a reason. */
const SET_MESSAGE_CAP = 2000;

/** The key a finding no file can carry is grouped under. */
export const UNPLACED = "";

/**
 * Every set-level finding of `resolution`, and the rejections of config files in the window's record, grouped by the
 * absolute file each is published on (`""` for a finding no file can carry, which the caller logs).
 *
 * A resolved set contributes `setLevelFindings`, what its checkouts have left over (`set.unsettled`) and the issues of every entry (an `invalid` entry's refusal, a present
 * one's notes about its config, such as a profile that did not load); a failed one a single
 * `config-invalid` error on its `configPath`, on the range the failure points at when it has one. A finding goes on
 * the file it names when that file (resolved against the set's project root) is under `folder`, otherwise on the
 * consumer's config file (the project source of the set). A rejection of `rejections` belongs to the folder when its
 * file is under `folder` or is a source or an entry's config file of the set; it goes on its own file when that
 * is under `folder`, keeping the range the engine gave it, and otherwise on the consumer's config, at the file start
 * unless the rejected file is that config (the range belongs to the rejected file's text). Every message is one plain line, capped.
 *
 * @internal
 */
export const setReportFor = (
	folder: string,
	resolution: SetResolution,
	path: Path.Path,
	rejections: ReadonlyArray<RenderedDiagnostic> = [],
): ReadonlyMap<string, ReadonlyArray<RenderedDiagnostic>> => {
	const report = new Map<string, Array<RenderedDiagnostic>>();
	const seen = new Set<string>();
	/** Places `finding` on `target` once: the same file, code and message is one finding however many ways it was found. */
	const place = (target: string, finding: RenderedDiagnostic): void => {
		const key = `${finding.file}\u0000${finding.code}\u0000${finding.message}`;
		if (seen.has(key)) return;
		seen.add(key);
		const message = UntrustedText.line(finding.message, { limit: SET_MESSAGE_CAP });
		const list = report.get(target) ?? [];
		list.push({ ...finding, message });
		report.set(target, list);
	};

	/** Places a finding on a file it does not name: at the file start, since its range is a position in another file's text. */
	const placeElsewhere = (target: string, { range: _elsewhere, ...finding }: RenderedDiagnostic): void =>
		place(target, finding);

	const configFiles = new Set<string>();
	let consumerConfig = UNPLACED;
	if (resolution._tag === "Failed") {
		const target = Option.getOrElse(resolution.configPath, () => UNPLACED);
		place(target, {
			source: "core.lint",
			file: target,
			code: "config-invalid",
			severity: "error",
			message: resolution.message,
			...Option.match(resolution.range, { onNone: () => ({}), onSome: (range) => ({ range }) }),
		});
	} else {
		const { set } = resolution;
		consumerConfig = set.sources.find((source) => source.tier === "project")?.path ?? UNPLACED;
		for (const source of set.sources) configFiles.add(source.path);
		for (const entry of set.bundles) if (entry.configPath !== undefined) configFiles.add(entry.configPath);
		const findings = [
			...setLevelFindings(set, false),
			...collect([], set.unsettled?.findings ?? [], []),
			// Every entry's own findings: an `invalid` entry's refusal, and a present one's notes about its config (a profile that
			// did not load, a profile whose code did not run, a key in the wrong place), which the CLI reports in its run.
			...set.bundles.flatMap((entry) => collect([], entry.issues, [], [], entry.name)),
		];
		for (const finding of findings) {
			const named = finding.file === "" ? undefined : path.resolve(set.projectRoot, finding.file);
			if (named !== undefined && isUnder(folder, named)) place(named, finding);
			else placeElsewhere(consumerConfig, finding);
		}
	}

	for (const rejection of rejections) {
		const under = isUnder(folder, rejection.file);
		if (!under && !configFiles.has(rejection.file)) continue;
		const target = under ? rejection.file : consumerConfig;
		if (target === rejection.file) {
			place(target, rejection);
		} else {
			placeElsewhere(target, rejection);
		}
	}
	return report;
};
