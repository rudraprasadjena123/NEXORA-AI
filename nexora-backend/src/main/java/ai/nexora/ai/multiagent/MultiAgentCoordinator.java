package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.ExecutionBudgetGuard.Decision;
import ai.nexora.ai.multiagent.ExecutionPlan.MultiAgentRequest;
import ai.nexora.ai.multiagent.ExecutionPlan.Plan;
import ai.nexora.ai.multiagent.ExecutionPlan.PlannedSlot;
import ai.nexora.ai.multiagent.ExecutionPlan.PlannedStage;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.FinalizationPayload;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.SessionDetail;
import ai.nexora.ai.multiagent.StageContext.ExecutionStageOrSlotContext;
import ai.nexora.ai.multiagent.StageContext.PeerArtifact;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.CancellationToken;
import ai.nexora.ai.provider.AIProvider.ProviderErrorCode;
import ai.nexora.ai.provider.AIProvider.ProviderRequest;
import ai.nexora.ai.provider.AIProvider.ProviderResponse;
import ai.nexora.ai.research.ResearchService;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.ai.router.ModelRouter.RoutingCriteria;
import ai.nexora.entity.AgentEvidenceLink;
import ai.nexora.entity.AgentExecution;
import ai.nexora.entity.MultiAgentSession;
import ai.nexora.service.QuotaService;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

/**
 * Deterministic Stage-Graph / DAG multi-agent coordinator.
 *
 * Phase 5.2 supports PARALLEL (2, 4 agents) and DEBATE (2, 4 agents).
 * Enforces:
 * - Strict user isolation via ExecutionPrincipal & MultiAgentPersistenceService.
 * - Hard limits on model calls, tokens, rounds, and wall-clock time via ExecutionBudgetGuard.
 * - 1 daily quota unit per actual model call (reserve upfront, refund unused on finish/cancel).
 * - Cost reported strictly as "unknown" / null when model prices are not seeded.
 * - Graceful partial failure handling and cooperative cancellation.
 */
@Service
public class MultiAgentCoordinator {

    private static final Logger log = LoggerFactory.getLogger(MultiAgentCoordinator.class);

    public record ExecutionResult(
            String sessionId,
            String conversationId,
            String messageId,
            MultiAgentSession.Status status,
            ExecutionStrategy strategy,
            int agentCount,
            int callsExecuted,
            int quotaCharged,
            int roundsExecuted,
            int inputTokensTotal,
            int outputTokensTotal,
            CostEstimate cost,
            String finalAnswer,
            String uncertaintyNotes,
            List<String> warnings,
            List<AgentExecution> executions,
            List<EvidenceTracer.TrackedLink> evidenceLinks,
            boolean reusedExistingSession
    ) {}

    private record SlotOutcome(
            AgentExecution execution,
            PeerArtifact artifact,
            CostEstimate cost,
            boolean invokedProvider
    ) {}

    private final ExecutionPlanBuilder planBuilder;
    private final AgentRoleRegistry roleRegistry;
    private final ModelRouter modelRouter;
    private final CostEstimatorService costEstimator;
    private final QuotaService quotaService;
    private final MultiAgentPersistenceService persistenceService;
    private final ActiveSessionRegistry activeSessionRegistry;
    private final MultiAgentProperties properties;
    @Nullable
    private final ResearchService researchService;
    private final Clock clock;
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

    @Autowired
    public MultiAgentCoordinator(
            ExecutionPlanBuilder planBuilder,
            AgentRoleRegistry roleRegistry,
            ModelRouter modelRouter,
            CostEstimatorService costEstimator,
            QuotaService quotaService,
            MultiAgentPersistenceService persistenceService,
            ActiveSessionRegistry activeSessionRegistry,
            MultiAgentProperties properties,
            @Nullable ResearchService researchService) {
        this(planBuilder, roleRegistry, modelRouter, costEstimator, quotaService,
                persistenceService, activeSessionRegistry, properties, researchService, Clock.systemUTC());
    }

    public MultiAgentCoordinator(
            ExecutionPlanBuilder planBuilder,
            AgentRoleRegistry roleRegistry,
            ModelRouter modelRouter,
            CostEstimatorService costEstimator,
            QuotaService quotaService,
            MultiAgentPersistenceService persistenceService,
            ActiveSessionRegistry activeSessionRegistry,
            MultiAgentProperties properties) {
        this(planBuilder, roleRegistry, modelRouter, costEstimator, quotaService,
                persistenceService, activeSessionRegistry, properties, null, Clock.systemUTC());
    }

    MultiAgentCoordinator(
            ExecutionPlanBuilder planBuilder,
            AgentRoleRegistry roleRegistry,
            ModelRouter modelRouter,
            CostEstimatorService costEstimator,
            QuotaService quotaService,
            MultiAgentPersistenceService persistenceService,
            ActiveSessionRegistry activeSessionRegistry,
            MultiAgentProperties properties,
            Clock clock) {
        this(planBuilder, roleRegistry, modelRouter, costEstimator, quotaService,
                persistenceService, activeSessionRegistry, properties, null, clock);
    }

