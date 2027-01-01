package ai.nexora.repository;

import ai.nexora.entity.AgentEvidenceLink;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface AgentEvidenceLinkRepository extends JpaRepository<AgentEvidenceLink, String> {
    List<AgentEvidenceLink> findBySessionIdOrderByCreatedAtAsc(String sessionId);
    List<AgentEvidenceLink> findBySessionIdAndAgentExecutionIdIsNullOrderByCreatedAtAsc(String sessionId);
}
