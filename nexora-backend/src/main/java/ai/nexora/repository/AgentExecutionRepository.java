package ai.nexora.repository;

import ai.nexora.entity.AgentExecution;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface AgentExecutionRepository extends JpaRepository<AgentExecution, String> {
    List<AgentExecution> findBySessionIdOrderByStageIndexAscRoundNumberAscAgentSlotAsc(String sessionId);
}
