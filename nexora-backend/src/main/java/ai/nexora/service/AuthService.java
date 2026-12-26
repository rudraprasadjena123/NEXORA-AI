package ai.nexora.service;

import ai.nexora.dto.AuthDtos.*;
import ai.nexora.entity.Role;
import ai.nexora.entity.Subscription;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.RoleRepository;
import ai.nexora.repository.SubscriptionRepository;
import ai.nexora.repository.UserRepository;
import ai.nexora.security.JwtTokenProvider;
import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

@Service
public class AuthService {

    private final UserRepository userRepository;
    private final RoleRepository roleRepository;
    private final SubscriptionRepository subscriptionRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtTokenProvider jwtTokenProvider;
    private final SecureRandom secureRandom = new SecureRandom();

    public AuthService(
            UserRepository userRepository,
            RoleRepository roleRepository,
            SubscriptionRepository subscriptionRepository,
            PasswordEncoder passwordEncoder,
            JwtTokenProvider jwtTokenProvider) {
        this.userRepository = userRepository;
        this.roleRepository = roleRepository;
        this.subscriptionRepository = subscriptionRepository;
        this.passwordEncoder = passwordEncoder;
        this.jwtTokenProvider = jwtTokenProvider;
    }

    public record IssuedSession(AuthResponse body, String refreshToken) {}

    @Transactional
    public IssuedSession register(RegisterRequest req) {
        String email = req.email().trim().toLowerCase();
        if (userRepository.existsByEmailIgnoreCase(email)) {
            throw new ApiException(HttpStatus.CONFLICT, "An account with this email already exists.");
        }

        Role userRole = roleRepository.findByName("ROLE_USER")
                .orElseThrow(() -> new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "Default role missing."));

        User user = new User();
        user.setFullName(req.fullName().trim());
        user.setEmail(email);
        user.setPasswordHash(passwordEncoder.encode(req.password()));
        user.setRoles(Set.of(userRole));
        User saved = userRepository.save(user);

        Subscription sub = new Subscription();
        sub.setUser(saved);
        sub.setPlanTier(Subscription.PlanTier.FREE);
        sub.setPeriodStart(Instant.now());
        sub.setPeriodEnd(Instant.now().plus(30, ChronoUnit.DAYS));
        subscriptionRepository.save(sub);

        return issueSession(saved);
    }

    @Transactional(readOnly = true)
    public IssuedSession login(LoginRequest req) {
        String email = req.email().trim().toLowerCase();
        User user = userRepository.findByEmailIgnoreCase(email)
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "Invalid email or password."));

        if (user.getAccountStatus() != User.AccountStatus.ACTIVE ||
                !passwordEncoder.matches(req.password(), user.getPasswordHash())) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Invalid email or password.");
        }
        return issueSession(user);
    }

    @Transactional(readOnly = true)
    public IssuedSession refresh(String refreshToken) {
        if (refreshToken == null || refreshToken.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Missing refresh session.");
        }
        try {
            Claims claims = jwtTokenProvider.parseAndValidate(refreshToken, "refresh");
            User user = userRepository.findById(claims.getSubject())
                    .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "Session is no longer valid."));
            if (user.getAccountStatus() != User.AccountStatus.ACTIVE) {
                throw new ApiException(HttpStatus.UNAUTHORIZED, "Account is not active.");
            }
            return issueSession(user);
        } catch (JwtException | IllegalArgumentException ex) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Refresh token is invalid or expired.");
        }
    }

    @Transactional
    public void requestPasswordReset(ForgotPasswordRequest req) {
        userRepository.findByEmailIgnoreCase(req.email().trim().toLowerCase()).ifPresent(user -> {
            byte[] rawBytes = new byte[32];
            secureRandom.nextBytes(rawBytes);
            String token = Base64.getUrlEncoder().withoutPadding().encodeToString(rawBytes);
            user.setResetTokenHash(sha256Hex(token));
            user.setResetExpiresAt(Instant.now().plus(30, ChronoUnit.MINUTES));
            userRepository.save(user);
            // Phase 8 integration: dispatch email containing single-use token via SMTP/provider.
        });
    }

    @Transactional
    public void resetPassword(ResetPasswordRequest req) {
        String hash = sha256Hex(req.token());
        User user = userRepository.findByResetTokenHash(hash)
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "Reset link is invalid or expired."));
        if (user.getResetExpiresAt() == null || user.getResetExpiresAt().isBefore(Instant.now())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Reset link is invalid or expired.");
        }
        user.setPasswordHash(passwordEncoder.encode(req.newPassword()));
        user.setResetTokenHash(null);
        user.setResetExpiresAt(null);
        userRepository.save(user);
    }

    @Transactional(readOnly = true)
    public UserProfileResponse getCurrentUser(String userId) {
        User user = userRepository.findById(userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "User not found."));
        return toProfile(user);
    }

    private IssuedSession issueSession(User user) {
        List<String> roles = user.getRoles().stream().map(Role::getName).sorted().toList();
        String accessToken = jwtTokenProvider.createAccessToken(user.getId(), user.getEmail(), roles);
        String refreshToken = jwtTokenProvider.createRefreshToken(user.getId());
        AuthResponse body = new AuthResponse(accessToken, jwtTokenProvider.getAccessTokenTtlSeconds(), toProfile(user));
        return new IssuedSession(body, refreshToken);
    }

    private UserProfileResponse toProfile(User user) {
        List<String> roles = user.getRoles().stream().map(Role::getName).sorted().toList();
        return new UserProfileResponse(
                user.getId(),
                user.getEmail(),
                user.getFullName(),
                user.getPreferredTheme().name(),
                roles
        );
    }

    private static String sha256Hex(String value) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }
}
