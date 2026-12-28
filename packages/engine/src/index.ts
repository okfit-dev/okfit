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
	CheckStatusEntry,
	CheckStatusName,
	ConfigSourceState,
	describeChecks,
	describeConfigStates,
} from "./checks/status.js";
export { CitedReason } from "./cited/files.js";
export type { CitedRecord, NotRecorded } from "./cited/record.js";
export { citedDigests, notRecordedText } from "./cited/record.js";
export type { CitedChange, CitedReview } from "./cited/review.js";
export { citedReview } from "./cited/review.js";
export type { CitedSignal } from "./cited/signal.js";
export { CitedState, citedFor, citedSignals } from "./cited/signal.js";
export { absenceOf } from "./config/absence.js";
export type { ReadOnlySource } from "./config/access.js";
export {
	READ_ONLY_BY_CONFIG,
	READ_ONLY_BY_REPOSITORY,
	assertFilesWritable,
	assertWritable,
	readOnlyNames,
	readOnlySource,
	writableOf,
} from "./config/access.js";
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
export type { BundleView } from "./config/deciding.js";
export { decidingView } from "./config/deciding.js";
export type { EnclosingCheckout, ReadOnlyCheckout } from "./config/enclosing.js";
export { enclosingCheckout } from "./config/enclosing.js";
export { machineConfigPaths, provideConfig } from "./config/layer.js";
export type { ConfigSourceInfo } from "./config/local.js";
export { localConfigPath } from "./config/local.js";
export { localTrackedFindings } from "./config/localTracked.js";
export type { ProcessOwnerValue } from "./config/owner.js";
export { HostRestriction, ProcessOwner, processOwnerOf } from "./config/owner.js";
export type { ProfileProse } from "./config/prose.js";
export { isProfileProse } from "./config/prose.js";
export { repositoryTrustFor } from "./config/repositoryTrust.js";
export type { ResolveProjectConfigInput, ResolvedProjectConfig } from "./config/resolve.js";
export { profileLabel, resolveProjectConfig } from "./config/resolve.js";
export type { ConfigServices, ConfigServicesOptions } from "./config/services.js";
export { configServicesLayer } from "./config/services.js";
export type {
	BundleAbsence,
	BundleCeiling,
	BundleEntry,
	BundleSet,
	BundleState,
	CeilingHeld,
	CeilingScope,
	CheckoutEntry,
	PathPlacement,
	ReferenceRoot,
	UnsettledCheckouts,
} from "./config/set.js";
export {
	BundleSetConfigError,
	UnknownBundleError,
	belongsToCodeRepository,
	ceilingOver,
	describesOwnBundle,
	ownNameFromDirectory,
	placePaths,
	resolveBundleSet,
	selectBundles,
} from "./config/set.js";
export { mergeResolvedConfig } from "./config/severityLayers.js";
export { classifyLink } from "./confinement.js";
export type { ContextResult, ContextRunOptions } from "./context/run.js";
export { runContext } from "./context/run.js";
export { FrontmatterEdits, UnsupportedFrontmatterError } from "./edits/FrontmatterEdits.js";
export type { ConfigLocation, ConfigRole, Rejection, SourceState } from "./engine/configFiles.js";
export type { Engine, EngineFolderServices, EngineOptions, EngineServices } from "./engine/Engine.js";
export { makeEngine } from "./engine/Engine.js";
export type {
	BundleOutcome,
	EngineBundle,
	EngineChange,
	EngineEvent,
	EngineOutcome,
	FailurePhase,
	FailureSite,
	FolderError,
	FolderInput,
	FolderState,
} from "./engine/events.js";
export { describeFolderError } from "./engine/failureSite.js";
export type { ProjectFolderOptions } from "./engine/projectFolder.js";
export { projectFolder } from "./engine/projectFolder.js";
export { openDocuments, resolveFolderSet, runEntries } from "./engine/run.js";
export {
	BundleReadOnlyError,
	ConfigMalformedError,
	ConfigPathNotFoundError,
	DocumentPathError,
	FixWriteError,
	InitOverwriteError,
	MigrationWriteError,
	MoveError,
	MoveWriteError,
	NewError,
	QueryConceptNotFoundError,
	QuerySelectionError,
	QueryUnknownVocabularyError,
	SyncPlanStaleError,
	SyncPublicationConflictError,
	TargetResolutionError,
	VerifyConceptNotFoundError,
	VerifyContentUnhashableError,
	VerifyNotCurrentError,
	VerifyNothingToRevokeError,
	VerifySelectionError,
	VerifyStatusUnknownError,
	VerifyUnsupportedFrontmatterError,
} from "./errors.js";
export { describeFailure } from "./failureText.js";
export type { AppliedFixes, ApplyFixesOptions } from "./fixes/apply.js";
export { applyFixes } from "./fixes/apply.js";
export { unknownFixCodes } from "./fixes/codes.js";
export type { FixRounds, FixableFile, PlannedFix } from "./fixes/plan.js";
export { planFixes } from "./fixes/plan.js";
export type { RefusedFix } from "./fixes/write.js";
export type { CodeHold, ProfileGrantView, ProfileHeld, ProfileStanding } from "./grants/held.js";
export { HeldReason, ProfileGrantState } from "./grants/held.js";
export type { GrantLookup, GrantOverrideValue, ProfileGrantsValue } from "./grants/reference.js";
export {
	GrantOverride,
	ProfileGrants,
	grantsNothing,
	ignoredRootsNote,
	parseTrustedRoots,
	profileGrantsFromFile,
	profileGrantsLayer,
	profileGrantsPath,
} from "./grants/reference.js";
export type { GrantRead, MergedGrant, PinnedProfile, ProfileGrantsFile } from "./grants/store.js";
export {
	GRANTS_FILE_NAME,
	GrantStoreError,
	MAX_GRANTS,
	MAX_GRANTS_BYTES,
	MAX_GRANT_PROFILES,
	ProfileGrant,
	readGrants,
} from "./grants/store.js";
export type { TrustInput, TrustPlan, TrustProfile } from "./grants/trust.js";
export { TrustError, trustErrorOf } from "./grants/trust.js";
export type { ProfileCodeTrust, ProfileCodeTrustInput } from "./grants/trustLayer.js";
export { profileCodeTrust } from "./grants/trustLayer.js";
/**
 * The grant writers, for the okfit CLI alone: they check nothing about who asks, so the build strips these exports from the published declarations.
 *
 * @internal
 */
