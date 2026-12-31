package ai.nexora.security;

import com.google.firebase.auth.AuthErrorCode;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseAuthException;
import com.google.firebase.auth.FirebaseToken;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Verifies Firebase ID tokens via Firebase Admin SDK with explicit defense-in-depth checks on
 * issuer, audience, subject UID, and expiration.
 *
 * Revocation policy:
 * - Signature, issuer, audience, and expiry checks work with projectId-only config (no IAM role).
 * - Revocation checks (`nexora.firebase.check-revoked=true`) call the Firebase Auth backend and
 *   require IAM `roles/firebaseauth.viewer` on a user-owned Firebase project.
 */
@Service
public class FirebaseAdminTokenVerifier implements FirebaseTokenVerifier {

    private final Optional<FirebaseAuth> firebaseAuth;
    private final String expectedProjectId;
    private final boolean checkRevoked;

    public FirebaseAdminTokenVerifier(
            Optional<FirebaseAuth> firebaseAuth,
            @Value("${nexora.firebase.project-id:}") String expectedProjectId,
            @Value("${nexora.firebase.check-revoked:false}") boolean checkRevoked) {
        this.firebaseAuth = firebaseAuth;
        this.expectedProjectId = expectedProjectId == null ? "" : expectedProjectId.trim();
        this.checkRevoked = checkRevoked;
    }

    @Override
    public VerifiedFirebaseToken verify(String idToken) throws InvalidTokenException {
        if (idToken == null || idToken.isBlank()) {
            throw new InvalidTokenException("Missing bearer token.", false);
        }
        FirebaseAuth auth = firebaseAuth.orElseThrow(() ->
                new InvalidTokenException("Firebase authentication is not configured on the server.", false));

        try {
            FirebaseToken decoded = auth.verifyIdToken(idToken.trim(), checkRevoked);
            String uid = decoded.getUid();
            if (uid == null || uid.isBlank()) {
                throw new InvalidTokenException("Token missing subject UID.", false);
            }
            validateDefenseInDepthClaims(decoded.getClaims());

            String signInProvider = extractSignInProvider(decoded.getClaims());
            return new VerifiedFirebaseToken(
                    uid,
                    decoded.getEmail(),
                    decoded.isEmailVerified(),
                    decoded.getName(),
                    decoded.getPicture(),
                    signInProvider
            );
        } catch (FirebaseAuthException ex) {
            AuthErrorCode code = ex.getAuthErrorCode();
            boolean expired = code == AuthErrorCode.EXPIRED_ID_TOKEN;
            String msg = expired
                    ? "Firebase ID token has expired."
                    : (code == AuthErrorCode.REVOKED_ID_TOKEN
                            ? "Firebase ID token has been revoked."
                            : (code == AuthErrorCode.USER_DISABLED
                                    ? "Firebase user account has been disabled."
                                    : "Invalid Firebase ID token."));
            throw new InvalidTokenException(msg, expired, ex);
        } catch (IllegalArgumentException ex) {
            throw new InvalidTokenException("Malformed Firebase ID token.", false, ex);
        }
    }

    void validateDefenseInDepthClaims(Map<String, Object> claims) {
        if (claims == null) {
            throw new InvalidTokenException("Firebase token claims are missing.", false);
        }
        Object expObj = claims.get("exp");
        if (expObj instanceof Number expSeconds) {
            if (expSeconds.longValue() <= Instant.now().getEpochSecond()) {
                throw new InvalidTokenException("Firebase ID token has expired.", true);
            }
        }
        if (!expectedProjectId.isEmpty()) {
            String expectedIssuer = "https://securetoken.google.com/" + expectedProjectId;
            Object issObj = claims.get("iss");
            if (!(issObj instanceof String iss) || !expectedIssuer.equals(iss)) {
                throw new InvalidTokenException("Firebase token issuer mismatch.", false);
            }
            Object audObj = claims.get("aud");
            boolean audValid = (audObj instanceof String audStr && expectedProjectId.equals(audStr))
                    || (audObj instanceof List<?> audList && audList.contains(expectedProjectId));
            if (!audValid) {
                throw new InvalidTokenException("Firebase token audience mismatch.", false);
            }
        }
    }

    private String extractSignInProvider(Map<String, Object> claims) {
        if (claims == null) return "unknown";
        Object firebaseObj = claims.get("firebase");
        if (firebaseObj instanceof Map<?, ?> fb && fb.get("sign_in_provider") instanceof String p && !p.isBlank()) {
            return p;
        }
        return "unknown";
    }
}
