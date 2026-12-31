package ai.nexora.security;

import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.service.AuditLogService;
import ai.nexora.service.UserAccountService;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.net.URI;

/**
 * Authenticates incoming requests solely via verified Firebase ID tokens.
 * Never trusts user IDs or email addresses supplied in request bodies or headers.
 */
@Component
public class FirebaseAuthenticationFilter extends OncePerRequestFilter {

    private final FirebaseTokenVerifier tokenVerifier;
    private final UserAccountService userAccountService;
    private final AuditLogService auditLogService;
    private final ObjectMapper objectMapper;

    public FirebaseAuthenticationFilter(
            FirebaseTokenVerifier tokenVerifier,
            UserAccountService userAccountService,
            AuditLogService auditLogService,
            ObjectMapper objectMapper) {
        this.tokenVerifier = tokenVerifier;
        this.userAccountService = userAccountService;
        this.auditLogService = auditLogService;
        this.objectMapper = objectMapper;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {

        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header == null || !header.startsWith("Bearer ")) {
            filterChain.doFilter(request, response);
            return;
        }

        String token = header.substring(7).trim();
        if (token.isEmpty()) {
            writeProblem(response, request, HttpStatus.UNAUTHORIZED, "Unauthorized", "Missing Bearer token.");
            return;
        }

        try {
            VerifiedFirebaseToken verified = tokenVerifier.verify(token);
            AuthenticatedUser principal = userAccountService.findOrProvisionFromToken(verified);
            var authorities = principal.roles().stream()
                    .map(SimpleGrantedAuthority::new)
                    .toList();
            var authentication = new UsernamePasswordAuthenticationToken(principal, null, authorities);
            SecurityContextHolder.getContext().setAuthentication(authentication);
            filterChain.doFilter(request, response);
        } catch (FirebaseTokenVerifier.InvalidTokenException ex) {
            SecurityContextHolder.clearContext();
            auditLogService.record(null, "AUTH_FAILURE", "DENIED", request.getRemoteAddr(),
                    ex.isExpired() ? "expired_token" : "invalid_token");
            writeProblem(response, request, HttpStatus.UNAUTHORIZED, "Unauthorized", ex.getMessage());
        } catch (ApiException ex) {
            SecurityContextHolder.clearContext();
            writeProblem(response, request, ex.getStatus(), ex.getStatus().getReasonPhrase(), ex.getMessage());
        }
    }

    private void writeProblem(
            HttpServletResponse response,
            HttpServletRequest request,
            HttpStatus status,
            String title,
            String detail) throws IOException {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(status, detail);
        pd.setTitle(title);
        pd.setInstance(URI.create(request.getRequestURI()));
        Object reqId = request.getAttribute(CorrelationIdFilter.REQUEST_ID_ATTR);
        if (reqId != null) {
            pd.setProperty("requestId", reqId.toString());
        }
        response.setStatus(status.value());
        response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        objectMapper.writeValue(response.getOutputStream(), pd);
    }
}
