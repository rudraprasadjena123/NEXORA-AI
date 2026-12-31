package ai.nexora.ai.provider;

import ai.nexora.ai.provider.AIProvider.ProviderErrorCode;

import java.net.http.HttpHeaders;
import java.net.http.HttpTimeoutException;
import java.util.Optional;

/**
 * Normalizes upstream HTTP statuses and transport exceptions into safe structured errors
 * without leaking API keys, raw provider error dumps, or stack traces.
 */
public final class ProviderErrorMapper {

    private ProviderErrorMapper() {}

    public record MappedError(
            String status,
            ProviderErrorCode code,
            String message,
            boolean retryable,
            Long retryAfterMs
    ) {}

    public static MappedError mapHttpStatus(String providerName, int httpStatus, HttpHeaders headers) {
        Long retryAfterMs = parseRetryAfterMs(headers);
        if (httpStatus == 401 || httpStatus == 403) {
            return new MappedError("ERROR", ProviderErrorCode.AUTH_FAILED,
                    providerName + " rejected credentials (HTTP " + httpStatus + ").", false, null);
        }
        if (httpStatus == 429) {
            return new MappedError("RATE_LIMITED", ProviderErrorCode.RATE_LIMITED,
                    providerName + " rate limit reached (HTTP 429).", true, retryAfterMs);
        }
        if (httpStatus == 408 || httpStatus == 504) {
            return new MappedError("TIMEOUT", ProviderErrorCode.TIMEOUT,
                    providerName + " timed out (HTTP " + httpStatus + ").", true, retryAfterMs);
        }
        if (httpStatus == 400 || httpStatus == 404 || httpStatus == 422) {
            return new MappedError("ERROR", ProviderErrorCode.UPSTREAM_ERROR,
                    providerName + " rejected the request (HTTP " + httpStatus + ").", false, null);
        }
        if (httpStatus >= 500) {
            return new MappedError("ERROR", ProviderErrorCode.UPSTREAM_ERROR,
                    providerName + " experienced a temporary server error (HTTP " + httpStatus + ").", true, retryAfterMs);
        }
        return new MappedError("ERROR", ProviderErrorCode.UPSTREAM_ERROR,
                providerName + " returned unexpected HTTP " + httpStatus + ".", false, null);
    }

    public static MappedError mapException(String providerName, Throwable ex, boolean cancelled) {
        if (cancelled) {
            return new MappedError("CANCELLED", ProviderErrorCode.CANCELLED,
                    providerName + " request was cancelled.", false, null);
        }
        if (ex instanceof HttpTimeoutException || (ex.getMessage() != null && ex.getMessage().toLowerCase().contains("timed out"))) {
            return new MappedError("TIMEOUT", ProviderErrorCode.TIMEOUT,
                    providerName + " request timed out.", true, null);
        }
        return new MappedError("ERROR", ProviderErrorCode.UPSTREAM_ERROR,
                providerName + " request failed due to a network or upstream error.", true, null);
    }

    public static Long parseRetryAfterMs(HttpHeaders headers) {
        if (headers == null) return null;
        Optional<String> val = headers.firstValue("Retry-After");
        if (val.isEmpty()) return null;
        try {
            long seconds = Long.parseLong(val.get().trim());
            return seconds > 0 ? Math.min(seconds * 1000L, 15_000L) : null;
        } catch (NumberFormatException ignored) {
            return null;
        }
    }
}
