package ai.nexora.repository;

import ai.nexora.entity.MultiAgentSession;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface MultiAgentSessionRepository extends JpaRepository<MultiAgentSession, String> {
    Optional<MultiAgentSession> findByIdAndUserId(String id, String userId);
    Optional<MultiAgentSession> findByIdempotencyKeyAndUserId(String idempotencyKey, String userId);
    Optional<MultiAgentSession> findByIdempotencyKey(String idempotencyKey);
    Page<MultiAgentSession> findByUserIdOrderByCreatedAtDesc(String userId, Pageable pageable);
    Page<MultiAgentSession> findByUserIdAndConversationIdOrderByCreatedAtDesc(String userId, String conversationId, Pageable pageable);
}
