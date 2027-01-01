package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;

@Entity
@Table(name = "daily_user_quotas")
@IdClass(DailyUserQuota.QuotaId.class)
public class DailyUserQuota {

    public static class QuotaId implements Serializable {
        private String userId;
        private String dayKey;

        public QuotaId() {}
        public QuotaId(String userId, String dayKey) {
            this.userId = userId;
            this.dayKey = dayKey;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof QuotaId that)) return false;
            return Objects.equals(userId, that.userId) && Objects.equals(dayKey, that.dayKey);
        }

        @Override
        public int hashCode() {
            return Objects.hash(userId, dayKey);
        }
    }

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "user_id", length = 36, nullable = false)
    private String userId;

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "day_key", length = 10, nullable = false)
    private String dayKey;

    @Column(name = "used_count", nullable = false)
    private int usedCount = 0;

    @Column(name = "limit_count", nullable = false)
    private int limitCount = 100;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @PrePersist
    @PreUpdate
    void touch() {
        this.updatedAt = Instant.now();
    }

    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public String getDayKey() { return dayKey; }
    public void setDayKey(String dayKey) { this.dayKey = dayKey; }
    public int getUsedCount() { return usedCount; }
    public void setUsedCount(int usedCount) { this.usedCount = usedCount; }
    public int getLimitCount() { return limitCount; }
    public void setLimitCount(int limitCount) { this.limitCount = limitCount; }
    public Instant getUpdatedAt() { return updatedAt; }
}
