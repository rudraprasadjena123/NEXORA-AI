package ai.nexora.repository;

import ai.nexora.entity.UserProviderSetting;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface UserProviderSettingRepository extends JpaRepository<UserProviderSetting, String> {
    List<UserProviderSetting> findByUserId(String userId);
    Optional<UserProviderSetting> findByUserIdAndProviderId(String userId, String providerId);
}
