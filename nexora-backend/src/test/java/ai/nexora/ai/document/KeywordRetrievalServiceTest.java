package ai.nexora.ai.document;

import ai.nexora.entity.DocumentChunk;
import ai.nexora.entity.UploadedDocument;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.DocumentChunkRepository;
import ai.nexora.repository.UploadedDocumentRepository;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class KeywordRetrievalServiceTest {

    private final UploadedDocumentRepository docRepo = mock(UploadedDocumentRepository.class);
    private final DocumentChunkRepository chunkRepo = mock(DocumentChunkRepository.class);
    private final KeywordRetrievalService service = new KeywordRetrievalService(docRepo, chunkRepo);

    @Test
    void labelsRetrievalExplicitlyAsKeywordAndRanksMatchingChunksFirst() {
        UploadedDocument doc = new UploadedDocument();
        when(docRepo.findByIdAndUserId("doc-1", "user-1")).thenReturn(Optional.of(doc));

        DocumentChunk c0 = new DocumentChunk();
        c0.setDocumentId("doc-1");
        c0.setChunkIndex(0);
        c0.setContent("General introduction about software architecture and design patterns.");

        DocumentChunk c1 = new DocumentChunk();
        c1.setDocumentId("doc-1");
        c1.setChunkIndex(1);
        c1.setContent("Flyway migration runs versioned SQL migrations safely against MySQL 8 databases.");

        when(chunkRepo.findByDocumentIdOrderByChunkIndexAsc("doc-1")).thenReturn(List.of(c0, c1));

        var result = service.retrieveForUser("user-1", "doc-1", "Flyway MySQL migration", 5);

        assertEquals("KEYWORD", result.retrievalMode());
        assertEquals(2, result.chunks().size());
        assertEquals(1, result.chunks().get(0).chunkIndex());
        assertTrue(result.chunks().get(0).matchScore() > result.chunks().get(1).matchScore());
    }

    @Test
    void blocksAccessWhenUserDoesNotOwnDocument() {
        when(docRepo.findByIdAndUserId("doc-secret", "user-attacker")).thenReturn(Optional.empty());

        assertThrows(ApiException.class,
                () -> service.retrieveForUser("user-attacker", "doc-secret", "password", 5));
        verifyNoInteractions(chunkRepo);
    }
}
