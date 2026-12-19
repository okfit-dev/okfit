/**
 * The okfit engine: config discovery and the validate, verify, sync, init
 * and context programs shared by the okfit CLI and the okfit MCP server.
 *
 * @packageDocumentation
 */

// OkfitPlatform's services, re-exported so a front end's inferred command types
// can name them through this package (TS 7.1 TS2883).
export type { AppDirs, Xdg, XdgEnvError } from "@effected/xdg";
export type { DescribeChecksInput } from "./checks/status.js";
export {
	CheckLastRun,
	CheckStatusEntry,
	ConfigSourceState,
	describeChecks,
	describeConfigStates,
} from "./checks/status.js";
export { assertWritable, readOnlySource, writableOf } from "./config/access.js";
export type { DiscoveredConfig } from "./config/anchor.js";
export { resolveBundleRoot, resolveProjectRoot } from "./config/anchor.js";
export { escapeText } from "./config/boundary.js";
export type { BundleChoice, BundlePathChoice } from "./config/choose.js";
export { bundleForPath, chooseBundle } from "./config/choose.js";
export type {
	ContextBundle,
	ContextCheckout,
	ContextSetOptions,
	ContextSetResult,
	ContextSubmit,
} from "./config/contextBundles.js";
export { applyCheckoutReports, runContextSet } from "./config/contextBundles.js";
export { buildConfigLayer, provideConfig } from "./config/layer.js";
export type { ConfigSourceInfo } from "./config/local.js";
export { localConfigPath } from "./config/local.js";
export { localTrackedFindings } from "./config/localTracked.js";
export { repositoryTrustFor } from "./config/repositoryTrust.js";
export type { ResolveProjectConfigInput, ResolvedProjectConfig } from "./config/resolve.js";
export { DEFAULT_PROFILE_NAME, resolveProjectConfig } from "./config/resolve.js";
export type {
	BundleEntry,
	BundleSet,
	BundleState,
	CheckoutEntry,
	OwnBundlePlacement,
	PathPlacement,
	ReferenceRoot,
} from "./config/set.js";
export {
	BundleSetConfigError,
	UnknownBundleError,
	describesOwnBundle,
	placeOwnBundle,
	placePaths,
	resolveBundleSet,
	selectBundles,
} from "./config/set.js";
export type { LinkClassification } from "./confinement.js";
export { classifyLink, escapesBundle, escapesRoot } from "./confinement.js";
export type { ContextResult, ContextRunOptions } from "./context/run.js";
export { runContext } from "./context/run.js";
export { FrontmatterEdits, UnsupportedFrontmatterError } from "./edits/FrontmatterEdits.js";
export type { ConfigLocation, ConfigRole, Rejection, SourceState } from "./engine/configFiles.js";
export type { Engine, EngineFolderServices, EngineOptions, EngineServices } from "./engine/Engine.js";
export { makeEngine } from "./engine/Engine.js";
export type {
	BundleInputs,
	BundleOutcome,
	EngineBundle,
	EngineChange,
	EngineEvent,
	EngineOutcome,
	FailureSite,
	FolderError,
	FolderInput,
	FolderState,
} from "./engine/events.js";
export { openDocuments, resolveFolderSet, runEntries } from "./engine/run.js";
export {
	BundleReadOnlyError,
	ConfigMalformedError,
	ConfigPathNotFoundError,
	DocumentPathError,
	InitOverwriteError,
	MigrationWriteError,
	MoveError,
	QueryConceptNotFoundError,
	QuerySelectionError,
	QueryUnknownVocabularyError,
	SyncPlanStaleError,
	SyncPublicationConflictError,
	TargetFailure,
	TargetResolutionError,
	VerifyConceptNotFoundError,
	VerifyContentUnhashableError,
	VerifyNotCurrentError,
	VerifyNothingToRevokeError,
	VerifySelectionError,
	VerifyStatusUnknownError,
	VerifyUnsupportedFrontmatterError,
} from "./errors.js";
export type { ExternalReferencesShape } from "./external/ExternalReferences.js";
export { ExternalReferences, ReferenceCheck, ReferenceState } from "./external/ExternalReferences.js";
export { describeFailure } from "./failureText.js";
export type { GraphRunOptions, GraphRunResult } from "./graph/run.js";
export { runGraph } from "./graph/run.js";
export type { ConceptRef, SetGraph, SetGraphEdge, SetGraphOptions, SetGraphResult } from "./graph/runSet.js";
export { runSetGraph } from "./graph/runSet.js";
export type { GitignoreStep } from "./init/gitignore.js";
export {
	LOCAL_CONFIG_IGNORE_COMMENT,
	LOCAL_CONFIG_IGNORE_PATTERNS,
	ensureConfigFileIgnored,
	ensureLocalConfigIgnored,
} from "./init/gitignore.js";
export type { ScaffoldFile, ScaffoldOptions } from "./init/scaffold.js";
export {
	CONFIG_RELATIVE_PATH,
	KNOWLEDGE_REPO_CONFIG,
	configValue,
	files,
	knowledgeRepoTargets,
	targetPaths,
} from "./init/scaffold.js";
export type { MigrationCode, MigrationFinding, MigrationFixKind } from "./migrate/findings.js";
export { migrationFindings } from "./migrate/findings.js";
export type { MigrationFixOptions, MigrationFixPlan } from "./migrate/fix.js";
export { applyMigrationFixes, planMigrationFixes } from "./migrate/fix.js";
export type { CheckoutDeclaration } from "./mounts/declare.js";
export {
	CheckoutConfigChangedError,
	CheckoutConfigGoneError,
	CheckoutConfigIoError,
	CheckoutConfigLockedError,
	DeclareCheckoutCode,
	DeclareCheckoutError,
	RESERVED_CHECKOUT_NAMES,
	declarationHoldsCredential,
	declareCheckout,
	declareCheckoutText,
	validateDeclaration,
} from "./mounts/declare.js";
export type {
	MountAction,
	MountOutcome,
	MountSkipReason,
	MountSpec,
	MountState,
} from "./mounts/plumbing.js";
export { MountGitError, MountPlumbing } from "./mounts/plumbing.js";
export type { CheckoutGit, CheckoutReport, CheckoutReportState } from "./mounts/run.js";
export {
	ProjectGitError,
	UnknownCheckoutError,
	adviseCheckouts,
	inspectCheckouts,
	mountCheckouts,
	mountUrl,
	updateCheckouts,
} from "./mounts/run.js";
export type { Reference, ReferenceSource, UnlocatableReference } from "./move/references.js";
export { referencesOf, rewriteReference } from "./move/references.js";
export type { MovePlan, PlanError, PlanMoveOptions, RunMoveOptions } from "./move/run.js";
export { planMove, runMove } from "./move/run.js";
export type { MarkdownSources } from "./move/sources.js";
export { readMarkdownSources } from "./move/sources.js";
export type { DocumentInput } from "./overlay/documents.js";
export { provideDocuments, resolveDocumentPath } from "./overlay/documents.js";
export type { OverlayDocument, OverlayDocumentsShape } from "./overlay/layer.js";
export { OverlayDocuments, layerOverlayFileSystem, makeOverlayFileSystem } from "./overlay/layer.js";
export { OkfitPlatform } from "./platform.js";
export { legacyBuiltins } from "./profiles/legacy.js";
export type {
	LegacyParts,
	LoadedProfile,
	ProfileCodeState,
	ProfileOrigin,
	ProfileSource,
} from "./profiles/load.js";
export { ProfileRejected, loadProfile } from "./profiles/load.js";
export type { BuiltinProfile, ProfileResolverShape } from "./profiles/resolver.js";
export { ProfileResolver } from "./profiles/resolver.js";
export type {
	BundleConcept,
	ConceptFilter,
	ConceptLink,
	ConceptNeighbor,
	SetConceptMember,
	SetConceptNeighbor,
	SetNeighbors,
} from "./query/ConceptQuery.js";
export { ConceptQuery } from "./query/ConceptQuery.js";
export type { BundlesCheckout, BundlesCheckoutGit } from "./render/bundles.js";
export { BundlesEnvelope, bundlesEnvelope } from "./render/bundles.js";
export {
	ContextBundleEnvelope,
	ContextCheckoutEnvelope,
	ContextEnvelope,
	ContextField,
	ContextFieldValue,
	ContextTag,
	ContextTrust,
	ContextType,
	contextEnvelope,
} from "./render/context.js";
export type { Distribution } from "./render/distribution.js";
export { DistributionField } from "./render/distribution.js";
export type { Tally } from "./render/exit.js";
export { forDiagnostics, tally } from "./render/exit.js";
export {
	GraphCrossEdgeEnvelope,
	GraphEdgeEnvelope,
	GraphEnvelope,
	GraphNodeEnvelope,
	GraphSummary,
	graphEnvelope,
	graphSetEnvelope,
} from "./render/graph.js";
export {
	JsonBundle,
	JsonConfigSource,
	JsonDiagnostic,
	JsonEnvelope,
	JsonErrorEnvelope,
	JsonFixes,
	JsonSummary,
	SetDiagnosticsField,
	json,
	jsonError,
	setDiagnostics,
} from "./render/json.js";
export { MoveEnvelope, moveEnvelope } from "./render/move.js";
export { UNTRUSTED_LINE_CAP, plainLine, untrustedLine } from "./render/plainLine.js";
export {
	ConceptSummary,
	QueryGetEnvelope,
	QueryLink,
	QueryListEnvelope,
	QueryNeighbor,
	QueryNeighborsEnvelope,
	TrustDrift,
	queryGetEnvelope,
	queryListEnvelope,
	queryNeighborsEnvelope,
	rawStatusOf,
	signalFor,
	toConceptSummary,
	toTrustDrift,
} from "./render/query.js";
export type { CollectedSet } from "./render/set.js";
export { collectSet, describeBundle, setEnvelope, setLevelFindings } from "./render/set.js";
export type { DiagnosticSource, RenderedDiagnostic } from "./render/sort.js";
export { collect, sort } from "./render/sort.js";
export {
	MalformedStaleItem,
	StaleEnvelope,
	StaleItem,
	StaleSummary,
	staleEnvelope,
	staleSetEnvelope,
	staleSetReport,
} from "./render/stale.js";
export {
	PublicationEnvelope,
	SyncBundleEnvelope,
	SyncEnvelope,
	SyncModeEnvelope,
	syncEnvelope,
} from "./render/sync.js";
export type { VerifyEnvelopeRefusalReason } from "./render/verify.js";
export {
	RevokeEnvelope,
	VerifyBatchEnvelope,
	VerifyEnvelope,
	refusedBatchEnvelope,
	revokeEnvelope,
	verifyBatchEnvelope,
	verifyEnvelope,
} from "./render/verify.js";
export { conceptFor } from "./session/concept.js";
export type { DiagnosticsByFile } from "./session/diff.js";
export { withFallbackRange } from "./session/range.js";
export type { RevalidateError, RevalidateTier } from "./session/tier.js";
export type {
	SettleMode,
	SettleNext,
	SettleOptions,
	SettleOutcome,
	SettleRefusalCode,
	SettleReport,
} from "./settle/index.js";
export { REASONS, REASON_NEXT, settleCheckouts, settleNext, signInBackground } from "./settle/index.js";
export type { StaleRunOptions, StaleRunResult } from "./stale/run.js";
export { runStale } from "./stale/run.js";
export type {
	CheckoutEdits,
	ConflictedPath,
	ContributionRulesOptions,
	HeadChecks,
	InFlightEntry,
	InFlightFile,
	InFlightState,
	PullRequestStanding,
	PullRequestState,
	RetiredCommit,
	RulesCheck,
	RulesMismatch,
	RulesSummary,
	SettleStanding,
	Signing,
	SubmitOptions,
	SubmitOutcome,
	SubmitOutcomeOf,
	SubmitPolicy,
	SubmitSettled,
	TreeFinding,
	TreeVerdict,
} from "./submit/index.js";
export {
	CheckoutLockProcess,
	InFlightRecord,
	InFlightRecordError,
	ReplayConflict,
	SubmitGitHub,
	SubmitRefusal,
	SubmitRefusalCode,
	branchFor,
	checkRules,
	classify,
	collectEdits,
	contributionRules,
	isTopic,
	matchesNeedsApproval,
	policyOf,
	readRules,
	resolveSigning,
	resolveToken,
	submitCheckouts,
	verifyTree,
	withReplayTree,
} from "./submit/index.js";
export { NotAPublicationError, PublicationNotFoundError, stampPublication } from "./sync/publication.js";
export type {
	SyncClockBehind,
	SyncMode,
	SyncModeResult,
	SyncOptions,
	SyncPlan,
	SyncResult,
	SyncSkip,
} from "./sync/run.js";
export { SkipReason, applySyncPlan, planSync, runSync } from "./sync/run.js";
export type { PendingWrite } from "./sync/write.js";
export type { ResolvedTarget } from "./targets/resolve.js";
export { Targets } from "./targets/resolve.js";
export { telemetryRequested } from "./telemetry.js";
export { telemetryOffLine } from "./telemetryOff.js";
export type { ContextTrustOptions } from "./trust/run.js";
export { runContextTrust } from "./trust/run.js";
export type { LoadedSet, ReferenceContext, ReferenceResolution, ReferenceValue } from "./validate/references.js";
export {
	loadSet,
	referenceContextFor,
	referenceValues,
	resolveReference,
} from "./validate/references.js";
export { refusedCheckoutFinding } from "./validate/refusedCheckout.js";
export type { RunOptions, RunResult } from "./validate/run.js";
export { Now, run } from "./validate/run.js";
export type { BundleRun, SetRunOptions, SetRunResult } from "./validate/runSet.js";
export { diagnosticsOf, runSet } from "./validate/runSet.js";
export type { ChangeSince } from "./verify/diff.js";
export { changeSince } from "./verify/diff.js";
export type {
	PlanVerifySetOptions,
	VerifyBundlePlan,
	VerifyRefusalReason,
	VerifySetPlan,
} from "./verify/plan.js";
export { failureExitCode, planVerifySet, writerFailureReason } from "./verify/plan.js";
export type {
	DriftInspection,
	PickerCandidatesOptions,
	RevokeIdsOptions,
	RevokeOptions,
	RevokeResult,
	VerifyBatchOptions,
	VerifyBatchResult,
	VerifyBatchSkipReason,
	VerifyIdsOptions,
	VerifyOptions,
	VerifyResult,
} from "./verify/run.js";
export {
	futureAtRefusal,
	inspectDrift,
	loadPickerCandidates,
	loadPreviews,
	loadStaleCandidates,
	runRevoke,
	runRevokeIds,
	runVerify,
	runVerifyBatch,
	runVerifyIds,
} from "./verify/run.js";
export type { AttestableSelection, NotCurrentDetail, PickerCandidate, VerifySkip } from "./verify/select.js";
export {
	notCurrentAt,
	notCurrentDetail,
	resolveBatchTypes,
	selectAttestable,
	selectPickerCandidates,
	selectStaleCandidates,
} from "./verify/select.js";
export { ENGINE_VERSION } from "./version.js";