    MultiAgentCoordinator(
            ExecutionPlanBuilder planBuilder,
            AgentRoleRegistry roleRegistry,
            ModelRouter modelRouter,
            CostEstimatorService costEstimator,
            QuotaService quotaService,
            MultiAgentPersistenceService persistenceService,
            ActiveSessionRegistry activeSessionRegistry,
            MultiAgentProperties properties,
            @Nullable ResearchService researchService,
            Clock clock) {
        this.planBuilder = planBuilder;
        this.roleRegistry = roleRegistry;
        this.modelRouter = modelRouter;
        this.costEstimator = costEstimator;
        this.quotaService = quotaService;
        this.persistenceService = persistenceService;
        this.activeSessionRegistry = activeSessionRegistry;
        this.properties = properties;
        this.researchService = researchService;
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    @PreDestroy
    public void shutdown() {
        activeSessionRegistry.cancelAllOnShutdown();
        executor.shutdownNow();
    }

    /**
     * Dry-run plan builder (zero LLM calls, zero quota charge).
     */
    public Plan estimate(ExecutionPrincipal principal, MultiAgentRequest request) {
        persistenceService.verifyScopeOwnership(principal);
        return planBuilder.build(request);
    }

    /**
     * Executes a multi-agent session synchronously on the caller's thread (dispatching parallel
     * stage slots on Java 21 virtual threads). Emits optional lifecycle events for Phase 5.3 SSE.
     */
    public ExecutionResult execute(
            ExecutionPrincipal principal,
            MultiAgentRequest request,
            CancellationToken externalCancellation,
            Consumer<MultiAgentEvent> listener) {

        Consumer<MultiAgentEvent> safeListener = listener == null ? ev -> {} : listener;

        // 1. Strict ownership verification BEFORE planning or quota reservation
        persistenceService.verifyScopeOwnership(principal);

        // 2. Idempotency check (no duplicate quota charge on retry)
        if (request.clientRequestId() != null && !request.clientRequestId().isBlank()) {
            Optional<SessionDetail> existing = persistenceService.findByClientRequestId(
                    principal.userId(), request.clientRequestId());
            if (existing.isPresent()) {
                return toResultFromDetail(existing.get(), List.of("Returned existing idempotent session."), true);
            }
        }

        // 3. Build deterministic plan & enforce hard limits
        Plan plan = planBuilder.build(request);

        // 4. Check monthly token budget before reserving daily quota
        quotaService.ensureWithinMonthlyTokenBudget(principal.userId(), plan.tokenBudget());

        // 5. Reserve worst-case daily quota atomically (1 unit per call; unused refunded in finally)
        int reservedUnits = quotaService.reserveQuota(principal.userId(), plan.quotaUnitsReserved());

        MultiAgentSession session;
        try {
            session = persistenceService.createRunningSession(
                    principal, request.prompt(), plan, request.clientRequestId());
        } catch (RuntimeException ex) {
            quotaService.releaseUnusedQuota(principal.userId(), reservedUnits, 0);
            throw ex;
        }

        CancellationToken cancelToken = externalCancellation == null ? new CancellationToken() : externalCancellation;
        String sessionId = session.getId();
        activeSessionRegistry.register(sessionId, principal.userId(), cancelToken);

        Instant startInstant = clock.instant();
        ExecutionBudgetGuard guard = new ExecutionBudgetGuard(
                plan.maxCalls(), plan.maxRounds(), plan.tokenBudget(),
                plan.maxSessionDurationMs(), cancelToken, clock);
        EvidenceTracer tracer = new EvidenceTracer();
        AtomicInteger actualCallsLaunched = new AtomicInteger(0);

        List<AgentExecution> allExecutions = new ArrayList<>();
        List<CostEstimate> executedCosts = new ArrayList<>();
        List<PeerArtifact> accumulatedArtifacts = new ArrayList<>();
        Map<Integer, String> latestExecIdBySlot = new HashMap<>();
        List<String> uncertaintyNotes = new ArrayList<>();
        String finalSynthesisText = null;
        String finalSynthesisExecId = null;

        boolean hadFailureOrPartial = false;
        boolean stoppedByCancel = false;
        boolean stoppedByTimeout = false;
        boolean stoppedByBudget = false;
        boolean abortedAllPrimaryFailed = false;
        int roundsExecuted = 0;

        try {
            safeListener.accept(new MultiAgentEvent.SessionStarted(
                    sessionId, session.getConversationId(), session.getMessageId(), plan));

            String effectivePrompt = request.prompt();
            if (request.strategy() == ExecutionStrategy.RESEARCH_ASSISTED && !cancelToken.isCancelled()) {
                effectivePrompt = enrichWithResearch(
                        principal.userId(), session.getConversationId(), request.prompt(), uncertaintyNotes);
            }

            for (PlannedStage stage : plan.stages()) {
                Decision preStage = guard.checkBeforeStage(stage.roundNumber());
                if (preStage != Decision.ALLOWED) {
                    if (preStage == Decision.CANCELLED) stoppedByCancel = true;
                    else if (preStage == Decision.DEADLINE_EXCEEDED) stoppedByTimeout = true;
                    else stoppedByBudget = true;

                    String reason = preStage.name();
                    uncertaintyNotes.add("Stage '" + stage.stageName() + "' skipped: " + reason);
                    for (PlannedSlot slot : stage.slots()) {
                        AgentExecution skipped = buildSkippedExecution(
                                sessionId, stage, slot, latestExecIdBySlot.get(slot.agentSlot()),
                                preStage == Decision.CANCELLED
                                        ? AgentExecution.Status.CANCELLED
                                        : preStage == Decision.DEADLINE_EXCEEDED
                                                ? AgentExecution.Status.TIMEOUT
                                                : AgentExecution.Status.BUDGET_EXCEEDED,
                                reason);
                        allExecutions.add(skipped);
                        safeListener.accept(new MultiAgentEvent.AgentSkipped(
                                sessionId, skipped.getId(), slot.agentSlot(), slot.roleKey(), reason));
                    }
                    break;
                }

                roundsExecuted = Math.max(roundsExecuted, stage.roundNumber());
                Instant stageStart = clock.instant();
                safeListener.accept(new MultiAgentEvent.StageStarted(
                        sessionId, stage.stageIndex(), stage.stageName(), stage.roundNumber()));

                List<PeerArtifact> peerSnapshot = List.copyOf(accumulatedArtifacts);
                List<SlotOutcome> stageOutcomes = executeStage(
                        sessionId, effectivePrompt, plan, stage, peerSnapshot,
                        latestExecIdBySlot, guard, tracer, actualCallsLaunched, cancelToken, safeListener);

                int stageSuccessCount = 0;
                for (SlotOutcome outcome : stageOutcomes) {
                    allExecutions.add(outcome.execution());
                    if (outcome.invokedProvider()) {
                        executedCosts.add(outcome.cost());
                    }
                    AgentExecution.Status st = outcome.execution().getStatus();
                    if (st == AgentExecution.Status.SUCCESS && outcome.artifact() != null) {
                        stageSuccessCount++;
                        accumulatedArtifacts.add(outcome.artifact());
                        latestExecIdBySlot.put((int) outcome.execution().getAgentSlot(), outcome.execution().getId());
                        if (stage.finalSynthesisStage()) {
                            finalSynthesisText = outcome.execution().getOutputText();
                            finalSynthesisExecId = outcome.execution().getId();
                        }
                    } else if (st == AgentExecution.Status.PARTIAL && outcome.artifact() != null) {
                        stageSuccessCount++;
                        hadFailureOrPartial = true;
                        accumulatedArtifacts.add(outcome.artifact());
                        latestExecIdBySlot.put((int) outcome.execution().getAgentSlot(), outcome.execution().getId());
                        uncertaintyNotes.add(outcome.execution().getRoleKey() + " returned a partial response.");
                    } else if (st == AgentExecution.Status.CANCELLED) {
                        stoppedByCancel = true;
                        hadFailureOrPartial = true;
                        uncertaintyNotes.add(outcome.execution().getRoleKey() + " was cancelled.");
                    } else if (st == AgentExecution.Status.TIMEOUT) {
                        if (guard.isDeadlineExceeded()) stoppedByTimeout = true;
                        hadFailureOrPartial = true;
                        uncertaintyNotes.add(outcome.execution().getRoleKey() + " timed out.");
                    } else if (st == AgentExecution.Status.BUDGET_EXCEEDED) {
                        stoppedByBudget = true;
                        hadFailureOrPartial = true;
                        uncertaintyNotes.add(outcome.execution().getRoleKey() + " stopped by budget limit.");
                    } else {
                        hadFailureOrPartial = true;
                        uncertaintyNotes.add(outcome.execution().getRoleKey() + " failed ("
                                + (outcome.execution().getErrorCode() == null ? st.name() : outcome.execution().getErrorCode()) + ").");
                    }
                }

                long stageMs = Math.max(0L, clock.instant().toEpochMilli() - stageStart.toEpochMilli());
                safeListener.accept(new MultiAgentEvent.StageCompleted(
                        sessionId, stage.stageIndex(), stage.stageName(), stageMs));

                if (guard.isDeadlineExceeded()) {
                    stoppedByTimeout = true;
                    break;
                }

                // Abort early if the opening stage produced fewer successes than required for partial survival
                if (stage.stageIndex() == 0 && stageSuccessCount < properties.getMinPrimarySuccessForPartial()) {
                    if (!stoppedByCancel && !stoppedByTimeout && !stoppedByBudget) {
                        abortedAllPrimaryFailed = true;
                    }
                    break;
                }
            }
        } finally {
            activeSessionRegistry.unregister(sessionId);
        }

        // Build final answer & evidence traceability links
        String finalAnswer = finalSynthesisText;
        if (finalAnswer != null && !finalAnswer.isBlank()) {
            // Link every contributing peer execution to the final answer (agentExecutionId = null)
            final String synthesisId = finalSynthesisExecId;
            for (PeerArtifact art : accumulatedArtifacts) {
                if (synthesisId != null && !art.modelCode().isBlank()) {
                    allExecutions.stream()
                            .filter(e -> e.getAgentSlot() == art.agentSlot()
                                    && e.getRoundNumber() == art.roundNumber()
                                    && e.getRoleKey().equals(art.roleKey().name())
                                    && !e.getId().equals(synthesisId))
                            .findFirst()
                            .ifPresent(src -> tracer.recordLink(
                                    null, AgentEvidenceLink.SourceType.AGENT_EXECUTION, src.getId(), art.citationLabel()));
                }
            }
        } else if (!accumulatedArtifacts.isEmpty()) {
            finalAnswer = assembleDeterministicSummary(accumulatedArtifacts, uncertaintyNotes);
            // Link latest artifact per slot to the final assembled answer
            Map<Integer, PeerArtifact> latestBySlot = new LinkedHashMap<>();
            for (PeerArtifact art : accumulatedArtifacts) {
                latestBySlot.put(art.agentSlot(), art);
            }
            for (PeerArtifact art : latestBySlot.values()) {
                allExecutions.stream()
                        .filter(e -> e.getAgentSlot() == art.agentSlot()
                                && e.getRoundNumber() == art.roundNumber()
                                && e.getRoleKey().equals(art.roleKey().name()))
                        .findFirst()
                        .ifPresent(src -> tracer.recordLink(
                                null, AgentEvidenceLink.SourceType.AGENT_EXECUTION, src.getId(), art.citationLabel()));
            }
        }

        MultiAgentSession.Status finalStatus = resolveFinalStatus(
                stoppedByCancel, stoppedByTimeout, stoppedByBudget,
                abortedAllPrimaryFailed, hadFailureOrPartial, accumulatedArtifacts.isEmpty());

        CostEstimate totalActualCost = executedCosts.isEmpty()
                ? CostEstimate.unknown()
                : costEstimator.aggregateActual(executedCosts);

        String notesJoined = uncertaintyNotes.isEmpty() ? null : String.join(" ", uncertaintyNotes);
        String errorSummary = finalStatus == MultiAgentSession.Status.FAILED
                ? (notesJoined == null ? "All primary agents failed." : notesJoined)
                : null;
        long totalDurationMs = Math.max(0L, clock.instant().toEpochMilli() - startInstant.toEpochMilli());
        int callsExecuted = actualCallsLaunched.get();

        FinalizationPayload finalization = new FinalizationPayload(
                finalStatus,
                callsExecuted,
                roundsExecuted,
                guard.getInputTokens(),
                guard.getOutputTokens(),
                totalActualCost,
                finalAnswer,
                notesJoined,
                errorSummary,
                totalDurationMs,
                allExecutions,
                tracer.getLinks());

        SessionDetail persisted = persistenceService.finalizeSession(principal.userId(), sessionId, finalization);

        safeListener.accept(new MultiAgentEvent.SessionFinished(
                sessionId,
                finalStatus,
                callsExecuted,
                persisted.session().getQuotaCharged(),
                guard.getInputTokens(),
                guard.getOutputTokens(),
                totalActualCost,
                finalAnswer,
                notesJoined,
                plan.warnings()));

        return toResultFromDetail(persisted, plan.warnings(), false);
    }

    private List<SlotOutcome> executeStage(
            String sessionId,
            String userPrompt,
            Plan plan,
            PlannedStage stage,
            List<PeerArtifact> peerSnapshot,
            Map<Integer, String> latestExecIdBySlot,
            ExecutionBudgetGuard guard,
            EvidenceTracer tracer,
            AtomicInteger actualCallsLaunched,
            CancellationToken cancelToken,
            Consumer<MultiAgentEvent> listener) {

        long stageTimeoutMs = Math.max(100L, Math.min(plan.maxStageDurationMs(), guard.remainingMillis()));
        Set<String> stageModels = new HashSet<>();
        for (PlannedSlot slot : stage.slots()) {
            stageModels.add(slot.modelCode());
        }

        if (!stage.parallel() || stage.slots().size() <= 1) {
            List<SlotOutcome> results = new ArrayList<>(stage.slots().size());
            for (PlannedSlot slot : stage.slots()) {
                results.add(runSlot(sessionId, userPrompt, plan, stage, slot, peerSnapshot,
                        stageModels, latestExecIdBySlot.get(slot.agentSlot()),
                        guard, tracer, actualCallsLaunched, cancelToken, listener));
            }
            return results;
        }

        List<CompletableFuture<SlotOutcome>> futures = stage.slots().stream()
                .map(slot -> CompletableFuture.supplyAsync(() -> runSlot(
                                sessionId, userPrompt, plan, stage, slot, peerSnapshot,
                                stageModels, latestExecIdBySlot.get(slot.agentSlot()),
                                guard, tracer, actualCallsLaunched, cancelToken, listener), executor)
                        .orTimeout(stageTimeoutMs, TimeUnit.MILLISECONDS)
                        .exceptionally(ex -> {
                            boolean timedOut = ex instanceof TimeoutException || ex.getCause() instanceof TimeoutException;
                            AgentExecution.Status status = cancelToken.isCancelled()
                                    ? AgentExecution.Status.CANCELLED
                                    : AgentExecution.Status.TIMEOUT;
                            AgentExecution exec = buildSkippedExecution(
                                    sessionId, stage, slot, latestExecIdBySlot.get(slot.agentSlot()),
                                    status, timedOut ? "STAGE_TIMEOUT" : "STAGE_ERROR");
                            listener.accept(new MultiAgentEvent.AgentError(
                                    sessionId, exec.getId(), slot.agentSlot(), slot.roleKey(),
                                    exec.getErrorCode(), "Stage execution interrupted."));
                            return new SlotOutcome(exec, null, CostEstimate.unknown(), false);
                        }))
                .toList();

        List<SlotOutcome> outcomes = new ArrayList<>(futures.size());
        for (CompletableFuture<SlotOutcome> f : futures) {
            outcomes.add(f.join());
        }
        return outcomes;
    }

    private SlotOutcome runSlot(
            String sessionId,
            String userPrompt,
            Plan plan,
            PlannedStage stage,
            PlannedSlot slot,
            List<PeerArtifact> peerSnapshot,
            Set<String> stageModels,
            String parentExecutionId,
            ExecutionBudgetGuard guard,
            EvidenceTracer tracer,
            AtomicInteger actualCallsLaunched,
            CancellationToken cancelToken,
            Consumer<MultiAgentEvent> listener) {

        AgentRoleSpec role = roleRegistry.get(slot.roleKey());
        String execId = UUID.randomUUID().toString();
        Instant started = clock.instant();

        // Filter out peer artifact authored by the same slot? Keep ALL prior outputs so debate rebuttals see both sides.
        String stagePrompt = StageContext.buildStagePrompt(
                userPrompt,
                new ExecutionStageOrSlotContext(
                        stage.roundNumber(), slot.purpose(), stage.requiresPeerOutputs(), stage.finalSynthesisStage()),
                peerSnapshot,
                properties.getMaxContextCharsPerStage());
        String inputHash = MultiAgentPersistenceService.hashSha256(role.systemPromptTemplate() + "\n" + stagePrompt);

        // Enforce atomic call, round, token, deadline, and cancel limits
        Decision decision = guard.tryReserveCall(stage.roundNumber());
        if (decision != Decision.ALLOWED) {
            AgentExecution.Status st = decision == Decision.CANCELLED
                    ? AgentExecution.Status.CANCELLED
                    : decision == Decision.DEADLINE_EXCEEDED
                            ? AgentExecution.Status.TIMEOUT
                            : AgentExecution.Status.BUDGET_EXCEEDED;
            AgentExecution skipped = buildBaseExecution(
                    execId, sessionId, parentExecutionId, stage, slot, role.systemPromptVersion(), inputHash, st);
            skipped.setErrorCode(decision.name());
            skipped.setErrorMessage("Skipped due to " + decision.name());
            skipped.setStartedAt(started);
            skipped.setCompletedAt(clock.instant());
            listener.accept(new MultiAgentEvent.AgentSkipped(sessionId, execId, slot.agentSlot(), slot.roleKey(), decision.name()));
            return new SlotOutcome(skipped, null, CostEstimate.unknown(), false);
        }

        int timeoutSec = guard.boundedTimeoutSeconds(plan.perCallTimeoutSeconds());
        if (timeoutSec <= 0) {
            AgentExecution timedOut = buildBaseExecution(
                    execId, sessionId, parentExecutionId, stage, slot, role.systemPromptVersion(), inputHash,
                    AgentExecution.Status.TIMEOUT);
            timedOut.setErrorCode(Decision.DEADLINE_EXCEEDED.name());
            timedOut.setErrorMessage("Session time limit reached before starting call.");
            timedOut.setStartedAt(started);
            timedOut.setCompletedAt(clock.instant());
            return new SlotOutcome(timedOut, null, CostEstimate.unknown(), false);
        }

        AIProvider provider = modelRouter.findProviderForModel(slot.modelCode()).orElse(null);
        if (provider == null || !provider.isConfigured() || !provider.isEnabled()) {
            AgentExecution missing = buildBaseExecution(
                    execId, sessionId, parentExecutionId, stage, slot, role.systemPromptVersion(), inputHash,
                    AgentExecution.Status.ERROR);
            missing.setErrorCode(ProviderErrorCode.KEY_MISSING.name());
            missing.setErrorMessage("Assigned provider/model is unavailable.");
            missing.setStartedAt(started);
            missing.setCompletedAt(clock.instant());
            listener.accept(new MultiAgentEvent.AgentError(
                    sessionId, execId, slot.agentSlot(), slot.roleKey(), missing.getErrorCode(), missing.getErrorMessage()));
            return new SlotOutcome(missing, null, CostEstimate.unknown(), false);
        }

        listener.accept(new MultiAgentEvent.AgentStarted(
                sessionId, execId, slot.agentSlot(), slot.roleKey(),
                slot.modelCode(), provider.providerKey(), stage.stageIndex(), stage.roundNumber()));

        int maxOut = Math.max(64, Math.min(slot.maxOutputTokens(), Math.max(64, guard.remainingTokens())));
        ProviderRequest req = new ProviderRequest(
                slot.modelCode(), stagePrompt, role.systemPromptTemplate(),
                timeoutSec, maxOut, slot.temperature(), false, cancelToken);

        actualCallsLaunched.incrementAndGet();
        ProviderResponse response = invokeSafely(provider, req, cancelToken);
        boolean fallbackUsed = false;
        int retryCount = 0;

        // Bounded cross-provider fallback ONLY for retryable pre-token failures inside remaining call budget
        if (shouldFallback(response, cancelToken, guard)) {
            Optional<String> fbModelOpt = modelRouter.findFallbackModel(
                    slot.modelCode(), stageModels,
                    new RoutingCriteria(role.preferredCapability(), false, 0, 1, List.of(), false));
            if (fbModelOpt.isPresent()) {
                Decision fbDecision = guard.tryReserveCall(stage.roundNumber());
                int fbTimeoutSec = guard.boundedTimeoutSeconds(plan.perCallTimeoutSeconds());
                if (fbDecision == Decision.ALLOWED && fbTimeoutSec > 0) {
                    String fbModel = fbModelOpt.get();
                    AIProvider fbProvider = modelRouter.findProviderForModel(fbModel).orElse(null);
                    if (fbProvider != null && fbProvider.isConfigured() && fbProvider.isEnabled()) {
                        retryCount = 1;
                        fallbackUsed = true;
                        actualCallsLaunched.incrementAndGet();
                        ProviderRequest fbReq = new ProviderRequest(
                                fbModel, stagePrompt, role.systemPromptTemplate(),
                                fbTimeoutSec, maxOut, slot.temperature(), false, cancelToken);
                        response = invokeSafely(fbProvider, fbReq, cancelToken).withFallbackUsed(true);
                    }
                }
            }
        }

        Instant completed = clock.instant();
        guard.recordTokens(response.inputTokens(), response.outputTokens());
        CostEstimate callCost = costEstimator.calculateActualCall(
                response.modelCode(), response.inputTokens(), response.outputTokens());

        AgentExecution.Status execStatus = mapProviderStatus(response.status());
        AgentExecution exec = buildBaseExecution(
                execId, sessionId, parentExecutionId, stage, slot, role.systemPromptVersion(), inputHash, execStatus);
        exec.setProviderId(response.providerKey());
        exec.setModelId(response.modelCode());
        exec.setOutputText(response.text());
        exec.setInputTokens(response.inputTokens());
        exec.setOutputTokens(response.outputTokens());
        exec.setEstimatedCostUsd(callCost.authoritativeAmount());
        exec.setCostStatus(callCost.status());
        exec.setLatencyMs((int) Math.min(Integer.MAX_VALUE, Math.max(0L, response.latencyMs())));
        exec.setTtftMs(response.timeToFirstTokenMs() == null ? null
                : (int) Math.min(Integer.MAX_VALUE, Math.max(0L, response.timeToFirstTokenMs())));
        exec.setFallbackUsed(fallbackUsed || response.fallbackUsed());
        exec.setRetryCount((short) retryCount);
        exec.setErrorCode(truncate(response.errorCode(), 64));
        exec.setErrorMessage(truncate(response.errorMessage(), 512));
        exec.setStartedAt(started);
        exec.setCompletedAt(completed);

        PeerArtifact artifact = null;
        String citationLabel = null;
        if ((execStatus == AgentExecution.Status.SUCCESS || execStatus == AgentExecution.Status.PARTIAL)
                && response.text() != null && !response.text().isBlank()) {
            citationLabel = tracer.nextAgentLabel();
            artifact = new PeerArtifact(
                    citationLabel, slot.agentSlot(), slot.roleKey(),
                    response.modelCode(), stage.roundNumber(), response.text());
            if (parentExecutionId != null) {
                tracer.recordLink(execId, AgentEvidenceLink.SourceType.AGENT_EXECUTION, parentExecutionId, "[Prev]");
            }
        }

        listener.accept(new MultiAgentEvent.AgentCompleted(
                sessionId, execId, slot.agentSlot(), slot.roleKey(), response.modelCode(),
                execStatus.name(), response.latencyMs(), response.inputTokens(), response.outputTokens(),
                callCost, exec.isFallbackUsed(), citationLabel));

        return new SlotOutcome(exec, artifact, callCost, true);
    }

    private ProviderResponse invokeSafely(AIProvider provider, ProviderRequest req, CancellationToken cancelToken) {
        CompletableFuture<ProviderResponse> future = null;
        try {
            future = provider.generate(req);
            return future.get(req.timeoutSeconds(), TimeUnit.SECONDS);
        } catch (TimeoutException ex) {
            if (future != null) {
                future.cancel(true);
            }
            return new ProviderResponse(provider.providerKey(), req.modelCode(), "TIMEOUT", null,
                    ProviderErrorCode.TIMEOUT.name(), "Provider call timed out.",
                    req.timeoutSeconds() * 1000L, null, null, true, null, false, false);
        } catch (CancellationException ex) {
            return new ProviderResponse(provider.providerKey(), req.modelCode(), "CANCELLED", null,
                    ProviderErrorCode.CANCELLED.name(), "Cancelled by user.",
                    0L, null, null, false, null, false, false);
        } catch (InterruptedException ex) {
            if (future != null) {
                future.cancel(true);
            }
            Thread.currentThread().interrupt();
            String status = cancelToken.isCancelled() ? "CANCELLED" : "ERROR";
            return new ProviderResponse(provider.providerKey(), req.modelCode(), status, null,
                    cancelToken.isCancelled() ? ProviderErrorCode.CANCELLED.name() : ProviderErrorCode.UPSTREAM_ERROR.name(),
                    cancelToken.isCancelled() ? "Cancelled by user." : "Execution interrupted.",
                    0L, null, null, false, null, false, false);
        } catch (Exception ex) {
            log.warn("Multi-agent provider call failed provider={} model={}", provider.providerKey(), req.modelCode());
            return new ProviderResponse(provider.providerKey(), req.modelCode(), "ERROR", null,
                    ProviderErrorCode.UPSTREAM_ERROR.name(), "Provider request failed.",
                    0L, null, null, false, null, false, false);
        }
    }

    private boolean shouldFallback(ProviderResponse response, CancellationToken cancelToken, ExecutionBudgetGuard guard) {
        if (response == null || properties.getMaxFallbacksPerSlot() <= 0) {
            return false;
        }
        if ("SUCCESS".equals(response.status()) || "CANCELLED".equals(response.status())) {
            return false;
        }
        if (response.partialResponse() || !response.retryable() || cancelToken.isCancelled() || guard.isDeadlineExceeded()) {
            return false;
        }
        return true;
    }

    private AgentExecution buildBaseExecution(
            String execId,
            String sessionId,
            String parentExecutionId,
            PlannedStage stage,
            PlannedSlot slot,
            String promptVersion,
            String inputHash,
            AgentExecution.Status status) {
        AgentExecution exec = new AgentExecution();
        exec.setId(execId);
        exec.setSessionId(sessionId);
        exec.setParentExecutionId(parentExecutionId);
        exec.setAgentSlot((short) slot.agentSlot());
        exec.setRoleKey(slot.roleKey().name());
        exec.setStageIndex((short) stage.stageIndex());
        exec.setRoundNumber((short) stage.roundNumber());
        exec.setProviderId(slot.providerKey());
        exec.setModelId(slot.modelCode());
        exec.setStatus(status);
        exec.setSystemPromptVersion(promptVersion);
        exec.setInputSummaryHash(inputHash);
        exec.setCostStatus(MultiAgentSession.CostStatus.UNKNOWN);
        exec.setEstimatedCostUsd(null);
        return exec;
    }

    private AgentExecution buildSkippedExecution(
            String sessionId,
            PlannedStage stage,
            PlannedSlot slot,
            String parentExecutionId,
            AgentExecution.Status status,
            String reason) {
        String id = UUID.randomUUID().toString();
        AgentExecution exec = buildBaseExecution(
                id, sessionId, parentExecutionId, stage, slot,
                slot.systemPromptVersion(), MultiAgentPersistenceService.hashSha256(reason), status);
        exec.setErrorCode(truncate(reason, 64));
        exec.setErrorMessage("Slot did not execute: " + reason);
        Instant now = clock.instant();
        exec.setStartedAt(now);
        exec.setCompletedAt(now);
        return exec;
    }

    private MultiAgentSession.Status resolveFinalStatus(
            boolean cancelled,
            boolean timeout,
            boolean budgetExceeded,
            boolean allPrimaryFailed,
            boolean hadFailureOrPartial,
            boolean noOutputs) {
        if (cancelled) {
            return MultiAgentSession.Status.CANCELLED;
        }
        if (timeout) {
            return MultiAgentSession.Status.TIMEOUT;
        }
        if (budgetExceeded) {
            return MultiAgentSession.Status.BUDGET_EXCEEDED;
        }
        if (allPrimaryFailed || noOutputs) {
            return MultiAgentSession.Status.FAILED;
        }
        if (hadFailureOrPartial) {
            return MultiAgentSession.Status.PARTIAL;
        }
        return MultiAgentSession.Status.COMPLETED;
    }

    private String assembleDeterministicSummary(List<PeerArtifact> artifacts, List<String> notes) {
        Map<Integer, PeerArtifact> latestBySlot = new LinkedHashMap<>();
        for (PeerArtifact art : artifacts) {
            latestBySlot.put(art.agentSlot(), art);
        }
        StringBuilder sb = new StringBuilder();
        for (PeerArtifact art : latestBySlot.values()) {
            if (!sb.isEmpty()) {
                sb.append("\n\n");
            }
            sb.append("### ").append(art.citationLabel()).append(" ")
                    .append(art.roleKey().name()).append(" (Round ").append(art.roundNumber()).append(")\n")
                    .append(art.text().trim());
        }
        if (!notes.isEmpty()) {
            sb.append("\n\n---\n**Notes:** ").append(String.join(" ", notes));
        }
        return sb.toString();
    }

    private ExecutionResult toResultFromDetail(SessionDetail detail, List<String> warnings, boolean reused) {
        MultiAgentSession s = detail.session();
        CostEstimate cost = s.getCostStatus() == MultiAgentSession.CostStatus.ACTUAL && s.getActualCostUsd() != null
                ? CostEstimate.actual(s.getActualCostUsd())
                : s.getCostStatus() == MultiAgentSession.CostStatus.ESTIMATED && s.getEstimatedCostUsd() != null
                        ? CostEstimate.estimated(s.getEstimatedCostUsd(), s.getEstimatedCostUsd())
                        : CostEstimate.unknown();

        List<EvidenceTracer.TrackedLink> links = detail.evidenceLinks().stream()
                .map(l -> new EvidenceTracer.TrackedLink(
                        l.getAgentExecutionId(), l.getSourceType(), l.getSourceId(), l.getCitationLabel()))
                .toList();

        return new ExecutionResult(
                s.getId(),
                s.getConversationId(),
                s.getMessageId(),
                s.getStatus(),
                ExecutionStrategy.valueOf(s.getStrategy().name()),
                s.getRequestedAgents(),
                s.getCallsExecuted(),
                s.getQuotaCharged(),
                s.getRoundsExecuted(),
                s.getInputTokensTotal(),
                s.getOutputTokensTotal(),
                cost,
                s.getFinalAnswer(),
                s.getUncertaintyNotes(),
                warnings,
                detail.executions(),
                links,
                reused);
    }

    private AgentExecution.Status mapProviderStatus(String raw) {
        if (raw == null) return AgentExecution.Status.ERROR;
        return switch (raw.trim().toUpperCase(Locale.ROOT)) {
            case "SUCCESS" -> AgentExecution.Status.SUCCESS;
            case "PARTIAL" -> AgentExecution.Status.PARTIAL;
            case "CANCELLED" -> AgentExecution.Status.CANCELLED;
            case "TIMEOUT" -> AgentExecution.Status.TIMEOUT;
            case "RATE_LIMITED" -> AgentExecution.Status.RATE_LIMITED;
            default -> AgentExecution.Status.ERROR;
        };
    }

    public boolean cancelActiveSession(String requestingUserId, String sessionId) {
        return activeSessionRegistry.cancel(requestingUserId, sessionId);
    }

    private String enrichWithResearch(
            String userId, String conversationId, String originalPrompt, List<String> uncertaintyNotes) {
        if (researchService == null) {
            uncertaintyNotes.add("Web search provider is not configured; research-assisted run proceeded without external web sources.");
            return originalPrompt;
        }
        try {
            String query = originalPrompt.length() > 450 ? originalPrompt.substring(0, 450) : originalPrompt;
            ResearchService.SafeResearchResult result = researchService.searchAndPersist(userId, conversationId, query, 5);
            if (result.retrievalFailed() || result.untrustedContextBlock() == null || result.untrustedContextBlock().isBlank()) {
                uncertaintyNotes.add("External web retrieval returned no sources ("
                        + (result.failureReason() == null ? "no results" : result.failureReason())
                        + "); agents reasoned without live web context.");
                return originalPrompt;
            }
            return originalPrompt.trim() + "\n\n" + result.untrustedContextBlock();
        } catch (Exception ex) {
            log.warn("Research enrichment failed for conversationId={}: {}", conversationId, ex.getMessage());
            uncertaintyNotes.add("External web retrieval failed transiently; agents reasoned without live web context.");
            return originalPrompt;
        }
    }

    private String truncate(String val, int max) {
        if (val == null) return null;
        return val.length() > max ? val.substring(0, max) : val;
    }
}
