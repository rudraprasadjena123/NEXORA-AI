package ai.nexora.ai.document;

import ai.nexora.entity.DocumentChunk;
import ai.nexora.entity.UploadedDocument;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.DocumentChunkRepository;
import ai.nexora.repository.UploadedDocumentRepository;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Manages authenticated per-user document uploads, metadata, extracted chunks, and deletion.
 * Raw uploaded binaries are NOT written to any publicly served directory; only validated,
 * chunked text and cryptographic metadata are persisted in MySQL scoped strictly to userId.
 */
@Service
public class DocumentService {

    public record DocumentSummary(
            String id,
            String filename,
            String mimeType,
            long sizeBytes,
            String sha256Checksum,
            String extractionStatus,
            long chunkCount,
            String summaryText,
            Instant createdAt
    ) {}

    public record UploadResult(
            DocumentSummary document,
            boolean truncated,
            String previewText
    ) {}

    private final UploadedDocumentRepository documentRepository;
    private final DocumentChunkRepository chunkRepository;
    private final DocumentExtractor documentExtractor;

    public DocumentService(
            UploadedDocumentRepository documentRepository,
            DocumentChunkRepository chunkRepository,
            DocumentExtractor documentExtractor) {
        this.documentRepository = documentRepository;
        this.chunkRepository = chunkRepository;
        this.documentExtractor = documentExtractor;
    }

    @Transactional
    public UploadResult uploadAndExtract(String userId, byte[] content, String originalFilename, String declaredMimeType) {
        requireUserId(userId);
        DocumentExtractor.ExtractedDocument extracted;
        try {
            extracted = documentExtractor.extractAndChunk(content, originalFilename, declaredMimeType);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(
                    content != null && content.length > DocumentExtractor.MAX_BYTES
                            ? HttpStatus.PAYLOAD_TOO_LARGE
                            : HttpStatus.BAD_REQUEST,
                    ex.getMessage());
        }

        UploadedDocument doc = new UploadedDocument();
        doc.setUserId(userId);
        doc.setOriginalFilename(extracted.sanitizedFilename());
        doc.setStorageKey("doc/" + UUID.randomUUID());
        doc.setMimeType(extracted.detectedMimeType());
        doc.setSizeBytes(extracted.sizeBytes());
        doc.setSha256Checksum(extracted.sha256Checksum());
        doc.setExtractionStatus(UploadedDocument.ExtractionStatus.READY);

        UploadedDocument saved = documentRepository.saveAndFlush(doc);

        List<DocumentChunk> chunks = new ArrayList<>(extracted.chunks().size());
        for (DocumentExtractor.TextChunk c : extracted.chunks()) {
            DocumentChunk entity = new DocumentChunk();
            entity.setDocumentId(saved.getId());
            entity.setChunkIndex(c.index());
            entity.setContent(c.content());
            entity.setTokenEstimate(c.tokenEstimate());
            chunks.add(entity);
        }
        chunkRepository.saveAll(chunks);

        String preview = extracted.extractedText().length() > 1200
                ? extracted.extractedText().substring(0, 1200)
                : extracted.extractedText();

        return new UploadResult(toSummary(saved, chunks.size()), extracted.truncated(), preview);
    }

    @Transactional(readOnly = true)
    public Page<UploadedDocument> listForUser(String userId, int page, int size) {
        requireUserId(userId);
        int safePage = Math.max(0, page);
        int safeSize = Math.min(50, Math.max(1, size));
        return documentRepository.findByUserIdOrderByCreatedAtDesc(userId, PageRequest.of(safePage, safeSize));
    }

    @Transactional(readOnly = true)
    public DocumentSummary getForUser(String userId, String documentId) {
        requireUserId(userId);
        UploadedDocument doc = documentRepository.findByIdAndUserId(documentId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Document not found."));
        long chunkCount = chunkRepository.countByDocumentId(doc.getId());
        return toSummary(doc, chunkCount);
    }

    @Transactional
    public void deleteForUser(String userId, String documentId) {
        requireUserId(userId);
        UploadedDocument doc = documentRepository.findByIdAndUserId(documentId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Document not found."));
        chunkRepository.deleteByDocumentId(doc.getId());
        documentRepository.delete(doc);
    }

    @Transactional
    public void saveSummaryForUser(String userId, String documentId, String summaryText) {
        if (userId == null || documentId == null || summaryText == null) {
            return;
        }
        documentRepository.findByIdAndUserId(documentId, userId).ifPresent(doc -> {
            String clipped = summaryText.length() > 4000 ? summaryText.substring(0, 4000) : summaryText;
            doc.setSummaryText(clipped);
            documentRepository.save(doc);
        });
    }

    public DocumentSummary toSummary(UploadedDocument doc, long chunkCount) {
        return new DocumentSummary(
                doc.getId(),
                doc.getOriginalFilename(),
                doc.getMimeType(),
                doc.getSizeBytes(),
                doc.getSha256Checksum(),
                doc.getExtractionStatus().name(),
                chunkCount,
                doc.getSummaryText(),
                doc.getCreatedAt()
        );
    }

    private void requireUserId(String userId) {
        if (userId == null || userId.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
