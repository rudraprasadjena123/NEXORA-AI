package ai.nexora.ai.research;

import java.time.Instant;
import java.util.List;

/**
 * Pluggable web research search provider abstraction.
 * Implementations must read credentials strictly from environment configuration.
 */
public interface ResearchSearchProvider {

    record SearchHit(
            String url,
            String title,
            String snippet,
            Instant retrievedAt
    ) {}

    record SearchResponse(
            String providerKey,
            List<SearchHit> hits,
            String error
    ) {
        public boolean isSuccess() {
            return error == null;
        }
    }

    String providerKey();

    boolean isConfigured();

    SearchResponse search(String query, int maxResults);
}
