package ai.nexora.repository;

import ai.nexora.entity.BlockedIdentity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;

public interface BlockedIdentityRepository extends JpaRepository<BlockedIdentity, String> {
    List<BlockedIdentity> findByRemoteDeleteStatusIn(List<BlockedIdentity.RemoteDeleteStatus> statuses);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("UPDATE BlockedIdentity b "
            + "SET b.remoteDeleteStatus = :pendingStatus, "
            + "b.attempts = b.attempts + 1, "
            + "b.updatedAt = :now "
            + "WHERE b.firebaseUid = :firebaseUid "
            + "AND (b.remoteDeleteStatus = :failedStatus "
            + "OR (b.remoteDeleteStatus = :pendingStatus AND b.updatedAt < :staleBefore))")
    int claimForRetry(
            @Param("firebaseUid") String firebaseUid,
            @Param("pendingStatus") BlockedIdentity.RemoteDeleteStatus pendingStatus,
            @Param("failedStatus") BlockedIdentity.RemoteDeleteStatus failedStatus,
            @Param("now") Instant now,
            @Param("staleBefore") Instant staleBefore);
}
