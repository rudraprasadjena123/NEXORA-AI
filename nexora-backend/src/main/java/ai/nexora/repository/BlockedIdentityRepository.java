package ai.nexora.repository;

import ai.nexora.entity.BlockedIdentity;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

public interface BlockedIdentityRepository extends JpaRepository<BlockedIdentity, String> {
    List<BlockedIdentity> findByRemoteDeleteStatusIn(List<BlockedIdentity.RemoteDeleteStatus> statuses);
}
