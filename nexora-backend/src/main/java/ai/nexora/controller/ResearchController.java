package ai.nexora.controller;

import ai.nexora.ai.research.ResearchService;
import ai.nexora.entity.ResearchSource;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.repository.ResearchSourceRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.QuotaService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Web Research & source citation endpoints backed by ResearchService (SSRF-validated public HTTP URLs).
 * All persisted sources are strictly scoped to the authenticated user.
 */
@RestController
@RequestMapping("/api/v1/research")
public class ResearchController {

    private final ResearchService researchService;
    private final ResearchSourceRepository researchSourceRepository;
    private final ConversationRepository conversationRepository;
    private final QuotaService quotaService;
    private final int defaultMaxResults;

    public ResearchController(
            ResearchService researchService,
            ResearchSourceRepository researchSourceRepository,
            ConversationRepository conversationRepository,
            QuotaService quotaService,
            @Value("${nexora.research.max-results:5}") int defaultMaxResults) {
        this.researchService = researchService;
        this.researchSourceRepository = researchSourceRepository;
        this.conversationRepository = conversationRepository;
        this.quotaService = quotaService;
        this.defaultMaxResults = Math.min(10, Math.max(1, defaultMaxResults));
    }

    public record SearchRequest(
            @NotBlank @Size(min = 1, max = 500) String query,
            String conversationId,
            Integer maxResults
    ) {}

    public record SourceDto(
            String id,
            String conversationId,
            String searchProvider,
            String queryText,
            String sourceUrl,
            String sourceTitle,
            String snippet,
            Instant retrievedAt
    ) {
        static SourceDto from(ResearchSource s) {
            return new SourceDto(
                    s.getId(),
                    s.getConversationId(),
                    s.getSearchProvider(),
                    s.getQueryText(),
                    s.getSourceUrl(),
                    s.getSourceTitle(),
                    s.getSnippet(),
                    s.getRetrievedAt()
            );
        }
    }

    @PostMapping("/search")
    public ResponseEntity<Map<String, Object>> search(
            @Valid @RequestBody SearchRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        String conversationId = null;
        if (req.conversationId() != null && !req.conversationId().isBlank()) {
            conversationId = conversationRepository
                    .findByIdAndUserIdAndDeletedAtIsNull(req.conversationId().trim(), principal.userId())
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."))
                    .getId();
        }

        int maxResults = req.maxResults() == null
                ? defaultMaxResults
                : Math.min(10, Math.max(1, req.maxResults()));

        int dailyUsed = quotaService.consumeQuota(principal.userId(), 1);
        int dailyLimit = quotaService.resolveDailyLimit(principal.userId());

        ResearchService.SafeResearchResult result = researchService.searchAndPersist(
                principal.userId(), conversationId, req.query().trim(), maxResults);

        UsageLog.Outcome outcome = result.retrievalFailed() ? UsageLog.Outcome.ERROR : UsageLog.Outcome.SUCCESS;
        quotaService.logUsage(principal.userId(), result.providerUsed(), null,
                UsageLog.RequestType.RESEARCH, outcome, 0, 0, 0L,
                result.failureReason());

        if (result.retrievalFailed()) {
            HttpStatus status = "none".equals(result.providerUsed())
                    ? HttpStatus.SERVICE_UNAVAILABLE
                    : HttpStatus.BAD_GATEWAY;
            throw new ApiException(status,
                    result.failureReason() != null ? result.failureReason() : "Research retrieval failed.");
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("providerUsed", result.providerUsed());
        body.put("query", req.query().trim());
        body.put("blockedUnsafeUrls", result.blockedUnsafeUrls());
        body.put("sources", result.sources());
        body.put("untrustedContextBlock", result.untrustedContextBlock());
        body.put("dailyUsed", dailyUsed);
        body.put("dailyLimit", dailyLimit);
        return ResponseEntity.ok(body);
    }

    @GetMapping("/sources")
    public ResponseEntity<List<SourceDto>> listSources(
            @AuthenticationPrincipal AuthenticatedUser principal,
            @RequestParam(defaultValue = "20") int limit) {
        requirePrincipal(principal);
        int safeLimit = Math.min(100, Math.max(1, limit));
        List<SourceDto> items = researchSourceRepository
                .findByUserIdOrderByRetrievedAtDesc(principal.userId(), PageRequest.of(0, safeLimit)).stream()
                .map(SourceDto::from)
                .toList();
        return ResponseEntity.ok(items);
    }

    private void requirePrincipal(AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
