package ai.nexora.repository;

import ai.nexora.entity.ModelResponse;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

public interface ModelResponseRepository extends JpaRepository<ModelResponse, String> {
    List<ModelResponse> findByMessageIdOrderByRoundNumberAscCreatedAtAsc(String messageId);
    List<ModelResponse> findByMessageIdInOrderByRoundNumberAscCreatedAtAsc(List<String> messageIds);
}
