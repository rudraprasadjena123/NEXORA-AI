package ai.nexora.controller;

import ai.nexora.dto.ApiDtos.DeleteProfileRequest;
import ai.nexora.dto.ApiDtos.UpdateProfileRequest;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.UserRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.AuditLogService;
import ai.nexora.service.QuotaService;
import ai.nexora.service.UserAccountService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * User profile endpoints scoped strictly to the verified Firebase-mapped user.
 * Password changes are managed exclusively by Firebase Authentication.
 */
@RestController
@RequestMapping("/api/v1/profile")
public class ProfileController {

    private final UserRepository userRepository;
    private final UserAccountService userAccountService;
    private final QuotaService quotaService;
    private final AuditLogService auditLogService;

    public ProfileController(
            UserRepository userRepository,
            UserAccountService userAccountService,
            QuotaService quotaService,
            AuditLogService auditLogService) {
        this.userRepository = userRepository;
        this.userAccountService = userAccountService;
        this.quotaService = quotaService;
        this.auditLogService = auditLogService;
    }

    @GetMapping
    public ResponseEntity<Map<String, Object>> getProfile(@AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        User user = userAccountService.getActiveUserOrThrow(principal.userId());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", user.getId());
        body.put("firebaseUid", user.getFirebaseUid());
        body.put("fullName", user.getFullName());
        body.put("email", user.getEmail());
        body.put("photoUrl", user.getPhotoUrl());
        body.put("emailVerified", user.isEmailVerified());
        body.put("authProvider", user.getAuthProvider());
        body.put("theme", user.getPreferredTheme().name().toLowerCase(Locale.ROOT));
        body.put("plan", "Free Tier (Multi-Model)");
        body.put("persistenceMode", "database");
        body.put("usage", Map.of(
                "used", quotaService.getDailyUsed(user.getId()),
                "limit", quotaService.resolveDailyLimit(user.getId())
        ));
        return ResponseEntity.ok(body);
    }

    @PutMapping
    public ResponseEntity<Map<String, Object>> updateProfile(
            @Valid @RequestBody UpdateProfileRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal,
            HttpServletRequest request) {
        requirePrincipal(principal);
        User user = userAccountService.getActiveUserOrThrow(principal.userId());

        if (req.fullName() != null) {
            String trimmed = req.fullName().trim();
            if (trimmed.isEmpty() || trimmed.length() > 120) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "Display name must be between 1 and 120 characters.");
            }
            user.setFullName(trimmed);
        }
        if (req.theme() != null && !req.theme().isBlank()) {
            try {
                user.setPreferredTheme(User.ThemePreference.valueOf(req.theme().trim().toUpperCase(Locale.ROOT)));
            } catch (IllegalArgumentException ex) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "Theme must be light, dark, or system.");
            }
        }
        User saved = userRepository.save(user);
        auditLogService.record(saved.getId(), "PROFILE_UPDATED", "SUCCESS", request.getRemoteAddr(), "profile_fields");

        return ResponseEntity.ok(Map.of(
                "id", saved.getId(),
                "fullName", saved.getFullName(),
                "email", saved.getEmail(),
                "theme", saved.getPreferredTheme().name().toLowerCase(Locale.ROOT),
                "persistenceMode", "database"
        ));
    }

    @DeleteMapping
    public ResponseEntity<Map<String, Object>> deleteProfile(
            @RequestBody DeleteProfileRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal,
            HttpServletRequest request) {
        requirePrincipal(principal);
        if (req == null || !Boolean.TRUE.equals(req.confirmed())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Account deletion must be explicitly confirmed.");
        }
        var result = userAccountService.deleteAccount(principal.userId(), request.getRemoteAddr());
        HttpStatus status = result.deletionStatus() == User.DeletionStatus.COMPLETED
                ? HttpStatus.OK
                : HttpStatus.ACCEPTED;
        return ResponseEntity.status(status).body(Map.of(
                "deleted", true,
                "deletionStatus", result.deletionStatus().name(),
                "remoteDeleteStatus", result.remoteDeleteStatus().name(),
                "message", result.message()
        ));
    }

    private void requirePrincipal(AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
