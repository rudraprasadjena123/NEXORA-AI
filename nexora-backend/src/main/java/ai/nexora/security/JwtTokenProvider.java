package ai.nexora.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import jakarta.annotation.PostConstruct;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.Date;
import java.util.List;

@Component
public class JwtTokenProvider {

    private final String base64Secret;
    private final long accessMinutes;
    private final long refreshDays;
    private SecretKey signingKey;

    public JwtTokenProvider(
            @Value("${nexora.security.jwt-secret}") String base64Secret,
            @Value("${nexora.security.access-token-minutes:15}") long accessMinutes,
            @Value("${nexora.security.refresh-token-days:7}") long refreshDays) {
        this.base64Secret = base64Secret;
        this.accessMinutes = accessMinutes;
        this.refreshDays = refreshDays;
    }

    @PostConstruct
    void init() {
        byte[] keyBytes = Base64.getDecoder().decode(base64Secret);
        if (keyBytes.length < 32) {
            throw new IllegalStateException("JWT_SECRET must decode to at least 32 bytes (256 bits).");
        }
        this.signingKey = Keys.hmacShaKeyFor(keyBytes);
    }

    public String createAccessToken(String userId, String email, List<String> roles) {
        Instant now = Instant.now();
        return Jwts.builder()
                .subject(userId)
                .claim("email", email)
                .claim("roles", roles)
                .claim("typ", "access")
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(accessMinutes, ChronoUnit.MINUTES)))
                .signWith(signingKey)
                .compact();
    }

    public String createRefreshToken(String userId) {
        Instant now = Instant.now();
        return Jwts.builder()
                .subject(userId)
                .claim("typ", "refresh")
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(refreshDays, ChronoUnit.DAYS)))
                .signWith(signingKey)
                .compact();
    }

    public Claims parseAndValidate(String token, String expectedType) {
        Claims claims = Jwts.parser()
                .verifyWith(signingKey)
                .build()
                .parseSignedClaims(token)
                .getPayload();
        String type = claims.get("typ", String.class);
        if (!expectedType.equals(type)) {
            throw new IllegalArgumentException("Unexpected token type");
        }
        return claims;
    }

    public long getAccessTokenTtlSeconds() {
        return accessMinutes * 60;
    }

    public long getRefreshTokenTtlSeconds() {
        return refreshDays * 86400;
    }
}
