package ai.nexora.security;

import org.junit.jupiter.api.Test;
import java.lang.reflect.Method;
import java.security.SecureRandom;
import java.util.Base64;

import static org.assertj.core.api.Assertions.*;

class AesEncryptionServiceTest {

    private AesEncryptionService createServiceWithRandomKey() throws Exception {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        AesEncryptionService svc = new AesEncryptionService(Base64.getEncoder().encodeToString(key));
        Method init = AesEncryptionService.class.getDeclaredMethod("init");
        init.setAccessible(true);
        init.invoke(svc);
        return svc;
    }

    @Test
    void encryptAndDecryptRoundTripWithUniqueIv() throws Exception {
        AesEncryptionService svc = createServiceWithRandomKey();
        String secret = "example-provider-token-1234";

        var first = svc.encrypt(secret);
        var second = svc.encrypt(secret);

        assertThat(first.ciphertextBase64()).isNotEqualTo(second.ciphertextBase64());
        assertThat(first.iv()).isNotEqualTo(second.iv());
        assertThat(first.last4()).isEqualTo("1234");
        assertThat(svc.decrypt(first.ciphertextBase64(), first.iv())).isEqualTo(secret);
    }
}
