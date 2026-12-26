package ai.nexora.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;

public final class AuthDtos {

    private AuthDtos() {}

    public record RegisterRequest(
            @NotBlank @Size(min = 2, max = 120) String fullName,
            @NotBlank @Email @Size(max = 255) String email,
            @NotBlank @Size(min = 10, max = 72) String password
    ) {}

    public record LoginRequest(
            @NotBlank @Email String email,
            @NotBlank String password
    ) {}

    public record ForgotPasswordRequest(
            @NotBlank @Email String email
    ) {}

    public record ResetPasswordRequest(
            @NotBlank String token,
            @NotBlank @Size(min = 10, max = 72) String newPassword
    ) {}

    public record UserProfileResponse(
            String id,
            String email,
            String fullName,
            String preferredTheme,
            List<String> roles
    ) {}

    public record AuthResponse(
            String accessToken,
            long expiresInSeconds,
            UserProfileResponse user
    ) {}

    public record MessageResponse(String message) {}
}
