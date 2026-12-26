package ai.nexora.repository;

import ai.nexora.entity.AiProvider;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;

public interface AiProviderRepository extends JpaRepository<AiProvider, String> {
    Optional<AiProvider> findByProviderKey(String providerKey);
    List<AiProvider> findByEnabledTrue();
}
