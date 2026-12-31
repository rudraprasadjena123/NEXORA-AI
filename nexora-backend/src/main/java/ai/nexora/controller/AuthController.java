package ai.nexora.controller;

import ai.nexora.dto.AuthDtos.UserProfileResponse;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.UserAccountService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Identity endpoints backed exclusively by Firebase ID-token verification.
 * Registration, login, password reset, and token refresh happen directly in Firebase Auth.
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final UserAccountService userAccountService;

    public AuthController(UserAccountService userAccountService) {
        this.userAccountService = userAccountService;
    }

    @GetMapping("/me")
    public ResponseEntity<UserProfileResponse> me(@AuthenticationPrincipal AuthenticatedUser user) {
        requirePrincipal(user);
        return ResponseEntity.ok(userAccountService.getProfileResponse(user.userId()));
    }

    /**
     * Explicit idempotent sync endpoint called after Firebase client sign-in.
     * Identity is read strictly from the verified Bearer token in FirebaseAuthenticationFilter;
     * request body fields are intentionally ignored.
     */
    @PostMapping("/sync")
    public ResponseEntity<UserProfileResponse> sync(@AuthenticationPrincipal AuthenticatedUser user) {
        requirePrincipal(user);
        return ResponseEntity.ok(userAccountService.getProfileResponse(user.userId()));
    }

    private void requirePrincipal(AuthenticatedUser user) {
        if (user == null || user.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
