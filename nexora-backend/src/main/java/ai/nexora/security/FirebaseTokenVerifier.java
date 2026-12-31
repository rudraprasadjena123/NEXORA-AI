package ai.nexora.security;

/**
 * Verifies Firebase ID tokens (signature, issuer, audience, expiry, and optional revocation).
 */
public interface FirebaseTokenVerifier {

    VerifiedFirebaseToken verify(String idToken) throws InvalidTokenException;

    class InvalidTokenException extends RuntimeException {
        private final boolean expired;

        public InvalidTokenException(String message, boolean expired) {
            super(message);
            this.expired = expired;
        }

        public InvalidTokenException(String message, boolean expired, Throwable cause) {
            super(message, cause);
            this.expired = expired;
        }

        public boolean isExpired() {
            return expired;
        }
    }
}
