package ai.nexora.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class UserRateLimitFilterTest {

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void enforcesPerUserBurstLimitWithoutBlockingOtherUsers() throws Exception {
        UserRateLimitFilter filter = new UserRateLimitFilter(5, new ObjectMapper());
        FilterChain chain = mock(FilterChain.class);

        setUser("user-a");
        for (int i = 0; i < 5; i++) {
            MockHttpServletResponse res = new MockHttpServletResponse();
            filter.doFilter(new MockHttpServletRequest("GET", "/api/v1/conversations"), res, chain);
            assertEquals(200, res.getStatus(), "Request " + (i + 1) + " for user-a should pass.");
        }

        MockHttpServletResponse blocked = new MockHttpServletResponse();
        filter.doFilter(new MockHttpServletRequest("GET", "/api/v1/conversations"), blocked, chain);
        assertEquals(429, blocked.getStatus());
        assertNotNull(blocked.getHeader("Retry-After"));

        setUser("user-b");
        MockHttpServletResponse userBRes = new MockHttpServletResponse();
        filter.doFilter(new MockHttpServletRequest("GET", "/api/v1/conversations"), userBRes, chain);
        assertEquals(200, userBRes.getStatus(), "user-b must have an independent rate-limit bucket.");

        verify(chain, times(6)).doFilter(any(), any());
    }

    private void setUser(String userId) {
        AuthenticatedUser principal = new AuthenticatedUser(
                userId, "fb-" + userId, userId + "@example.com", userId, List.of("ROLE_USER"));
        var auth = new UsernamePasswordAuthenticationToken(
                principal, null, List.of(new SimpleGrantedAuthority("ROLE_USER")));
        var ctx = SecurityContextHolder.createEmptyContext();
        ctx.setAuthentication(auth);
        SecurityContextHolder.setContext(ctx);
    }
}
