package ai.nexora.security;

import jakarta.annotation.PostConstruct;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;

@Service
public class AesEncryptionService {

    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    private final String base64MasterKey;
    private final SecureRandom secureRandom = new SecureRandom();
    private SecretKey secretKey;

    public AesEncryptionService(@Value("${nexora.security.encryption-master-key}") String base64MasterKey) {
        this.base64MasterKey = base64MasterKey;
    }

    @PostConstruct
    void init() {
        byte[] keyBytes = Base64.getDecoder().decode(base64MasterKey);
        if (keyBytes.length != 32) {
            throw new IllegalStateException("ENCRYPTION_MASTER_KEY must decode to exactly 32 bytes for AES-256.");
        }
        this.secretKey = new SecretKeySpec(keyBytes, "AES");
    }

    public record EncryptedPayload(String ciphertextBase64, byte[] iv, String last4) {}

    public EncryptedPayload encrypt(String plaintext) {
        try {
            byte[] iv = new byte[IV_BYTES];
            secureRandom.nextBytes(iv);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey, new GCMParameterSpec(TAG_BITS, iv));
            byte[] encrypted = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            String last4 = plaintext.length() >= 4
                    ? plaintext.substring(plaintext.length() - 4)
                    : plaintext;
            return new EncryptedPayload(Base64.getEncoder().encodeToString(encrypted), iv, last4);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to encrypt provider credential", ex);
        }
    }

    public String decrypt(String ciphertextBase64, byte[] iv) {
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(TAG_BITS, iv));
            byte[] decoded = Base64.getDecoder().decode(ciphertextBase64);
            return new String(cipher.doFinal(decoded), StandardCharsets.UTF_8);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to decrypt provider credential", ex);
        }
    }
}
