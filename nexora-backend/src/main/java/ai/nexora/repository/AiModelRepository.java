package ai.nexora.repository;

import ai.nexora.entity.AiModelEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.Optional;

public interface AiModelRepository extends JpaRepository<AiModelEntity, String> {
    Optional<AiModelEntity> findByModelCode(String modelCode);
}
