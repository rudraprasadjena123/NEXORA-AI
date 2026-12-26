package ai.nexora.controller;

import ai.nexora.ai.router.ModelRouter;
import ai.nexora.entity.User;
import ai.nexora.repository.UserRepository;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/v1/profile")
public class ProfileController {

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final ModelRouter modelRouter;

    public ProfileController(UserRepository userRepository, PasswordEncoder passwordEncoder, ModelRouter modelRouter) {
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.modelRouter = modelRouter;
    }

    public record UpdateProfileRequest(String fullName, String theme) {}
    public record UpdatePasswordRequest(String currentPassword, String newPassword) {}
    public record DeleteProfileRequest(Boolean confirmed) {}

    @GetMapping
    public ResponseEntity<?> getProfile(Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        return ResponseEntity.ok(Map.of(
                "id", user.getId(),
                "fullName", user.getFullName(),
                "email", user.getEmail(),
                "theme", user.getPreferredTheme().name().toLowerCase(),
                "plan", "Free Tier (Multi-Model)",
                "persistenceMode", "database",
                "usage", Map.of(
                        "used", modelRouter.getDailyUsed(user.getEmail()),
                        "limit", modelRouter.getDailyLimit()
                )
        ));
    }

    @PutMapping
    public ResponseEntity<?> updateProfile(@RequestBody UpdateProfileRequest req, Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        if (req.fullName() != null) {
            String trimmed = req.fullName().trim();
            if (trimmed.isEmpty() || trimmed.length() > 120) {
                return ResponseEntity.badRequest().body(Map.of("error", "Display name must be between 1 and 120 characters."));
            }
            user.setFullName(trimmed);
        }
        if (req.theme() != null) {
            try {
                user.setPreferredTheme(User.ThemePreference.valueOf(req.theme().trim().toUpperCase()));
            } catch (IllegalArgumentException ignored) {
                // Keep existing theme if invalid value provided
            }
        }
        User saved = userRepository.save(user);
        return ResponseEntity.ok(Map.of(
                "id", saved.getId(),
                "fullName", saved.getFullName(),
                "email", saved.getEmail(),
                "theme", saved.getPreferredTheme().name().toLowerCase(),
                "persistenceMode", "database"
        ));
    }

    @PutMapping("/password")
    public ResponseEntity<?> updatePassword(@RequestBody UpdatePasswordRequest req, Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        if (req.currentPassword() == null || !passwordEncoder.matches(req.currentPassword(), user.getPasswordHash())) {
            return ResponseEntity.badRequest().body(Map.of("error", "Current password is incorrect."));
        }
        if (req.newPassword() == null || req.newPassword().length() < 8) {
            return ResponseEntity.badRequest().body(Map.of("error", "New password must be at least 8 characters."));
        }
        user.setPasswordHash(passwordEncoder.encode(req.newPassword()));
        userRepository.save(user);
        return ResponseEntity.ok(Map.of("updated", true, "message", "Password updated successfully."));
    }

    @DeleteMapping
    public ResponseEntity<?> deleteProfile(@RequestBody DeleteProfileRequest req, Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        if (!Boolean.TRUE.equals(req.confirmed())) {
            return ResponseEntity.badRequest().body(Map.of("error", "Account deletion must be explicitly confirmed."));
        }
        user.setAccountStatus(User.AccountStatus.DELETED);
        userRepository.save(user);
        return ResponseEntity.ok(Map.of("deleted", true));
    }

    private User resolveActiveUser(Authentication auth) {
        if (auth == null || auth.getName() == null) return null;
        return userRepository.findByEmailIgnoreCase(auth.getName())
                .filter(u -> u.getAccountStatus() == User.AccountStatus.ACTIVE)
                .orElse(null);
    }
}
