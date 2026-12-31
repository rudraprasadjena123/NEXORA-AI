package ai.nexora.controller;

import ai.nexora.entity.AiProvider;
import ai.nexora.entity.User;
import ai.nexora.entity.UserProviderSetting;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.UserProviderSettingRepository;
import ai.nexora.security.AesEncryptionService;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.security.UrlSafetyValidator;
import ai.nexora.service.AuditLogService;
import ai.nexora.service.UserAccountService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

/**
 * Per-user encrypted BYOK provider settings controller.
 * - API keys are encrypted with AES-256-GCM bound to AAD (userId:providerKey).
 * - Decrypted keys are NEVER returned in any response; only masked `apiKeyLast4` is exposed.
 * - Optional customBaseUrl is strictly validated via UrlSafetyValidator against SSRF.
 */
@RestController
@RequestMapping("/api/v1/settings/providers")
public class ProviderSettingsController {

    private final UserProviderSettingRepository settingRepository;
    private final AiProviderRepository providerRepository;
    private final UserAccountService userAccountService;
    private final AesEncryptionService encryptionService;
    private final UrlSafetyValidator urlSafetyValidator;
    private final AuditLogService auditLogService;

    public ProviderSettingsController(
            UserProviderSettingRepository settingRepository,
            AiProviderRepository providerRepository,
            UserAccountService userAccountService,
            AesEncryptionService encryptionService,
            UrlSafetyValidator urlSafetyValidator,
            AuditLogService auditLogService) {
        this.settingRepository = settingRepository;
        this.providerRepository = providerRepository;
        this.userAccountService = userAccountService;
        this.encryptionService = encryptionService;
        this.urlSafetyValidator = urlSafetyValidator;
        this.auditLogService = auditLogService;
    }

    public record UpsertProviderSettingRequest(
            @Size(max = 512) String apiKey,
            @Size(max = 255) String customBaseUrl,
            @Min(1) @Max(1000) Integer dailyReqLimit,
            Boolean enabled
    ) {}

    public record ProviderSettingDto(
            String providerKey,
            String displayName,
            boolean hasApiKey,
            String apiKeyLast4,
            int keyVersion,
            String customBaseUrl,
            int dailyReqLimit,
            boolean enabled
    ) {}

    @GetMapping
    public ResponseEntity<Map<String, Object>> list(@AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        List<ProviderSettingDto> items = settingRepository.findByUserId(principal.userId()).stream()
                .map(this::toDto)
                .toList();
        return ResponseEntity.ok(Map.of(
                "settings", items,
                "encryptionConfigured", encryptionService.isConfigured()
        ));
    }

    @PutMapping("/{providerKey}")
    public ResponseEntity<ProviderSettingDto> upsert(
            @PathVariable String providerKey,
            @Valid @RequestBody UpsertProviderSettingRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal,
            HttpServletRequest request) {
        requirePrincipal(principal);
        String normalizedKey = providerKey.trim().toLowerCase(Locale.ROOT);
        AiProvider provider = providerRepository.findByProviderKey(normalizedKey)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "AI provider not found."));
        User user = userAccountService.getActiveUserOrThrow(principal.userId());

        UserProviderSetting setting = settingRepository
                .findByUserIdAndProviderId(user.getId(), provider.getId())
                .orElseGet(() -> {
                    UserProviderSetting s = new UserProviderSetting();
                    s.setUser(user);
                    s.setProvider(provider);
                    return s;
                });

        if (req.apiKey() != null && !req.apiKey().isBlank()) {
            if (!encryptionService.isConfigured()) {
                throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,
                        "Encryption master key is not configured on the server.");
            }
            String aad = user.getId() + ":" + normalizedKey;
            AesEncryptionService.EncryptedPayload payload = encryptionService.encrypt(req.apiKey().trim(), aad);
            setting.setEncryptedApiKey(payload.ciphertextBase64());
            setting.setKeyIv(payload.iv());
            setting.setKeyVersion(payload.keyVersion());
            setting.setApiKeyLast4(payload.last4());
        }

        if (req.customBaseUrl() != null) {
            String rawUrl = req.customBaseUrl().trim();
            if (rawUrl.isEmpty()) {
                setting.setCustomBaseUrl(null);
            } else {
                URI safeUri = urlSafetyValidator.validatePublicHttpUrl(rawUrl, true);
                if (!"https".equalsIgnoreCase(safeUri.getScheme())) {
                    throw new ApiException(HttpStatus.BAD_REQUEST,
                            "Custom provider base URL must use HTTPS.");
                }
                setting.setCustomBaseUrl(safeUri.toString());
            }
        }

        if (req.dailyReqLimit() != null) {
            setting.setDailyReqLimit(req.dailyReqLimit());
        }
        if (req.enabled() != null) {
            setting.setEnabled(req.enabled());
        }

        UserProviderSetting saved = settingRepository.save(setting);
        auditLogService.record(user.getId(), "PROVIDER_SETTING_UPDATED", "SUCCESS",
                request.getRemoteAddr(), "provider=" + normalizedKey);
        return ResponseEntity.ok(toDto(saved));
    }

    @DeleteMapping("/{providerKey}")
    public ResponseEntity<Map<String, Object>> delete(
            @PathVariable String providerKey,
            @AuthenticationPrincipal AuthenticatedUser principal,
            HttpServletRequest request) {
        requirePrincipal(principal);
        String normalizedKey = providerKey.trim().toLowerCase(Locale.ROOT);
        AiProvider provider = providerRepository.findByProviderKey(normalizedKey)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "AI provider not found."));
        Optional<UserProviderSetting> existing = settingRepository
                .findByUserIdAndProviderId(principal.userId(), provider.getId());
        if (existing.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        settingRepository.delete(existing.get());
        auditLogService.record(principal.userId(), "PROVIDER_SETTING_DELETED", "SUCCESS",
                request.getRemoteAddr(), "provider=" + normalizedKey);
        return ResponseEntity.ok(Map.of("deleted", true, "providerKey", normalizedKey));
    }

    private ProviderSettingDto toDto(UserProviderSetting s) {
        return new ProviderSettingDto(
                s.getProvider().getProviderKey(),
                s.getProvider().getDisplayName(),
                s.getEncryptedApiKey() != null && !s.getEncryptedApiKey().isBlank(),
                s.getApiKeyLast4(),
                s.getKeyVersion(),
                s.getCustomBaseUrl(),
                s.getDailyReqLimit(),
                s.isEnabled()
        );
    }

    private void requirePrincipal(AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
