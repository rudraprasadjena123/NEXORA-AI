package ai.nexora.security;

import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.service.AuditLogService;
import ai.nexora.service.UserAccountService;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class FirebaseAuthenticationFilterTest {

    private FirebaseTokenVerifier verifier;
    private UserAccountService userAccountService;
    private AuditLogService auditLogService;
    private FirebaseAuthenticationFilter filter;

    @BeforeEach
    void setUp() {
        verifier = mock(FirebaseTokenVerifier.class);
        userAccountService = mock(UserAccountService.class);
        auditLogService = mock(AuditLogService.class);
        filter = new FirebaseAuthenticationFilter(verifier, userAccountService, auditLogService, new ObjectMapper());
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void authenticatesValidFirebaseBearerTokenAndSetsPrincipal() throws Exception {
        VerifiedFirebaseToken verified = new VerifiedFirebaseToken(
                "fb-uid-123", "alice@example.com", true, "Alice", null, "google.com");
        AuthenticatedUser principal = new AuthenticatedUser(
                "user-uuid-1", "fb-uid-123", "alice@example.com", "Alice", List.of("ROLE_USER"));

        when(verifier.verify("valid-token")).thenReturn(verified);
        when(userAccountService.findOrProvisionFromToken(verified)).thenReturn(principal);

        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/auth/me");
        req.addHeader(HttpHeaders.AUTHORIZATION, "Bearer valid-token");
        MockHttpServletResponse res = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(req, res, chain);

        verify(chain).doFilter(req, res);
        assertNotNull(SecurityContextHolder.getContext().getAuthentication());
        assertEquals(principal, SecurityContextHolder.getContext().getAuthentication().getPrincipal());
    }

    @Test
    void rejectsExpiredTokenWith401ProblemJsonAndAuditsFailure() throws Exception {
        when(verifier.verify("expired-token"))
                .thenThrow(new FirebaseTokenVerifier.InvalidTokenException("Firebase ID token has expired.", true));

        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/conversations");
        req.addHeader(HttpHeaders.AUTHORIZATION, "Bearer expired-token");
        req.setAttribute(CorrelationIdFilter.REQUEST_ID_ATTR, "req-12345678");
        MockHttpServletResponse res = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(req, res, chain);

        verifyNoInteractions(chain);
        assertEquals(401, res.getStatus());
        assertTrue(res.getContentAsString().contains("expired"));
        assertTrue(res.getContentAsString().contains("req-12345678"));
        assertNull(SecurityContextHolder.getContext().getAuthentication());
        verify(auditLogService).record(isNull(), eq("AUTH_FAILURE"), eq("DENIED"), any(), eq("expired_token"));
    }

    @Test
    void returns403WhenMappedAccountIsDisabledOrLocked() throws Exception {
        VerifiedFirebaseToken verified = new VerifiedFirebaseToken(
                "fb-locked", "locked@example.com", true, "Locked", null, "password");
        when(verifier.verify("locked-token")).thenReturn(verified);
        when(userAccountService.findOrProvisionFromToken(verified))
                .thenThrow(new ApiException(HttpStatus.FORBIDDEN, "This account is not active."));

        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/profile");
        req.addHeader(HttpHeaders.AUTHORIZATION, "Bearer locked-token");
        MockHttpServletResponse res = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(req, res, chain);

        verifyNoInteractions(chain);
        assertEquals(403, res.getStatus());
        assertNull(SecurityContextHolder.getContext().getAuthentication());
    }

    @Test
    void passesThroughWhenAuthorizationHeaderIsAbsent() throws Exception {
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/health");
        MockHttpServletResponse res = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(req, res, chain);

        verify(chain).doFilter(req, res);
        verifyNoInteractions(verifier);
    }
}
