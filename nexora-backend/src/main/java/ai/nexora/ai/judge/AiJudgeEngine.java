package ai.nexora.ai.judge;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.ProviderRequest;
import ai.nexora.ai.provider.AIProvider.ProviderResponse;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.concurrent.CompletableFuture;

/**
 * Independent AI Judge & Disagreement Detector service.
 * Always executes using a separately configurable judge model and preserves
 * open uncertainty rather than claiming rubric scores prove factual truth.
 */
@Service
public class AiJudgeEngine {

    public static final String DISCLAIMER =
            "AI-generated evaluation notes assist human review and do not prove factual correctness.";

    public CompletableFuture<ProviderResponse> evaluate(
            AIProvider judgeProvider,
            String judgeModelCode,
            String question,
            List<ProviderResponse> responses,
            int timeoutSeconds) {

        StringBuilder prompt = new StringBuilder();
        prompt.append("Original Question:\n").append(question).append("\n\n");
        for (int i = 0; i < responses.size(); i++) {
            ProviderResponse r = responses.get(i);
            if ("SUCCESS".equals(r.status()) && r.text() != null) {
                prompt.append("Response ").append(i + 1)
                      .append(" (").append(r.providerKey()).append(" / ").append(r.modelCode()).append("):\n")
                      .append(r.text()).append("\n\n");
            }
        }
        prompt.append("Return structured JSON listing similarities, disagreements (CONTRADICTION, ")
              .append("UNSUPPORTED_CLAIM, SCOPE_GAP, TONE_DIFF with severity), rubric observations, ")
              .append("a consolidated answer preserving open conflicts, and uncertainty notes.");

        return judgeProvider.generate(new ProviderRequest(
                judgeModelCode,
                prompt.toString(),
                "You are an impartial independent AI judge. Never invent citations or claim absolute truth.",
                timeoutSeconds
        ));
    }
}
