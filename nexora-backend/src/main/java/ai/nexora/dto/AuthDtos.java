package ai.nexora.dto;

import java.util.List;

/**
 * Identity DTOs for Firebase-authenticated sessions.
 * Legacy password login, registration, and JWT refresh DTOs have been removed.
 */
public final class AuthDtos {

    private AuthDtos() {}

    public record UserProfileResponse(
            String id,
            String firebaseUid,
            String email,
            String fullName,
            String photoUrl,
            boolean emailVerified,
            String authProvider,
            String preferredTheme,
            List<String> roles
    ) {}

    public record MessageResponse(String message) {}
}
