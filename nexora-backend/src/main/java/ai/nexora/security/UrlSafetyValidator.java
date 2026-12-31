package ai.nexora.security;

import org.springframework.stereotype.Component;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Locale;
import java.util.Set;

/**
 * SSRF protection validator for outbound URLs used in Research Mode and remote document fetching.
 * Blocks non-HTTP(S) schemes, credentials-in-URL, localhost, private/link-local/metadata IP ranges,
 * and hostnames that resolve to non-public addresses.
 */
@Component
public class UrlSafetyValidator {

    private static final Set<String> ALLOWED_SCHEMES = Set.of("http", "https");
    private static final Set<String> BLOCKED_HOST_SUFFIXES = Set.of(
            ".localhost",
            ".local",
            ".internal",
            ".lan",
            ".home.arpa"
    );

    public URI validatePublicHttpUrl(String rawUrl) {
        return validatePublicHttpUrl(rawUrl, true);
    }

    /**
     * @param resolveDns when true, resolves DNS and verifies every returned IP is publicly routable.
     */
    public URI validatePublicHttpUrl(String rawUrl, boolean resolveDns) {
        if (rawUrl == null || rawUrl.isBlank()) {
            throw new IllegalArgumentException("URL must not be blank.");
        }
        URI uri;
        try {
            uri = URI.create(rawUrl.trim());
        } catch (IllegalArgumentException ex) {
            throw new IllegalArgumentException("URL format is invalid.", ex);
        }

        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!ALLOWED_SCHEMES.contains(scheme)) {
            throw new IllegalArgumentException("Only HTTP and HTTPS URLs are permitted.");
        }
        if (uri.getRawUserInfo() != null && !uri.getRawUserInfo().isEmpty()) {
            throw new IllegalArgumentException("URLs containing credentials are not permitted.");
        }

        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            throw new IllegalArgumentException("URL must contain a valid hostname.");
        }
        String normalizedHost = host.toLowerCase(Locale.ROOT);
        if ("localhost".equals(normalizedHost) || "0.0.0.0".equals(normalizedHost) || "::1".equals(normalizedHost)) {
            throw new IllegalArgumentException("Localhost and unspecified addresses are blocked.");
        }
        for (String suffix : BLOCKED_HOST_SUFFIXES) {
            if (normalizedHost.endsWith(suffix)) {
                throw new IllegalArgumentException("Internal hostnames are blocked.");
            }
        }

        if (isLiteralIp(normalizedHost)) {
            try {
                InetAddress addr = InetAddress.getByName(normalizedHost);
                assertPublicAddress(addr);
            } catch (UnknownHostException ex) {
                throw new IllegalArgumentException("IP address could not be parsed.", ex);
            }
        } else if (resolveDns) {
            try {
                InetAddress[] resolved = InetAddress.getAllByName(normalizedHost);
                if (resolved.length == 0) {
                    throw new IllegalArgumentException("Hostname did not resolve.");
                }
                for (InetAddress addr : resolved) {
                    assertPublicAddress(addr);
                }
            } catch (UnknownHostException ex) {
                throw new IllegalArgumentException("Hostname could not be resolved.", ex);
            }
        }

        return uri;
    }

    private boolean isLiteralIp(String host) {
        if (host.contains(":")) return true;
        return host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$");
    }

    private void assertPublicAddress(InetAddress addr) {
        if (addr.isAnyLocalAddress()
                || addr.isLoopbackAddress()
                || addr.isLinkLocalAddress()
                || addr.isSiteLocalAddress()
                || addr.isMulticastAddress()) {
            throw new IllegalArgumentException("Non-public IP address is blocked (SSRF protection).");
        }
        byte[] bytes = addr.getAddress();
        if (bytes.length == 4) {
            int b0 = Byte.toUnsignedInt(bytes[0]);
            int b1 = Byte.toUnsignedInt(bytes[1]);
            // Carrier-grade NAT 100.64.0.0/10
            if (b0 == 100 && b1 >= 64 && b1 <= 127) {
                throw new IllegalArgumentException("Carrier-grade NAT address is blocked.");
            }
            // Cloud metadata 169.254.169.254
            if (b0 == 169 && b1 == 254) {
                throw new IllegalArgumentException("Link-local / cloud metadata address is blocked.");
            }
        } else if (addr instanceof Inet6Address) {
            int b0 = Byte.toUnsignedInt(bytes[0]);
            // Unique Local Address fc00::/7
            if ((b0 & 0xfe) == 0xfc) {
                throw new IllegalArgumentException("IPv6 unique local address is blocked.");
            }
        }
    }
}
