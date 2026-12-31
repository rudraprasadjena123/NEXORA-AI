package ai.nexora.security;

import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * Versioned AES-256-GCM encryption service for optional user-supplied provider API keys.
 *
 * Security properties:
 * - Generates a fresh 12-byte (96-bit) cryptographically random nonce per encryption via SecureRandom.
 * - Uses a 128-bit GCM authentication tag; any tampering with ciphertext, IV, or AAD fails decryption.
 * - Supports optional Associated Authenticated Data (AAD) to bind ciphertext to owner/provider/version.
 * - Supports zero-downtime key rotation via `ENCRYPTION_KEY_VERSION` and `ENCRYPTION_PREVIOUS_KEYS`
 *   (format: "1:base64Key,2:base64Key").
 * - Safe at startup when `ENCRYPTION_MASTER_KEY` is blank.
 */
@Service
public class AesEncryptionService {

    private static final Logger log = LoggerFactory.getLogger(AesEncryptionService.class);
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    private final String base64MasterKey;
    private final int activeKeyVersion;
    private final String previousKeysCsv;
    private final SecureRandom secureRandom = new SecureRandom();
    private Map<Integer, SecretKey> keyring = Collections.emptyMap();

    public AesEncryptionService(String base64MasterKey) {
        this(base64MasterKey, 1, "");
    }

    @org.springframework.beans.factory.annotation.Autowired
    public AesEncryptionService(
            @Value("${nexora.security.encryption-master-key:}") String base64MasterKey,
            @Value("${nexora.security.encryption-key-version:1}") int activeKeyVersion,
            @Value("${nexora.security.encryption-previous-keys:}") String previousKeysCsv) {
        this.base64MasterKey = base64MasterKey == null ? "" : base64MasterKey.trim();
        this.activeKeyVersion = Math.max(1, activeKeyVersion);
        this.previousKeysCsv = previousKeysCsv == null ? "" : previousKeysCsv.trim();
    }

    @PostConstruct
    void init() {
        Map<Integer, SecretKey> map = new HashMap<>();
        if (!base64MasterKey.isEmpty()) {
            map.put(activeKeyVersion, decodeKey("ENCRYPTION_MASTER_KEY", base64MasterKey));
        } else {
            log.info("ENCRYPTION_MASTER_KEY is not set; per-user credential encryption is disabled until configured.");
        }
        if (!previousKeysCsv.isEmpty()) {
            for (String entry : previousKeysCsv.split(",")) {
                String trimmed = entry.trim();
                if (trimmed.isEmpty()) continue;
                int sep = trimmed.indexOf(':');
                if (sep <= 0 || sep >= trimmed.length() - 1) {
                    throw new IllegalStateException("ENCRYPTION_PREVIOUS_KEYS entries must use 'version:base64Key' format.");
                }
                int version = Integer.parseInt(trimmed.substring(0, sep).trim());
                if (version == activeKeyVersion) {
                    throw new IllegalStateException("ENCRYPTION_PREVIOUS_KEYS must not duplicate active ENCRYPTION_KEY_VERSION.");
                }
                map.put(version, decodeKey("ENCRYPTION_PREVIOUS_KEYS[v" + version + "]", trimmed.substring(sep + 1).trim()));
            }
        }
        this.keyring = Collections.unmodifiableMap(map);
    }

    public boolean isConfigured() {
        return keyring.containsKey(activeKeyVersion);
    }

    public int getActiveKeyVersion() {
        return activeKeyVersion;
    }

    public record EncryptedPayload(String ciphertextBase64, byte[] iv, String last4, int keyVersion) {}

    public EncryptedPayload encrypt(String plaintext) {
        return encrypt(plaintext, null);
    }

    public EncryptedPayload encrypt(String plaintext, String aad) {
        SecretKey activeKey = keyring.get(activeKeyVersion);
        if (activeKey == null) {
            throw new IllegalStateException("ENCRYPTION_MASTER_KEY is not configured for AES-256 encryption.");
        }
        if (plaintext == null || plaintext.isEmpty()) {
            throw new IllegalArgumentException("Plaintext to encrypt must not be empty.");
        }
        try {
            byte[] iv = new byte[IV_BYTES];
            secureRandom.nextBytes(iv);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, activeKey, new GCMParameterSpec(TAG_BITS, iv));
            if (aad != null && !aad.isEmpty()) {
                cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            }
            byte[] encrypted = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            String last4 = plaintext.length() >= 4
                    ? plaintext.substring(plaintext.length() - 4)
                    : plaintext;
            return new EncryptedPayload(Base64.getEncoder().encodeToString(encrypted), iv, last4, activeKeyVersion);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to encrypt provider credential", ex);
        }
    }

    public String decrypt(String ciphertextBase64, byte[] iv) {
        return decrypt(ciphertextBase64, iv, activeKeyVersion, null);
    }

    public String decrypt(String ciphertextBase64, byte[] iv, int keyVersion, String aad) {
        SecretKey key = keyring.get(keyVersion);
        if (key == null) {
            throw new IllegalStateException("No AES decryption key configured for version " + keyVersion + ".");
        }
        if (iv == null || iv.length != IV_BYTES) {
            throw new IllegalArgumentException("AES-GCM IV must be exactly " + IV_BYTES + " bytes.");
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            if (aad != null && !aad.isEmpty()) {
                cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            }
            byte[] decoded = Base64.getDecoder().decode(ciphertextBase64);
            return new String(cipher.doFinal(decoded), StandardCharsets.UTF_8);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to decrypt or authenticate provider credential (invalid key, IV, AAD, or tampered ciphertext).", ex);
        }
    }

    /**
     * Rotates ciphertext encrypted with an older key version onto the current active key version
     * using a fresh 12-byte nonce.
     */
    public EncryptedPayload reEncrypt(String ciphertextBase64, byte[] iv, int oldKeyVersion, String aad) {
        String plaintext = decrypt(ciphertextBase64, iv, oldKeyVersion, aad);
        return encrypt(plaintext, aad);
    }

    private SecretKey decodeKey(String name, String base64) {
        byte[] keyBytes;
        try {
            keyBytes = Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException(name + " must be valid Base64.", ex);
        }
        if (keyBytes.length != 32) {
            throw new IllegalStateException(name + " must decode to exactly 32 bytes for AES-256.");
        }
        return new SecretKeySpec(keyBytes, "AES");
    }
}
