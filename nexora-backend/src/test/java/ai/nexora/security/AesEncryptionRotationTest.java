package ai.nexora.security;

import org.junit.jupiter.api.Test;

import java.util.Base64;

import static org.junit.jupiter.api.Assertions.*;

class AesEncryptionRotationTest {

    private static final String KEY_V1 = Base64.getEncoder().encodeToString(new byte[32]);
    private static final String KEY_V2 = Base64.getEncoder().encodeToString(new byte[]{
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
            17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32
    });

    @Test
    void rotatesCiphertextFromV1ToV2WithFreshNonceAndAadBinding() {
        AesEncryptionService v1 = new AesEncryptionService(KEY_V1, 1, "");
        v1.init();
        var oldPayload = v1.encrypt("sk-secret-value-1234", "user-1:openai");
        assertEquals(1, oldPayload.keyVersion());

        AesEncryptionService v2 = new AesEncryptionService(KEY_V2, 2, "1:" + KEY_V1);
        v2.init();
        var rotated = v2.reEncrypt(oldPayload.ciphertextBase64(), oldPayload.iv(), 1, "user-1:openai");
        assertEquals(2, rotated.keyVersion());
        assertFalse(java.util.Arrays.equals(oldPayload.iv(), rotated.iv()), "Rotation must generate a fresh nonce.");
        assertEquals("sk-secret-value-1234", v2.decrypt(rotated.ciphertextBase64(), rotated.iv(), 2, "user-1:openai"));
    }

    @Test
    void detectsTamperedCiphertextAndWrongAad() {
        AesEncryptionService svc = new AesEncryptionService(KEY_V2, 2, "");
        svc.init();
        var payload = svc.encrypt("sk-tamper-check", "owner-a:groq");

        byte[] raw = Base64.getDecoder().decode(payload.ciphertextBase64());
        raw[0] ^= 0x01;
        String tampered = Base64.getEncoder().encodeToString(raw);

        assertThrows(IllegalStateException.class,
                () -> svc.decrypt(tampered, payload.iv(), 2, "owner-a:groq"));
        assertThrows(IllegalStateException.class,
                () -> svc.decrypt(payload.ciphertextBase64(), payload.iv(), 2, "owner-b:groq"));
    }

    @Test
    void blankKeyStartsSafelyAndFailsOnlyOnEncrypt() {
        AesEncryptionService unconfigured = new AesEncryptionService("", 1, "");
        unconfigured.init();
        assertFalse(unconfigured.isConfigured());
        assertThrows(IllegalStateException.class, () -> unconfigured.encrypt("secret"));
    }
}
