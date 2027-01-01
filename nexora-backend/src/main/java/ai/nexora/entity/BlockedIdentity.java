package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.time.Instant;

/**
 * Permanent blocklist for deleted or disabled Firebase UIDs.
 * Guarantees that even if remote Firebase Auth deletion fails (or IAM is unavailable),
 * the identity can NEVER silently re-provision a brand-new MySQL user account.
 */
@Entity
@Table(name = "blocked_identities")
public class BlockedIdentity {

    public enum Reason { PENDING_DELETION, DELETED, DISABLED }
    public enum RemoteDeleteStatus { PENDING, COMPLETED, FAILED, NOT_REQUIRED }

    @Id
    @Column(name = "firebase_uid", length = 128, nullable = false, updatable = false)
    private String firebaseUid;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "user_id", length = 36)
    private String userId;

    @Enumerated(EnumType.STRING)
    @Column(name = "reason", nullable = false)
    private Reason reason = Reason.PENDING_DELETION;

    @Enumerated(EnumType.STRING)
    @Column(name = "remote_delete_status", nullable = false)
    private RemoteDeleteStatus remoteDeleteStatus = RemoteDeleteStatus.PENDING;

    @Column(name = "remote_delete_error", length = 255)
    private String remoteDeleteError;

    @Column(name = "attempts", nullable = false)
    private int attempts = 0;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @PrePersist
    void onCreate() {
        Instant now = Instant.now();
        this.createdAt = now;
        this.updatedAt = now;
    }

    @PreUpdate
    void onUpdate() {
        this.updatedAt = Instant.now();
    }

    public String getFirebaseUid() { return firebaseUid; }
    public void setFirebaseUid(String firebaseUid) { this.firebaseUid = firebaseUid; }
    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public Reason getReason() { return reason; }
    public void setReason(Reason reason) { this.reason = reason; }
    public RemoteDeleteStatus getRemoteDeleteStatus() { return remoteDeleteStatus; }
    public void setRemoteDeleteStatus(RemoteDeleteStatus remoteDeleteStatus) { this.remoteDeleteStatus = remoteDeleteStatus; }
    public String getRemoteDeleteError() { return remoteDeleteError; }
    public void setRemoteDeleteError(String remoteDeleteError) { this.remoteDeleteError = remoteDeleteError; }
    public int getAttempts() { return attempts; }
    public void setAttempts(int attempts) { this.attempts = attempts; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
}
