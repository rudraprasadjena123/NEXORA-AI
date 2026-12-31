package ai.nexora.repository;

import ai.nexora.entity.UploadedDocument;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.Optional;

public interface UploadedDocumentRepository extends JpaRepository<UploadedDocument, String> {
    Optional<UploadedDocument> findByIdAndUserId(String id, String userId);
    Page<UploadedDocument> findByUserIdOrderByCreatedAtDesc(String userId, Pageable pageable);
}
