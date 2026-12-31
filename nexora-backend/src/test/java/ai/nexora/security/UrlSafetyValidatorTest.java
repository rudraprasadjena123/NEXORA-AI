package ai.nexora.security;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.net.URI;

import static org.junit.jupiter.api.Assertions.*;

class UrlSafetyValidatorTest {

    private final UrlSafetyValidator validator = new UrlSafetyValidator();

    @ParameterizedTest
    @ValueSource(strings = {
            "http://localhost/admin",
            "http://127.0.0.1:8080/secret",
            "http://0.0.0.0/",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5/internal",
            "http://192.168.1.10/router",
            "http://172.16.5.4/db",
            "http://100.64.0.1/cgnat",
            "http://service.internal/api",
            "http://printer.local/",
            "ftp://example.com/file.txt",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:pass@example.com/private",
            "http://[::1]/loopback"
    })
    void blocksUnsafeAndPrivateNetworkUrls(String unsafeUrl) {
        assertThrows(IllegalArgumentException.class,
                () -> validator.validatePublicHttpUrl(unsafeUrl, false));
    }

    @Test
    void allowsWellFormedPublicHttpsUrlWithoutDnsLookup() {
        URI uri = validator.validatePublicHttpUrl("https://docs.spring.io/spring-boot/index.html", false);
        assertEquals("https", uri.getScheme());
        assertEquals("docs.spring.io", uri.getHost());
    }

    @Test
    void allowsPublicLiteralIpAddress() {
        URI uri = validator.validatePublicHttpUrl("https://93.184.216.34/article", false);
        assertEquals("93.184.216.34", uri.getHost());
    }
}
