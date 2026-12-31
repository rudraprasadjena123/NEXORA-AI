package ai.nexora.ai.provider;

import ai.nexora.ai.provider.AIProvider.ProviderRequest;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Shared payload builder, response extractor, and SSE delta parser for OpenAI-compatible
 * providers (OpenAI, Groq, OpenRouter, Cerebras).
 */
final class OpenAiCompatibleSupport {

    private OpenAiCompatibleSupport() {}

    static Map<String, Object> buildChatBody(ProviderRequest request, boolean stream, boolean includeStreamUsage) {
        List<Map<String, String>> messages = new ArrayList<>();
        if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
            messages.add(Map.of("role", "system", "content", request.systemInstruction()));
        }
        messages.add(Map.of("role", "user", "content", request.prompt()));

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", request.modelCode());
        body.put("messages", messages);
        body.put("stream", stream);
        if (stream && includeStreamUsage) {
            body.put("stream_options", Map.of("include_usage", true));
        }
        if (request.maxOutputTokens() != null && request.maxOutputTokens() > 0) {
            body.put("max_tokens", request.maxOutputTokens());
        }
        if (request.temperature() != null) {
            body.put("temperature", request.temperature());
        }
        return body;
    }

    static String extractText(Map<String, Object> resp) {
        if (resp == null) return null;
        if (!(resp.get("choices") instanceof List<?> choices) || choices.isEmpty()) return null;
        if (!(choices.get(0) instanceof Map<?, ?> first)) return null;
        if (!(first.get("message") instanceof Map<?, ?> msg)) return null;
        return msg.get("content") instanceof String s ? s : null;
    }

    static Integer extractNestedInt(Map<String, Object> resp, String parentKey, String key) {
        if (resp == null) return null;
        if (resp.get(parentKey) instanceof Map<?, ?> nested && nested.get(key) instanceof Number n) {
            return n.intValue();
        }
        return null;
    }

    static boolean handleSseChunk(Map<String, Object> chunk, SseStreamReader.ChunkSink sink) {
        if (chunk == null) return false;
        Integer inTok = extractNestedInt(chunk, "usage", "prompt_tokens");
        Integer outTok = extractNestedInt(chunk, "usage", "completion_tokens");
        if (inTok != null || outTok != null) {
            sink.mergeUsage(inTok, outTok);
        }
        if (chunk.get("choices") instanceof List<?> choices && !choices.isEmpty()
                && choices.get(0) instanceof Map<?, ?> first) {
            if (first.get("delta") instanceof Map<?, ?> delta
                    && delta.get("content") instanceof String text
                    && !text.isEmpty()) {
                sink.emitDelta(text);
            }
            if (first.get("finish_reason") instanceof String reason && !reason.isBlank()) {
                return false; // Let trailing usage frame arrive before [DONE]
            }
        }
        return false;
    }
}
