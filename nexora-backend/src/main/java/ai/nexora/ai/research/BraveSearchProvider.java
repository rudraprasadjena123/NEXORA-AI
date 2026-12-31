package ai.nexora.ai.research;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Brave Web Search API adapter (https://api.search.brave.com/res/v1/web/search).
 * Configured solely via BRAVE_SEARCH_API_KEY.
 */
@Component
public class BraveSearchProvider implements ResearchSearchProvider {

    private final String apiKey;
    private final RestClient restClient;

    public BraveSearchProvider(@Value("${nexora.research.brave-api-key:}") String apiKey) {
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.restClient = RestClient.builder()
                .baseUrl("https://api.search.brave.com")
                .build();
    }

    @Override
    public String providerKey() { return "brave"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public SearchResponse search(String query, int maxResults) {
        if (!isConfigured()) {
            return new SearchResponse(providerKey(), List.of(), "BRAVE_SEARCH_API_KEY is not configured.");
        }
        int clamped = Math.min(10, Math.max(1, maxResults));
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> resp = restClient.get()
                    .uri(uriBuilder -> uriBuilder
                            .path("/res/v1/web/search")
                            .queryParam("q", query)
                            .queryParam("count", clamped)
                            .build())
                    .header("X-Subscription-Token", apiKey)
                    .header("Accept", "application/json")
                    .retrieve()
                    .body(Map.class);

            Instant now = Instant.now();
            List<SearchHit> hits = new ArrayList<>();
            if (resp != null && resp.get("web") instanceof Map<?, ?> web
                    && web.get("results") instanceof List<?> results) {
                for (Object item : results) {
                    if (item instanceof Map<?, ?> m) {
                        String url = m.get("url") instanceof String s ? s.trim() : "";
                        String title = m.get("title") instanceof String s ? s.trim() : url;
                        String desc = m.get("description") instanceof String s ? s.trim() : "";
                        if (!url.isEmpty()) {
                            hits.add(new SearchHit(url, title, desc, now));
                        }
                    }
                }
            }
            return new SearchResponse(providerKey(), hits, null);
        } catch (Exception ex) {
            return new SearchResponse(providerKey(), List.of(), "Brave search retrieval failed.");
        }
    }
}
