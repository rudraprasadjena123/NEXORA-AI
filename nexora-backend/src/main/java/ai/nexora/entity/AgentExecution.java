package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "agent_executions")
public class AgentExecution {

    public enum Status {
        SUCCESS, PARTIAL, CANCELLED, TIMEOUT, RATE_LIMITED, ERROR, SKIPPED, BUDGET_EXCEEDED
    }

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "session_id", length = 36, nullable = false)
    private String sessionId;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "parent_execution_id", length = 36)
    private String parentExecutionId;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "agent_slot", nullable = false)
    private short agentSlot;

    @Column(name = "role_key", length = 32, nullable = false)
    private String roleKey;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "stage_index", nullable = false)
    private short stageIndex;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "round_number", nullable = false)
    private short roundNumber;

    @Column(name = "provider_id", length = 64, nullable = false)
    private String providerId;

    @Column(name = "model_id", length = 128, nullable = false)
    private String modelId;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    private Status status;

    @Column(name = "system_prompt_version", length = 32, nullable = false)
    private String systemPromptVersion;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "input_summary_hash", length = 64, nullable = false)
    private String inputSummaryHash;

    @Column(name = "output_text", columnDefinition = "LONGTEXT")
    private String outputText;

    @Column(name = "structured_json", columnDefinition = "JSON")
    private String structuredJson;

    @Column(name = "input_tokens")
    private Integer inputTokens;

    @Column(name = "output_tokens")
    private Integer outputTokens;

    @Column(name = "estimated_cost_usd", precision = 10, scale = 6)
    private BigDecimal estimatedCostUsd;

    @Enumerated(EnumType.STRING)
    @Column(name = "cost_status", nullable = false)
    private MultiAgentSession.CostStatus costStatus = MultiAgentSession.CostStatus.UNKNOWN;

    @Column(name = "latency_ms")
    private Integer latencyMs;

    @Column(name = "ttft_ms")
    private Integer ttftMs;

    @Column(name = "fallback_used", nullable = false)
    private boolean fallbackUsed = false;

    @JdbcTypeCode(SqlTypes.TINYINT)
    @Column(name = "retry_count", nullable = false)
    private short retryCount = 0;

    @Column(name = "error_code", length = 64)
    private String errorCode;

    @Column(name = "error_message", length = 512)
    private String errorMessage;

    @Column(name = "started_at")
    private Instant startedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @PrePersist
    void onCreate() {
        if (this.id == null) {
            this.id = UUID.randomUUID().toString();
        }
        if (this.costStatus == null) {
            this.costStatus = MultiAgentSession.CostStatus.UNKNOWN;
        }
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getSessionId() { return sessionId; }
    public void setSessionId(String sessionId) { this.sessionId = sessionId; }
    public String getParentExecutionId() { return parentExecutionId; }
    public void setParentExecutionId(String parentExecutionId) { this.parentExecutionId = parentExecutionId; }
    public short getAgentSlot() { return agentSlot; }
    public void setAgentSlot(short agentSlot) { this.agentSlot = agentSlot; }
    public String getRoleKey() { return roleKey; }
    public void setRoleKey(String roleKey) { this.roleKey = roleKey; }
    public short getStageIndex() { return stageIndex; }
    public void setStageIndex(short stageIndex) { this.stageIndex = stageIndex; }
    public short getRoundNumber() { return roundNumber; }
    public void setRoundNumber(short roundNumber) { this.roundNumber = roundNumber; }
    public String getProviderId() { return providerId; }
    public void setProviderId(String providerId) { this.providerId = providerId; }
    public String getModelId() { return modelId; }
    public void setModelId(String modelId) { this.modelId = modelId; }
    public Status getStatus() { return status; }
    public void setStatus(Status status) { this.status = status; }
    public String getSystemPromptVersion() { return systemPromptVersion; }
    public void setSystemPromptVersion(String systemPromptVersion) { this.systemPromptVersion = systemPromptVersion; }
    public String getInputSummaryHash() { return inputSummaryHash; }
    public void setInputSummaryHash(String inputSummaryHash) { this.inputSummaryHash = inputSummaryHash; }
    public String getOutputText() { return outputText; }
    public void setOutputText(String outputText) { this.outputText = outputText; }
    public String getStructuredJson() { return structuredJson; }
    public void setStructuredJson(String structuredJson) { this.structuredJson = structuredJson; }
    public Integer getInputTokens() { return inputTokens; }
    public void setInputTokens(Integer inputTokens) { this.inputTokens = inputTokens; }
    public Integer getOutputTokens() { return outputTokens; }
    public void setOutputTokens(Integer outputTokens) { this.outputTokens = outputTokens; }
    public BigDecimal getEstimatedCostUsd() { return estimatedCostUsd; }
    public void setEstimatedCostUsd(BigDecimal estimatedCostUsd) { this.estimatedCostUsd = estimatedCostUsd; }
    public MultiAgentSession.CostStatus getCostStatus() { return costStatus; }
    public void setCostStatus(MultiAgentSession.CostStatus costStatus) { this.costStatus = costStatus; }
    public Integer getLatencyMs() { return latencyMs; }
    public void setLatencyMs(Integer latencyMs) { this.latencyMs = latencyMs; }
    public Integer getTtftMs() { return ttftMs; }
    public void setTtftMs(Integer ttftMs) { this.ttftMs = ttftMs; }
    public boolean isFallbackUsed() { return fallbackUsed; }
    public void setFallbackUsed(boolean fallbackUsed) { this.fallbackUsed = fallbackUsed; }
    public short getRetryCount() { return retryCount; }
    public void setRetryCount(short retryCount) { this.retryCount = retryCount; }
    public String getErrorCode() { return errorCode; }
    public void setErrorCode(String errorCode) { this.errorCode = errorCode; }
    public String getErrorMessage() { return errorMessage; }
    public void setErrorMessage(String errorMessage) { this.errorMessage = errorMessage; }
    public Instant getStartedAt() { return startedAt; }
    public void setStartedAt(Instant startedAt) { this.startedAt = startedAt; }
    public Instant getCompletedAt() { return completedAt; }
    public void setCompletedAt(Instant completedAt) { this.completedAt = completedAt; }
}
