package ai.nexora.security;

import java.util.List;

/**
 * SecurityContext principal mapped to the authenticated MySQL user record.
 */
public record AuthenticatedUser(
        String userId,
        String firebaseUid,
        String email,
        String fullName,
        List<String> roles
) {}