export {
	applyTrust,
	planTrust,
	pruneGrants,
	recordGrant,
	removeAllGrants,
	removeGrant,
} from "./grants/writers.js";
export type { ConceptRef, SetGraph, SetGraphEdge, SetGraphOptions, SetGraphResult } from "./graph/runSet.js";
export { runSetGraph } from "./graph/runSet.js";
export type { GitignoreStep } from "./init/gitignore.js";
export { LOCAL_CONFIG_IGNORE_PATTERNS, ensureConfigFileIgnored, ensureLocalConfigIgnored } from "./init/gitignore.js";
export type { ScaffoldFile, ScaffoldLayout, ScaffoldOptions } from "./init/scaffold.js";
export {
	CONFIG_RELATIVE_PATH,
	configValue,
	files,
	knowledgeRepoTargets,
	projectFrom,
	targetPaths,
} from "./init/scaffold.js";
export type { MigrationCode, MigrationFinding, MigrationFixKind } from "./migrate/findings.js";
export type { ApplyMigrationFixesOptions, MigrationFixOptions, MigrationFixPlan } from "./migrate/fix.js";
export { applyMigrationFixes, planMigrationFixes } from "./migrate/fix.js";
export type { MigrationRefusal, MigrationRefusalCause } from "./migrate/refusals.js";
export { migrationRefusalText } from "./migrate/refusals.js";
export type { CheckoutDeclaration } from "./mounts/declare.js";
export {
	CheckoutConfigChangedError,
	CheckoutConfigGoneError,
	CheckoutConfigIoError,
	CheckoutConfigLockedError,
	DeclareCheckoutError,
	declarationHoldsCredential,
	declareCheckout,
	declareCheckoutText,
	validateDeclaration,
} from "./mounts/declare.js";
export type { MountAction, MountOutcome, MountSkipReason, MountSpec, MountState } from "./mounts/plumbing.js";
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
export type { LeftReason, LeftReference, OtherBundleEdits } from "./move/across.js";
export type { MoveEdit } from "./move/edits.js";
export type { MovePlan, PlanError, PlanMoveOptions, RunMoveOptions } from "./move/run.js";
export { planMove, runMove } from "./move/run.js";
export type { NewFailure, NewPlan, PlanNewOptions, RunNewOptions } from "./new/run.js";
export { planNew, runNew } from "./new/run.js";
export type { DocumentInput } from "./overlay/documents.js";
export { provideDocuments, resolveDocumentPath } from "./overlay/documents.js";
export { OkfitPlatform } from "./platform.js";
export type { Composition, DeclaredCodes, DeclaredPlugin } from "./plugins/compose.js";
export type { PluginGate, PluginRun } from "./plugins/gate.js";
export { pluginRun } from "./plugins/gate.js";
export type { LoadedPlugin, PluginOrigin, PluginSource } from "./plugins/load.js";
export { PluginRejected, loadPlugin } from "./plugins/load.js";
export type {
	PluginOutcome,
	PluginRefusal,
	PluginResolverShape,
	PluginScope,
	PluginSources,
} from "./plugins/resolver.js";
export { PluginResolver } from "./plugins/resolver.js";
export type { ProfileRefusal, ProfileSourceNote, ProfileSources } from "./profiles/external.js";
export {
	MANIFEST_FILE,
	MAX_MANIFEST_BYTES,
	MAX_MODULE_BYTES,
	PROFILE_IMPORT_LIMIT,
	PROFILE_IMPORT_TIMEOUT,
} from "./profiles/external.js";
export type {
	LoadedProfile,
	ProfileCodeState,
	ProfileOrigin,
	ProfileSource,
} from "./profiles/load.js";
export { ProfileRejected, loadProfile } from "./profiles/load.js";
export type { BuiltinProfile, ProfileResolverShape } from "./profiles/resolver.js";
export { ProfileResolver } from "./profiles/resolver.js";
export type { RuleModule } from "./profiles/ruleModule.js";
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
export type { BundleRow, BundleRowsOptions } from "./render/bundleRows.js";
export { bundleRows } from "./render/bundleRows.js";
export { BundlesEnvelope, bundlesEnvelope } from "./render/bundles.js";
export type { ProfileDescription } from "./render/context.js";
export {
	ContextCode,
	ContextEnvelope,
	ContextOrigin,
	ContextProfileGrant,
	ContextProfileHeld,
	ContextProfileSource,
	ContextScaffold,
	ContextScaffoldOption,
	ContextShape,
	ContextShapeSection,
	ContextStyle,
	ContextTag,
	ContextTrust,
	ContextType,
	contextEnvelope,
	describeProfile,
} from "./render/context.js";
export type { Distribution } from "./render/distribution.js";
export { forDiagnostics } from "./render/exit.js";
export { foldCheckFailures } from "./render/failures.js";
export { TrustEnvelope, TrustGrantRow, trustEnvelope, trustGrantRow } from "./render/grants.js";
export { GraphEnvelope, graphSetEnvelope } from "./render/graph.js";
export {
	JsonBundle,
	JsonConfigSource,
	JsonDiagnostic,
	JsonEnvelope,
	JsonErrorEnvelope,
	JsonFixes,
	JsonLintFixes,
	JsonRepository,
	JsonSecrets,
	jsonError,
	setDiagnostics,
} from "./render/json.js";
export { ContextMarkdownRule, ContextMarkdownRuleOverride } from "./render/markdownRules.js";
export { MoveEnvelope, moveEnvelope } from "./render/move.js";
export { NewEnvelope, newEnvelope } from "./render/new.js";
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
export type { SecurityStatusInput } from "./render/security.js";
export {
	PluginHooks,
	SecurityBundle,
	SecurityBundleSecrets,
	SecurityProfileCode,
	SecuritySecrets,
	SecurityStatus,
	pluginHooksOf,
	securityStatus,
} from "./render/security.js";
export type { CollectSetOptions, CollectedSet } from "./render/set.js";
export { collectSet, describeBundle, describeListed, setEnvelope, setLevelFindings } from "./render/set.js";
export type { RenderedDiagnostic } from "./render/sort.js";
export { collect, sort } from "./render/sort.js";
export type { DiagnosticSource } from "./render/source.js";
export { KNOWN_SOURCES, ReportSource } from "./render/source.js";
export { MalformedStaleItem, StaleEnvelope, StaleItem, staleEnvelope, staleSetReport } from "./render/stale.js";
export { PublicationEnvelope, SyncEnvelope, syncEnvelope } from "./render/sync.js";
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
export type { RepositoryFiles, UnreadRepositoryFile } from "./repository/files.js";
export {
	RepositoryFilesError,
	lintsRepositoryFiles,
	repositoryCandidate,
	repositoryFiles,
} from "./repository/files.js";
export type { FixRepositoryOptions, RepositoryFixes } from "./repository/fix.js";
export { fixRepository } from "./repository/fix.js";
export { MarkdownImportError, importMarkdownlint, markdownlintToToml } from "./repository/importMarkdownlint.js";
export type { RepositoryLinter, TextLinter, UnjudgedText } from "./repository/lint.js";
export { repositoryLinter, textLinter } from "./repository/lint.js";
export type { RepositoryRun } from "./repository/run.js";
export { isRepositoryFileTooLarge, lintRepository } from "./repository/run.js";
export { betterleaksLayer } from "./secrets/betterleaks.js";
export type { SecretsConfigProblem } from "./secrets/config.js";
export type { AskSecrets, DescribeSecretsInput } from "./secrets/describe.js";
export { describeSecrets, openSecrets, secretsNote, secretsReason } from "./secrets/describe.js";
export type {
	EngineFinding,
	EngineScan,
	SecretEngineOptions,
	SecretEngineScanner,
	SecretEngineShape,
} from "./secrets/engine.js";
export { SecretEngine, SecretEngineError } from "./secrets/engine.js";
export { SECRET_MASK, maskSecrets } from "./secrets/mask.js";
export type { SecretsPolicy } from "./secrets/policy.js";
export type { ScannerLocation } from "./secrets/position.js";
export type { BundleSecrets, SecretsBundle, SecretsReader } from "./secrets/reader.js";
export { makeSecretsReader } from "./secrets/reader.js";
export type { SecretsProblem, SecretsStatus } from "./secrets/scanner.js";
export { conceptFor } from "./session/concept.js";
export type { DiagnosticsByFile } from "./session/diff.js";
export type { RevalidateError, RevalidateTier } from "./session/tier.js";
export type {
	SettleMode,
	SettleNext,
	SettleOptions,
	SettleOutcome,
	SettleRefusalCode,
	SettleReport,
} from "./settle/index.js";
export {
	REASONS,
	REASON_NEXT,
	SettleDropRefusalCode,
	backupTopic,
	settleCheckouts,
	settleNext,
	signInBackground,
} from "./settle/index.js";
export type { StaleRunOptions, StaleRunResult } from "./stale/run.js";
export { runStale } from "./stale/run.js";
export type {
	CarriedEdits,
	ConflictedPath,
	ContributionRulesOptions,
	HeadChecks,
	InFlightEntry,
	InFlightFile,
	InFlightState,
	RetiredCommit,
	SubmitOptions,
	SubmitOutcome,
	SubmitOutcomeOf,
	SubmitSettled,
	TreeFinding,
	TreeVerdict,
} from "./submit/index.js";
export {
	CheckoutLockProcess,
	InFlightRecord,
	InFlightRecordError,
	SubmitGitHub,
	SubmitRefusal,
	SubmitRefusalCode,
	contributionRules,
	isTopic,
	submitCheckouts,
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
export { syncSkipText } from "./sync/skipText.js";
export type { StagedSecrets } from "./sync/stagedSecrets.js";
export { stagedSecrets } from "./sync/stagedSecrets.js";
export type { StampConceptsOptions, StampedConcept, StampedConcepts } from "./sync/stamp.js";
export { stampConcepts } from "./sync/stamp.js";
export type { PendingWrite } from "./sync/write.js";
export type { ResolvedTarget } from "./targets/resolve.js";
export { Targets } from "./targets/resolve.js";
export { telemetryRequested } from "./telemetry.js";
export { telemetryOffLine } from "./telemetryOff.js";
export type { ContextTrustOptions } from "./trust/run.js";
export { runContextTrust } from "./trust/run.js";
export type {
	BundleLoad,
	LoadedSet,
	ReferenceContext,
	ReferenceResolution,
	ReferenceValue,
} from "./validate/references.js";
export { loadEach, loadSet, referenceContextFor, referenceValues, resolveReference } from "./validate/references.js";
export type { RunOptions, RunResult } from "./validate/run.js";
export { Now, run } from "./validate/run.js";
export type { BundleRun, SetRunOptions, SetRunResult } from "./validate/runSet.js";
export { runSet } from "./validate/runSet.js";
export type { ChangeSince } from "./verify/diff.js";
export { changeSince } from "./verify/diff.js";
export type { PlanVerifySetOptions, VerifyBundlePlan, VerifyRefusalReason, VerifySetPlan } from "./verify/plan.js";
export { failureExitCode, planVerifySet, writerFailureReason } from "./verify/plan.js";
export type {
	PickerCandidatesOptions,
	RevokeIdsOptions,
	RevokeOptions,
	RowPreview,
	VerifyBatchOptions,
	VerifyBatchSkipReason,
	VerifyIdsOptions,
	VerifyOptions,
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
export type { NotCurrentDetail, PickerCandidate, VerifySkip } from "./verify/select.js";
export { ENGINE_VERSION } from "./version.js";
