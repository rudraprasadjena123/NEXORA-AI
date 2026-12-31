package ai.nexora.ai.research;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Tavily Search API adapter (https://api.tavily.com/search).
 * Configured solely via TAVILY_API_KEY.
 */
@Component
public class TavilySearchProvider implements ResearchSearchProvider {

    private final String apiKey;
    private final RestClient restClient;

    public TavilySearchProvider(@Value("${nexora.research.tavily-api-key:}") String apiKey) {
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.restClient = RestClient.builder()
                .baseUrl("https://api.tavily.com")
                .build();
    }

    @Override
    public String providerKey() { return "tavily"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public SearchResponse search(String query, int maxResults) {
        if (!isConfigured()) {
            return new SearchResponse(providerKey(), List.of(), "TAVILY_API_KEY is not configured.");
        }
        int clamped = Math.min(10, Math.max(1, maxResults));
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> resp = restClient.post()
                    .uri("/search")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of(
                            "api_key", apiKey,
                            "query", query,
                            "max_results", clamped,
                            "search_depth", "basic"
                    ))
                    .retrieve()
                    .body(Map.class);

            Instant now = Instant.now();
            List<SearchHit> hits = new ArrayList<>();
            if (resp != null && resp.get("results") instanceof List<?> results) {
                for (Object item : results) {
                    if (item instanceof Map<?, ?> m) {
                        String url = m.get("url") instanceof String s ? s.trim() : "";
                        String title = m.get("title") instanceof String s ? s.trim() : url;
                        String content = m.get("content") instanceof String s ? s.trim() : "";
                        if (!url.isEmpty()) {
                            hits.add(new SearchHit(url, title, content, now));
                        }
                    }
                }
            }
            return new SearchResponse(providerKey(), hits, null);
        } catch (Exception ex) {
            return new SearchResponse(providerKey(), List.of(), "Tavily search retrieval failed.");
        }
    }
}
