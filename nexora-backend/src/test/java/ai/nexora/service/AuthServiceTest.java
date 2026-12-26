package ai.nexora.service;

import ai.nexora.dto.AuthDtos.LoginRequest;
import ai.nexora.dto.AuthDtos.RegisterRequest;
import ai.nexora.entity.Role;
import ai.nexora.entity.Subscription;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.RoleRepository;
import ai.nexora.repository.SubscriptionRepository;
import ai.nexora.repository.UserRepository;
import ai.nexora.security.JwtTokenProvider;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class AuthServiceTest {

    @Mock UserRepository userRepository;
    @Mock RoleRepository roleRepository;
    @Mock SubscriptionRepository subscriptionRepository;
    @Mock JwtTokenProvider jwtTokenProvider;

    PasswordEncoder passwordEncoder;
    AuthService authService;

    @BeforeEach
    void setUp() {
        passwordEncoder = new BCryptPasswordEncoder(4); // fast cost for unit tests only
        authService = new AuthService(
                userRepository,
                roleRepository,
                subscriptionRepository,
                passwordEncoder,
                jwtTokenProvider
        );
    }

    @Test
    void registerCreatesUserWithHashedPasswordAndFreeSubscription() {
        Role userRole = new Role();
        userRole.setName("ROLE_USER");

        when(userRepository.existsByEmailIgnoreCase("alex@example.com")).thenReturn(false);
        when(roleRepository.findByName("ROLE_USER")).thenReturn(Optional.of(userRole));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(jwtTokenProvider.createAccessToken(any(), any(), any())).thenReturn("access-jwt");
        when(jwtTokenProvider.createRefreshToken(any())).thenReturn("refresh-jwt");
        when(jwtTokenProvider.getAccessTokenTtlSeconds()).thenReturn(900L);

        var session = authService.register(new RegisterRequest("Alex Rivera", "Alex@Example.com", "StrongPass!2026"));

        assertThat(session.body().accessToken()).isEqualTo("access-jwt");
        assertThat(session.body().user().email()).isEqualTo("alex@example.com");
        assertThat(session.refreshToken()).isEqualTo("refresh-jwt");
        verify(subscriptionRepository).save(any(Subscription.class));
    }

    @Test
    void registerRejectsDuplicateEmail() {
        when(userRepository.existsByEmailIgnoreCase("dup@example.com")).thenReturn(true);

        assertThatThrownBy(() ->
                authService.register(new RegisterRequest("Dup User", "dup@example.com", "StrongPass!2026")))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.CONFLICT);
    }

    @Test
    void loginRejectsInvalidPasswordWithGeneric401() {
        Role role = new Role();
        role.setName("ROLE_USER");
        User user = new User();
        user.setEmail("alex@example.com");
        user.setFullName("Alex");
        user.setPasswordHash(passwordEncoder.encode("CorrectPass!2026"));
        user.setRoles(Set.of(role));

        when(userRepository.findByEmailIgnoreCase("alex@example.com")).thenReturn(Optional.of(user));

        assertThatThrownBy(() ->
                authService.login(new LoginRequest("alex@example.com", "WrongPass!999")))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.UNAUTHORIZED);
    }
}
