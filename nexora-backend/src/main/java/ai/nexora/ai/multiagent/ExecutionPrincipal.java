package ai.nexora.ai.multiagent;

/**
 * Immutable authenticated execution scope passed into the coordinator.
 * Prevents any stage or agent from accessing conversations or documents belonging to another user.
 */
public record ExecutionPrincipal(
        String userId,
        String allowedConversationId,
        String allowedDocumentId
) {
    public ExecutionPrincipal {
        if (userId == null || userId.isBlank()) {
            throw new IllegalArgumentException("ExecutionPrincipal requires a non-blank userId.");
        }
    }
}
