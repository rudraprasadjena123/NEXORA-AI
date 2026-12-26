package ai.nexora.controller;

import ai.nexora.dto.AuthDtos.*;
import ai.nexora.security.JwtTokenProvider;
import ai.nexora.service.AuthService;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private static final String REFRESH_COOKIE = "nexora_refresh";

    private final AuthService authService;
    private final JwtTokenProvider jwtTokenProvider;
    private final boolean cookieSecure;
    private final Set<String> allowedOrigins;

    public AuthController(
            AuthService authService,
            JwtTokenProvider jwtTokenProvider,
            @Value("${nexora.security.cookie-secure:true}") boolean cookieSecure,
            @Value("${nexora.security.cors-allowed-origins:}") String allowedOriginsCsv) {
        this.authService = authService;
        this.jwtTokenProvider = jwtTokenProvider;
        this.cookieSecure = cookieSecure;
        this.allowedOrigins = Arrays.stream(allowedOriginsCsv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty() && !"*".equals(s))
                .collect(Collectors.toUnmodifiableSet());
    }

    @PostMapping("/register")
    public ResponseEntity<AuthResponse> register(
            @Valid @RequestBody RegisterRequest request,
            HttpServletResponse response) {
        var session = authService.register(request);
        attachRefreshCookie(response, session.refreshToken(), jwtTokenProvider.getRefreshTokenTtlSeconds());
        return ResponseEntity.status(HttpStatus.CREATED).body(session.body());
    }

    @PostMapping("/login")
    public ResponseEntity<AuthResponse> login(
            @Valid @RequestBody LoginRequest request,
            HttpServletResponse response) {
        var session = authService.login(request);
        attachRefreshCookie(response, session.refreshToken(), jwtTokenProvider.getRefreshTokenTtlSeconds());
        return ResponseEntity.ok(session.body());
    }

    @PostMapping("/refresh")
    public ResponseEntity<AuthResponse> refresh(
            @CookieValue(name = REFRESH_COOKIE, required = false) String refreshToken,
            @RequestHeader(value = "X-Requested-With", required = false) String requestedWith,
            @RequestHeader(value = HttpHeaders.ORIGIN, required = false) String origin,
            HttpServletResponse response) {
        boolean hasCustomHeader = requestedWith != null && !requestedWith.isBlank();
        boolean hasAllowedOrigin = origin != null && allowedOrigins.contains(origin.trim());
        if (!hasCustomHeader && !hasAllowedOrigin) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        var session = authService.refresh(refreshToken);
        attachRefreshCookie(response, session.refreshToken(), jwtTokenProvider.getRefreshTokenTtlSeconds());
        return ResponseEntity.ok(session.body());
    }

    @PostMapping("/logout")
    public ResponseEntity<MessageResponse> logout(HttpServletResponse response) {
        attachRefreshCookie(response, "", 0);
        return ResponseEntity.ok(new MessageResponse("Signed out successfully."));
    }

    @PostMapping("/forgot-password")
    public ResponseEntity<MessageResponse> forgotPassword(@Valid @RequestBody ForgotPasswordRequest request) {
        authService.requestPasswordReset(request);
        return ResponseEntity.ok(new MessageResponse(
                "If an account exists for that email, recovery instructions have been prepared."
        ));
    }

    @PostMapping("/reset-password")
    public ResponseEntity<MessageResponse> resetPassword(@Valid @RequestBody ResetPasswordRequest request) {
        authService.resetPassword(request);
        return ResponseEntity.ok(new MessageResponse("Password updated. You may now sign in."));
    }

    @GetMapping("/me")
    public ResponseEntity<UserProfileResponse> me(Authentication authentication) {
        return ResponseEntity.ok(authService.getCurrentUser(authentication.getName()));
    }

    private void attachRefreshCookie(HttpServletResponse response, String value, long maxAgeSeconds) {
        ResponseCookie cookie = ResponseCookie.from(REFRESH_COOKIE, value)
                .httpOnly(true)
                .secure(cookieSecure)
                .sameSite(cookieSecure ? "None" : "Lax")
                .path("/api/v1/auth")
                .maxAge(maxAgeSeconds)
                .build();
        String headerValue = cookieSecure ? cookie.toString() + "; Partitioned" : cookie.toString();
        response.addHeader(HttpHeaders.SET_COOKIE, headerValue);
    }
}
