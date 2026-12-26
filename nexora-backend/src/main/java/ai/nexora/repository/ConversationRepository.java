package ai.nexora.repository;

import ai.nexora.entity.Conversation;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.Optional;

public interface ConversationRepository extends JpaRepository<Conversation, String> {
    Page<Conversation> findByUserIdAndDeletedAtIsNullOrderByUpdatedAtDesc(String userId, Pageable pageable);
    Optional<Conversation> findByIdAndUserIdAndDeletedAtIsNull(String id, String userId);
    Page<Conversation> findByUserIdAndTitleContainingIgnoreCaseAndDeletedAtIsNull(String userId, String q, Pageable pageable);
}
