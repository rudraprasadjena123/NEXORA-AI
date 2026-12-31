package ai.nexora.ai.document;

import ai.nexora.entity.DocumentChunk;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.DocumentChunkRepository;
import ai.nexora.repository.UploadedDocumentRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;
import java.util.stream.Collectors;

/**
 * MySQL-backed keyword retrieval over stored document chunks.
 * Explicitly labels results as "KEYWORD" retrieval (never misrepresenting them as semantic/vector RAG).
 * Enforces strict per-user document ownership before returning any chunk content.
 */
@Service
public class KeywordRetrievalService {

    public static final String RETRIEVAL_MODE = "KEYWORD";

    public record RankedChunk(
            String chunkId,
            int chunkIndex,
            Integer pageNumber,
            String content,
            int matchScore
    ) {}

    public record RetrievalResult(
            String documentId,
            String retrievalMode,
            List<RankedChunk> chunks
    ) {}

    private static final Set<String> STOP_WORDS = Set.of(
            "the", "and", "for", "that", "this", "with", "from", "are", "was", "were",
            "have", "has", "had", "what", "when", "where", "which", "who", "how", "why",
            "can", "could", "should", "would", "about", "into", "your", "their"
    );

    private final UploadedDocumentRepository documentRepository;
    private final DocumentChunkRepository chunkRepository;

    public KeywordRetrievalService(
            UploadedDocumentRepository documentRepository,
            DocumentChunkRepository chunkRepository) {
        this.documentRepository = documentRepository;
        this.chunkRepository = chunkRepository;
    }

    @Transactional(readOnly = true)
    public RetrievalResult retrieveForUser(String userId, String documentId, String query, int topK) {
        if (userId == null || userId.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
        documentRepository.findByIdAndUserId(documentId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Document not found."));

        List<DocumentChunk> allChunks = chunkRepository.findByDocumentIdOrderByChunkIndexAsc(documentId);
        int limit = Math.min(20, Math.max(1, topK));
        List<RankedChunk> ranked = rankChunks(allChunks, query, limit);
        return new RetrievalResult(documentId, RETRIEVAL_MODE, ranked);
    }

    public List<RankedChunk> rankChunks(List<DocumentChunk> chunks, String query, int topK) {
        Set<String> terms = tokenizeQuery(query);
        if (terms.isEmpty()) {
            return chunks.stream()
                    .limit(topK)
                    .map(c -> new RankedChunk(c.getId(), c.getChunkIndex(), c.getPageNumber(), c.getContent(), 0))
                    .toList();
        }
        return chunks.stream()
                .map(c -> new RankedChunk(
                        c.getId(),
                        c.getChunkIndex(),
                        c.getPageNumber(),
                        c.getContent(),
                        score(c.getContent(), terms)))
                .sorted(Comparator.comparingInt(RankedChunk::matchScore).reversed()
                        .thenComparingInt(RankedChunk::chunkIndex))
                .limit(topK)
                .toList();
    }

    private Set<String> tokenizeQuery(String query) {
        if (query == null || query.isBlank()) {
            return Set.of();
        }
        return Arrays.stream(query.toLowerCase(Locale.ROOT).split("[^a-z0-9]+"))
                .filter(t -> t.length() >= 3 && !STOP_WORDS.contains(t))
                .collect(Collectors.toCollection(LinkedHashSet::new));
    }

    private int score(String content, Set<String> terms) {
        if (content == null || content.isEmpty()) {
            return 0;
        }
        String lower = content.toLowerCase(Locale.ROOT);
        int total = 0;
        for (String term : terms) {
            int idx = 0;
            int hits = 0;
            while ((idx = lower.indexOf(term, idx)) != -1 && hits < 10) {
                hits++;
                idx += term.length();
            }
            if (hits > 0) {
                // Boost distinct-term coverage plus bounded term frequency
                total += 2 + hits;
            }
        }
        return total;
    }
}
