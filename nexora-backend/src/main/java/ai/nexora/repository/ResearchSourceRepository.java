package ai.nexora.repository;

import ai.nexora.entity.ResearchSource;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

public interface ResearchSourceRepository extends JpaRepository<ResearchSource, String> {
    List<ResearchSource> findByUserIdOrderByRetrievedAtDesc(String userId, Pageable pageable);
}
