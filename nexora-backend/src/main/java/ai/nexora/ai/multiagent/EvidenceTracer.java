package ai.nexora.ai.multiagent;

import ai.nexora.entity.AgentEvidenceLink;

import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Thread-safe citation label and evidence link tracker for one multi-agent session.
 * Produces deterministic labels ([A1], [S1], [D1]) and links final synthesis / agent outputs
 * back to exact persisted execution or source IDs.
 */
public class EvidenceTracer {

    public record TrackedLink(
            String agentExecutionId,
            AgentEvidenceLink.SourceType sourceType,
            String sourceId,
            String citationLabel
    ) {}

    private final AtomicInteger agentCounter = new AtomicInteger(0);
    private final AtomicInteger sourceCounter = new AtomicInteger(0);
    private final AtomicInteger docCounter = new AtomicInteger(0);
    private final List<TrackedLink> links = new CopyOnWriteArrayList<>();

    public String nextAgentLabel() {
        return "[A" + agentCounter.incrementAndGet() + "]";
    }

    public String nextResearchLabel() {
        return "[S" + sourceCounter.incrementAndGet() + "]";
    }

    public String nextDocumentLabel() {
        return "[D" + docCounter.incrementAndGet() + "]";
    }

    public void recordLink(
            String targetExecutionId,
            AgentEvidenceLink.SourceType sourceType,
            String sourceId,
            String citationLabel) {
        if (sourceId == null || sourceId.isBlank() || citationLabel == null || citationLabel.isBlank()) {
            return;
        }
        links.add(new TrackedLink(targetExecutionId, sourceType, sourceId, citationLabel));
    }

    public List<TrackedLink> getLinks() {
        return List.copyOf(links);
    }
}
