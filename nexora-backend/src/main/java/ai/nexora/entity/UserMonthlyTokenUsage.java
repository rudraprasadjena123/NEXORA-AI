package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.io.Serializable;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.Objects;

@Entity
@Table(name = "user_monthly_token_usage")
@IdClass(UserMonthlyTokenUsage.UsageId.class)
public class UserMonthlyTokenUsage {

    public static class UsageId implements Serializable {
        private String userId;
        private String yearMonth;

        public UsageId() {}
        public UsageId(String userId, String yearMonth) {
            this.userId = userId;
            this.yearMonth = yearMonth;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof UsageId that)) return false;
            return Objects.equals(userId, that.userId) && Objects.equals(yearMonth, that.yearMonth);
        }

        @Override
        public int hashCode() {
            return Objects.hash(userId, yearMonth);
        }
    }

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "user_id", length = 36, nullable = false)
    private String userId;

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "`year_month`", length = 7, nullable = false)
    private String yearMonth;

    @Column(name = "input_tokens", nullable = false)
    private long inputTokens = 0L;

    @Column(name = "output_tokens", nullable = false)
    private long outputTokens = 0L;

    @Column(name = "known_cost_usd", precision = 12, scale = 6)
    private BigDecimal knownCostUsd;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @PrePersist
    @PreUpdate
    void touch() {
        this.updatedAt = Instant.now();
    }

    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public String getYearMonth() { return yearMonth; }
    public void setYearMonth(String yearMonth) { this.yearMonth = yearMonth; }
    public long getInputTokens() { return inputTokens; }
    public void setInputTokens(long inputTokens) { this.inputTokens = inputTokens; }
    public long getOutputTokens() { return outputTokens; }
    public void setOutputTokens(long outputTokens) { this.outputTokens = outputTokens; }
    public BigDecimal getKnownCostUsd() { return knownCostUsd; }
    public void setKnownCostUsd(BigDecimal knownCostUsd) { this.knownCostUsd = knownCostUsd; }
    public Instant getUpdatedAt() { return updatedAt; }
}
