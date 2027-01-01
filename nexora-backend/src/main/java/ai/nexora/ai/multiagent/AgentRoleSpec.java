package ai.nexora.ai.multiagent;

import java.util.Set;

/**
 * Immutable specification for one logical agent role.
 */
public record AgentRoleSpec(
        AgentRoleKey key,
        String displayName,
        String description,
        String systemPromptVersion,
        String systemPromptTemplate,
        String preferredCapability,
        boolean requireJudgeEligible,
        double defaultTemperature,
        double tokenShare,
        Set<ContextSource> allowedContexts
) {
    public enum ContextSource {
        NONE,
        RESEARCH,
        DOCUMENTS,
        PEER_OUTPUTS
    }
}
