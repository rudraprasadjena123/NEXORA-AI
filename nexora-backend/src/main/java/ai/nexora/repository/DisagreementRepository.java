package ai.nexora.repository;

import ai.nexora.entity.Disagreement;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

public interface DisagreementRepository extends JpaRepository<Disagreement, String> {
    List<Disagreement> findByEvaluationIdOrderBySeverityDescCreatedAtAsc(String evaluationId);
    List<Disagreement> findByEvaluationIdInOrderByCreatedAtAsc(List<String> evaluationIds);
}
