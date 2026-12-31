package ai.nexora.dto;

import ai.nexora.entity.Conversation;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

import java.time.Instant;
import java.util.List;

/**
 * Strict request/response DTOs preventing JPA entity serialization (LazyInitializationException)
 * and mass-assignment vulnerabilities.
 */
public final class ApiDtos {

    private ApiDtos() {}

    public record PagedResponse<T>(
            List<T> content,
            int page,
            int size,
            long totalElements,
            int totalPages
    ) {}

    public record ConversationResponse(
            String id,
            String title,
            String mode,
            String folderLabel,
            boolean pinned,
            Instant createdAt,
            Instant updatedAt
    ) {
        public static ConversationResponse from(Conversation c) {
            return new ConversationResponse(
                    c.getId(),
                    c.getTitle(),
                    c.getMode().name(),
                    c.getFolderLabel(),
                    c.isPinned(),
                    c.getCreatedAt(),
                    c.getUpdatedAt()
            );
        }
    }

    public record UpsertConversationRequest(
            @Size(max = 180) String title,
            Conversation.Mode mode,
            @Size(max = 60) String folderLabel,
            Boolean pinned
    ) {}

    public record UpdateProfileRequest(
            @Size(min = 1, max = 120) String fullName,
            String theme
    ) {}

    public record DeleteProfileRequest(Boolean confirmed) {}

    public record UsageSnapshot(int used, int limit) {}

    public record ProviderUsageRow(
            String providerId,
            String providerKey,
            long totalCalls,
            long successCalls,
            long inputTokens,
            long outputTokens,
            double avgLatencyMs
    ) {}

    public record RecentUsageRow(
            Long id,
            String providerId,
            String modelId,
            String requestType,
            String outcome,
            int inputTokens,
            int outputTokens,
            Integer latencyMs,
            String errorSummary,
            Instant createdAt
    ) {}

    public record ModelResponseDto(
            String id,
            String modelId,
            String provider,
            String modelDisplayName,
            int roundNumber,
            String status,
            String text,
            String errorCode,
            int latencyMs,
            Integer inputTokens,
            Integer outputTokens,
            boolean favorite,
            Instant createdAt
    ) {}

    public record DisagreementDto(
            String id,
            String topic,
            String severity,
            String type,
            String explanation,
            String evidenceNote,
            List<String> modelsInvolved
    ) {}

    public record EvaluationDto(
            String id,
            String judgeModelId,
            String judgeModelName,
            String evaluationType,
            List<String> similarities,
            List<DisagreementDto> disagreements,
            List<ai.nexora.ai.judge.AiJudgeEngine.RubricEntry> rubric,
            String consolidatedAnswer,
            String uncertaintyNotes,
            String disclaimer,
            Instant createdAt
    ) {}

    public record MessageDetailDto(
            String id,
            String senderType,
            String taskCategory,
            String content,
            String documentId,
            Instant createdAt,
            List<ModelResponseDto> responses,
            List<EvaluationDto> evaluations
    ) {}

    public record ConversationDetailResponse(
            ConversationResponse conversation,
            List<MessageDetailDto> messages
    ) {}

    public record ArenaRequest(
            @NotBlank @Size(min = 1, max = 8000) String prompt,
            String taskCategory,
            List<String> modelIds,
            Boolean autoRoute,
            @Size(max = 128) String idempotencyKey,
            Integer maxAgents,
            Boolean requireVision,
            Boolean fallbackEnabled,
            @Size(max = 36) String conversationId
    ) {
        public ArenaRequest(String prompt, String taskCategory, List<String> modelIds, Boolean autoRoute, String idempotencyKey) {
            this(prompt, taskCategory, modelIds, autoRoute, idempotencyKey, null, null, null, null);
        }

        public ArenaRequest(String prompt, String taskCategory, List<String> modelIds, Boolean autoRoute,
                            String idempotencyKey, Integer maxAgents, Boolean requireVision, Boolean fallbackEnabled) {
            this(prompt, taskCategory, modelIds, autoRoute, idempotencyKey, maxAgents, requireVision, fallbackEnabled, null);
        }
    }

    public record AnalyzeDocumentRequest(
            @Size(max = 255) String filename,
            @Size(max = 120) String mimeType,
            String mode,
            @Size(max = 4000) String question,
            @Size(max = 150_000) String textContent,
            String documentId,
            @Size(max = 14_000_000) String pdfBase64
    ) {
        public AnalyzeDocumentRequest(String filename, String mimeType, String mode,
                                      String question, String textContent, String documentId) {
            this(filename, mimeType, mode, question, textContent, documentId, null);
        }
    }
}
