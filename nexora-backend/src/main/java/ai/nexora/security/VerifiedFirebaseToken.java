package ai.nexora.security;

/**
 * Verified claims extracted exclusively from a cryptographically validated Firebase ID token.
 */
public record VerifiedFirebaseToken(
        String uid,
        String email,
        boolean emailVerified,
        String name,
        String pictureUrl,
        String signInProvider
) {}
