package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "multi_agent_sessions")
public class MultiAgentSession {

    public enum Strategy { PARALLEL, SEQUENTIAL, DEBATE, CONSENSUS, RESEARCH_ASSISTED }

    public enum Status {
        PLANNING, RUNNING, COMPLETED, PARTIAL, CANCELLED, TIMEOUT, FAILED, BUDGET_EXCEEDED
    }

    public enum CostStatus { UNKNOWN, ESTIMATED, ACTUAL }

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "conversation_id", length = 36, nullable = false)
    private String conversationId;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "message_id", length = 36, nullable = false)
    private String messageId;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "user_id", length = 36, nullable = false)
    private String userId;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "idempotency_key", length = 64)
    private String idempotencyKey;

    @Enumerated(EnumType.STRING)
    @Column(name = "strategy", nullable = false)
    private Strategy strategy;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    private Status status = Status.PLANNING;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "requested_agents", nullable = false)
    private short requestedAgents;

    @Column(name = "max_calls", nullable = false)
    private int maxCalls;

    @Column(name = "calls_executed", nullable = false)
    private int callsExecuted = 0;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "max_rounds", nullable = false)
    private short maxRounds;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "rounds_executed", nullable = false)
    private short roundsExecuted = 0;

    @Column(name = "token_budget", nullable = false)
    private int tokenBudget;

    @Column(name = "input_tokens_total", nullable = false)
    private int inputTokensTotal = 0;

    @Column(name = "output_tokens_total", nullable = false)
    private int outputTokensTotal = 0;

    @Column(name = "max_duration_ms", nullable = false)
    private int maxDurationMs;

    @Column(name = "estimated_cost_usd", precision = 10, scale = 6)
    private BigDecimal estimatedCostUsd;

    @Column(name = "actual_cost_usd", precision = 10, scale = 6)
    private BigDecimal actualCostUsd;

    @Enumerated(EnumType.STRING)
    @Column(name = "cost_status", nullable = false)
    private CostStatus costStatus = CostStatus.UNKNOWN;

    @Column(name = "quota_reserved", nullable = false)
    private int quotaReserved = 0;

    @Column(name = "quota_charged", nullable = false)
    private int quotaCharged = 0;

    @Column(name = "consensus_score", precision = 5, scale = 2)
    private BigDecimal consensusScore;

    @Column(name = "consensus_criteria_json", columnDefinition = "JSON")
    private String consensusCriteriaJson;

    @Column(name = "final_answer", columnDefinition = "LONGTEXT")
    private String finalAnswer;

    @Column(name = "uncertainty_notes", columnDefinition = "TEXT")
    private String uncertaintyNotes;

    @Column(name = "plan_json", nullable = false, columnDefinition = "JSON")
    private String planJson;

    @Column(name = "error_summary", columnDefinition = "TEXT")
    private String errorSummary;

    @Column(name = "started_at")
    private Instant startedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @Column(name = "duration_ms")
    private Integer durationMs;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @PrePersist
    void onCreate() {
        if (this.id == null) {
            this.id = UUID.randomUUID().toString();
        }
        if (this.createdAt == null) {
            this.createdAt = Instant.now();
        }
        if (this.costStatus == null) {
            this.costStatus = CostStatus.UNKNOWN;
        }
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getConversationId() { return conversationId; }
    public void setConversationId(String conversationId) { this.conversationId = conversationId; }
    public String getMessageId() { return messageId; }
    public void setMessageId(String messageId) { this.messageId = messageId; }
    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public String getIdempotencyKey() { return idempotencyKey; }
    public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }
    public Strategy getStrategy() { return strategy; }
    public void setStrategy(Strategy strategy) { this.strategy = strategy; }
    public Status getStatus() { return status; }
    public void setStatus(Status status) { this.status = status; }
    public short getRequestedAgents() { return requestedAgents; }
    public void setRequestedAgents(short requestedAgents) { this.requestedAgents = requestedAgents; }
    public int getMaxCalls() { return maxCalls; }
    public void setMaxCalls(int maxCalls) { this.maxCalls = maxCalls; }
    public int getCallsExecuted() { return callsExecuted; }
    public void setCallsExecuted(int callsExecuted) { this.callsExecuted = callsExecuted; }
    public short getMaxRounds() { return maxRounds; }
    public void setMaxRounds(short maxRounds) { this.maxRounds = maxRounds; }
    public short getRoundsExecuted() { return roundsExecuted; }
    public void setRoundsExecuted(short roundsExecuted) { this.roundsExecuted = roundsExecuted; }
    public int getTokenBudget() { return tokenBudget; }
    public void setTokenBudget(int tokenBudget) { this.tokenBudget = tokenBudget; }
    public int getInputTokensTotal() { return inputTokensTotal; }
    public void setInputTokensTotal(int inputTokensTotal) { this.inputTokensTotal = inputTokensTotal; }
    public int getOutputTokensTotal() { return outputTokensTotal; }
    public void setOutputTokensTotal(int outputTokensTotal) { this.outputTokensTotal = outputTokensTotal; }
    public int getMaxDurationMs() { return maxDurationMs; }
    public void setMaxDurationMs(int maxDurationMs) { this.maxDurationMs = maxDurationMs; }
    public BigDecimal getEstimatedCostUsd() { return estimatedCostUsd; }
    public void setEstimatedCostUsd(BigDecimal estimatedCostUsd) { this.estimatedCostUsd = estimatedCostUsd; }
    public BigDecimal getActualCostUsd() { return actualCostUsd; }
    public void setActualCostUsd(BigDecimal actualCostUsd) { this.actualCostUsd = actualCostUsd; }
    public CostStatus getCostStatus() { return costStatus; }
    public void setCostStatus(CostStatus costStatus) { this.costStatus = costStatus; }
    public int getQuotaReserved() { return quotaReserved; }
    public void setQuotaReserved(int quotaReserved) { this.quotaReserved = quotaReserved; }
    public int getQuotaCharged() { return quotaCharged; }
    public void setQuotaCharged(int quotaCharged) { this.quotaCharged = quotaCharged; }
    public BigDecimal getConsensusScore() { return consensusScore; }
    public void setConsensusScore(BigDecimal consensusScore) { this.consensusScore = consensusScore; }
    public String getConsensusCriteriaJson() { return consensusCriteriaJson; }
    public void setConsensusCriteriaJson(String consensusCriteriaJson) { this.consensusCriteriaJson = consensusCriteriaJson; }
    public String getFinalAnswer() { return finalAnswer; }
    public void setFinalAnswer(String finalAnswer) { this.finalAnswer = finalAnswer; }
    public String getUncertaintyNotes() { return uncertaintyNotes; }
    public void setUncertaintyNotes(String uncertaintyNotes) { this.uncertaintyNotes = uncertaintyNotes; }
    public String getPlanJson() { return planJson; }
    public void setPlanJson(String planJson) { this.planJson = planJson; }
    public String getErrorSummary() { return errorSummary; }
    public void setErrorSummary(String errorSummary) { this.errorSummary = errorSummary; }
    public Instant getStartedAt() { return startedAt; }
    public void setStartedAt(Instant startedAt) { this.startedAt = startedAt; }
    public Instant getCompletedAt() { return completedAt; }
    public void setCompletedAt(Instant completedAt) { this.completedAt = completedAt; }
    public Integer getDurationMs() { return durationMs; }
    public void setDurationMs(Integer durationMs) { this.durationMs = durationMs; }
    public Instant getCreatedAt() { return createdAt; }
}
