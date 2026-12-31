package ai.nexora.repository;

import ai.nexora.entity.User;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.Optional;

public interface UserRepository extends JpaRepository<User, String> {
    Optional<User> findByFirebaseUid(String firebaseUid);
    Optional<User> findByEmailIgnoreCase(String email);
    Optional<User> findByEmailIgnoreCaseAndFirebaseUidIsNull(String email);
    boolean existsByEmailIgnoreCase(String email);
}
