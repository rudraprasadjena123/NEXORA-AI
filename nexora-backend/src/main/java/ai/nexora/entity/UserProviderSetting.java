package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "user_provider_settings",
       uniqueConstraints = @UniqueConstraint(name = "uk_user_provider", columnNames = {"user_id", "provider_id"}))
public class UserProviderSetting {

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "user_id", nullable = false)
    private User user;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "provider_id", nullable = false)
    private AiProvider provider;

    @Column(name = "encrypted_api_key", columnDefinition = "TEXT")
    private String encryptedApiKey;

    @Column(name = "key_iv", length = 16)
    private byte[] keyIv;

    @JdbcTypeCode(SqlTypes.SMALLINT)
    @Column(name = "key_version", nullable = false)
    private int keyVersion = 1;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "api_key_last4", length = 4)
    private String apiKeyLast4;

    @Column(name = "custom_base_url", length = 255)
    private String customBaseUrl;

    @Column(name = "daily_req_limit", nullable = false)
    private int dailyReqLimit = 25;

    @Column(name = "is_enabled", nullable = false)
    private boolean enabled = true;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @PrePersist
    @PreUpdate
    void touch() {
        if (this.id == null) {
            this.id = UUID.randomUUID().toString();
        }
        this.updatedAt = Instant.now();
    }

    public String getId() { return id; }
    public User getUser() { return user; }
    public void setUser(User user) { this.user = user; }
    public AiProvider getProvider() { return provider; }
    public void setProvider(AiProvider provider) { this.provider = provider; }
    public String getEncryptedApiKey() { return encryptedApiKey; }
    public void setEncryptedApiKey(String encryptedApiKey) { this.encryptedApiKey = encryptedApiKey; }
    public byte[] getKeyIv() { return keyIv; }
    public void setKeyIv(byte[] keyIv) { this.keyIv = keyIv; }
    public int getKeyVersion() { return keyVersion; }
    public void setKeyVersion(int keyVersion) { this.keyVersion = keyVersion; }
    public String getApiKeyLast4() { return apiKeyLast4; }
    public void setApiKeyLast4(String apiKeyLast4) { this.apiKeyLast4 = apiKeyLast4; }
    public String getCustomBaseUrl() { return customBaseUrl; }
    public void setCustomBaseUrl(String customBaseUrl) { this.customBaseUrl = customBaseUrl; }
    public int getDailyReqLimit() { return dailyReqLimit; }
    public void setDailyReqLimit(int dailyReqLimit) { this.dailyReqLimit = dailyReqLimit; }
    public boolean isEnabled() { return enabled; }
    public void setEnabled(boolean enabled) { this.enabled = enabled; }
}
