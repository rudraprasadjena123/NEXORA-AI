package ai.nexora.config;

import com.google.auth.oauth2.GoogleCredentials;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.auth.FirebaseAuth;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Optional;

/**
 * Configures Firebase Admin SDK from environment variables or Application Default Credentials.
 * Never loads service-account keys from the repository.
 */
@Configuration
public class FirebaseConfig {

    private static final Logger log = LoggerFactory.getLogger(FirebaseConfig.class);

    @Bean
    @ConditionalOnMissingBean
    public Optional<FirebaseAuth> firebaseAuth(
            @Value("${nexora.firebase.project-id:}") String projectId,
            @Value("${nexora.firebase.service-account-json:}") String serviceAccountJson) {

        String cleanProjectId = projectId == null ? "" : projectId.trim();
        String cleanJson = serviceAccountJson == null ? "" : serviceAccountJson.trim();

        if (!FirebaseApp.getApps().isEmpty()) {
            return Optional.of(FirebaseAuth.getInstance(FirebaseApp.getApps().get(0)));
        }

        if (cleanProjectId.isEmpty() && cleanJson.isEmpty()) {
            log.warn("FIREBASE_PROJECT_ID is not set. Protected endpoints will reject all Bearer tokens until configured.");
            return Optional.empty();
        }

        try {
            FirebaseOptions.Builder builder = FirebaseOptions.builder();
            if (!cleanProjectId.isEmpty()) {
                builder.setProjectId(cleanProjectId);
            }
            if (!cleanJson.isEmpty()) {
                try (var in = new ByteArrayInputStream(cleanJson.getBytes(StandardCharsets.UTF_8))) {
                    builder.setCredentials(GoogleCredentials.fromStream(in));
                }
                log.info("Initialized Firebase Admin SDK with explicit service account JSON from environment.");
            } else {
                // Verify-only ID-token mode (signature, issuer, audience, expiry) requires no IAM role.
                // If GOOGLE_APPLICATION_CREDENTIALS or ADC is present in the host runtime, use it cleanly.
                try {
                    builder.setCredentials(GoogleCredentials.getApplicationDefault());
                    log.info("Initialized Firebase Admin SDK with Application Default Credentials.");
                } catch (IOException ignored) {
                    log.info("Initialized Firebase Admin SDK in projectId-only ID-token verification mode for project '{}'.", cleanProjectId);
                }
            }
            FirebaseApp app = FirebaseApp.initializeApp(builder.build());
            return Optional.of(FirebaseAuth.getInstance(app));
        } catch (Exception ex) {
            log.error("Failed to initialize Firebase Admin SDK: {}", ex.getMessage());
            return Optional.empty();
        }
    }
}
