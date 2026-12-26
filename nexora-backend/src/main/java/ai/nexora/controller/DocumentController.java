package ai.nexora.controller;

import ai.nexora.ai.document.DocumentExtractor;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/documents")
public class DocumentController {

    private final DocumentExtractor documentExtractor;
    private final ModelRouter modelRouter;

    public DocumentController(DocumentExtractor documentExtractor, ModelRouter modelRouter) {
        this.documentExtractor = documentExtractor;
        this.modelRouter = modelRouter;
    }

    public record AnalyzeDocumentRequest(
            String filename,
            String mimeType,
            String mode,
            String question,
            String textContent
    ) {}

    @PostMapping("/analyze")
    public ResponseEntity<Map<String, Object>> analyze(@RequestBody AnalyzeDocumentRequest req, Authentication auth) {
        String safeName = documentExtractor.sanitizeFilename(req.filename());
        String text = req.textContent() == null ? "" : req.textContent().trim();
        if (text.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Document content appears to be empty."));
        }
        String modelId = "gemini-3.5-flash-lite";
        AIProvider provider = modelRouter.findProviderForModel(modelId)
                .orElseThrow(() -> new IllegalStateException("GEMINI_NOT_REGISTERED"));

        String userKey = auth != null ? auth.getName() : "anonymous";
        int used = modelRouter.consumeQuota(userKey, 1);

        List<DocumentExtractor.TextChunk> chunks = documentExtractor.chunk(text, 3500);
        StringBuilder context = new StringBuilder();
        for (int i = 0; i < Math.min(chunks.size(), 8); i++) {
            context.append("[Chunk ").append(i + 1).append("]\n").append(chunks.get(i).content()).append("\n\n");
        }
        String taskPrompt = "summarize".equalsIgnoreCase(req.mode())
                ? "Summarize the following document clearly:\n\n" + context
                : "Answer this question based strictly on the document:\nQuestion: " + req.question() + "\n\n" + context;

        AIProvider.ProviderResponse resp = provider.generate(
                new AIProvider.ProviderRequest(modelId, taskPrompt, null, 60)
        ).join();

        if (!"SUCCESS".equals(resp.status())) {
            return ResponseEntity.status(502).body(Map.of("error", resp.errorMessage() != null ? resp.errorMessage() : "Document analysis failed."));
        }

        return ResponseEntity.ok(Map.of(
                "filename", safeName,
                "answer", resp.text(),
                "chunkCount", chunks.size(),
                "latencyMs", resp.latencyMs(),
                "modelUsed", modelId,
                "usage", Map.of("used", used, "limit", modelRouter.getDailyLimit())
        ));
    }
}
