package ai.nexora.ai.multiagent;

/**
 * Declarative logical roles decoupled from physical AI models.
 * All 8 roles are registered upfront so 6- and 8-agent blueprints plug in cleanly later.
 */
public enum AgentRoleKey {
    RESEARCHER,
    ANALYST,
    DEVELOPER,
    CRITICAL_REVIEWER,
    STRATEGIST,
    FACT_CHECKER,
    SYNTHESIZER,
    FINAL_JUDGE
}
