package ai.nexora.ai.provider;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * Centralized timeout, retry, circuit-breaker, and concurrency limits for all AI provider adapters.
 */
@Component
@ConfigurationProperties(prefix = "nexora.ai.reliability")
public class ProviderReliabilityConfig {

    private int connectTimeoutSeconds = 5;
    private int readTimeoutSeconds = 45;
    private int overallTimeoutSeconds = 65;
    private int maxRetries = 2;
    private long initialBackoffMs = 350L;
    private long maxBackoffMs = 4000L;
    private int circuitFailureThreshold = 3;
    private int circuitOpenDurationSeconds = 30;
    private int maxConcurrentPerProvider = 4;
    private int maxConcurrentTotal = 16;

    public static ProviderReliabilityConfig defaults() {
        return new ProviderReliabilityConfig();
    }

    public int getConnectTimeoutSeconds() { return connectTimeoutSeconds; }
    public void setConnectTimeoutSeconds(int v) { this.connectTimeoutSeconds = Math.max(1, v); }

    public int getReadTimeoutSeconds() { return readTimeoutSeconds; }
    public void setReadTimeoutSeconds(int v) { this.readTimeoutSeconds = Math.max(1, v); }

    public int getOverallTimeoutSeconds() { return overallTimeoutSeconds; }
    public void setOverallTimeoutSeconds(int v) { this.overallTimeoutSeconds = Math.max(1, v); }

    public int getMaxRetries() { return maxRetries; }
    public void setMaxRetries(int v) { this.maxRetries = Math.min(5, Math.max(0, v)); }

    public long getInitialBackoffMs() { return initialBackoffMs; }
    public void setInitialBackoffMs(long v) { this.initialBackoffMs = Math.max(10L, v); }

    public long getMaxBackoffMs() { return maxBackoffMs; }
    public void setMaxBackoffMs(long v) { this.maxBackoffMs = Math.max(initialBackoffMs, v); }

    public int getCircuitFailureThreshold() { return circuitFailureThreshold; }
    public void setCircuitFailureThreshold(int v) { this.circuitFailureThreshold = Math.max(1, v); }

    public int getCircuitOpenDurationSeconds() { return circuitOpenDurationSeconds; }
    public void setCircuitOpenDurationSeconds(int v) { this.circuitOpenDurationSeconds = Math.max(1, v); }

    public int getMaxConcurrentPerProvider() { return maxConcurrentPerProvider; }
    public void setMaxConcurrentPerProvider(int v) { this.maxConcurrentPerProvider = Math.max(1, v); }

    public int getMaxConcurrentTotal() { return maxConcurrentTotal; }
    public void setMaxConcurrentTotal(int v) { this.maxConcurrentTotal = Math.max(1, v); }
}
