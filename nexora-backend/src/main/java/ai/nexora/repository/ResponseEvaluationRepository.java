package ai.nexora.repository;

import ai.nexora.entity.ResponseEvaluation;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

public interface ResponseEvaluationRepository extends JpaRepository<ResponseEvaluation, String> {
    List<ResponseEvaluation> findByMessageIdOrderByCreatedAtDesc(String messageId);
    List<ResponseEvaluation> findByMessageIdInOrderByCreatedAtDesc(List<String> messageIds);
}
