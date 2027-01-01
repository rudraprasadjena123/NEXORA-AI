package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "ai_models")
public class AiModelEntity {

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "provider_id", length = 36, nullable = false)
    private String providerId;

    @Column(name = "model_code", nullable = false, length = 120)
    private String modelCode;

    @Column(name = "display_name", nullable = false, length = 120)
    private String displayName;

    @Column(name = "context_window", nullable = false)
    private int contextWindow = 32768;

    @Column(name = "capability_tags", nullable = false, columnDefinition = "JSON")
    private String capabilityTags;

    @Column(name = "input_cost_per_1m", precision = 10, scale = 4)
    private BigDecimal inputCostPer1m;

    @Column(name = "output_cost_per_1m", precision = 10, scale = 4)
    private BigDecimal outputCostPer1m;

    @Column(name = "is_judge_eligible", nullable = false)
    private boolean judgeEligible = false;

    @Column(name = "is_active", nullable = false)
    private boolean active = true;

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
    }

    public String getId() { return id; }
    public String getProviderId() { return providerId; }
    public String getModelCode() { return modelCode; }
    public String getDisplayName() { return displayName; }
    public int getContextWindow() { return contextWindow; }
    public String getCapabilityTags() { return capabilityTags; }
    public BigDecimal getInputCostPer1m() { return inputCostPer1m; }
    public BigDecimal getOutputCostPer1m() { return outputCostPer1m; }
    public boolean isJudgeEligible() { return judgeEligible; }
    public boolean isActive() { return active; }
}
