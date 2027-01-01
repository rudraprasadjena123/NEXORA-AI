package ai.nexora.ai.multiagent;

import ai.nexora.entity.MultiAgentSession;

/**
 * Multi-agent execution strategies.
 * Phase 5.2 implements PARALLEL and DEBATE; remaining strategies are reserved in the
 * enum and database schema so they can be enabled cleanly in later phases.
 */
public enum ExecutionStrategy {
    PARALLEL(true),
    DEBATE(true),
    SEQUENTIAL(false),
    CONSENSUS(false),
    RESEARCH_ASSISTED(false);

    private final boolean implemented;

    ExecutionStrategy(boolean implemented) {
        this.implemented = implemented;
    }

    public boolean isImplemented() {
        return implemented;
    }

    public MultiAgentSession.Strategy toEntityStrategy() {
        return MultiAgentSession.Strategy.valueOf(name());
    }
}
