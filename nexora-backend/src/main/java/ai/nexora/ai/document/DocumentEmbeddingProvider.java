package ai.nexora.ai.document;

import java.util.List;

/**
 * Future embedding-provider abstraction for semantic vector RAG.
 * Until a real embedding provider and vector store are configured, document retrieval
 * uses explicit MySQL-backed keyword matching via KeywordRetrievalService.
 */
public interface DocumentEmbeddingProvider {

    String providerKey();

    boolean isConfigured();

    List<float[]> embed(List<String> texts);
}
