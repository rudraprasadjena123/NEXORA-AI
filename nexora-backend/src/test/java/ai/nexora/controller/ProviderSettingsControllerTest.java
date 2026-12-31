package ai.nexora.controller;

import ai.nexora.entity.AiProvider;
import ai.nexora.entity.User;
import ai.nexora.entity.UserProviderSetting;
import ai.nexora.exception.GlobalExceptionHandler;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.UserProviderSettingRepository;
import ai.nexora.security.AesEncryptionService;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.security.UrlSafetyValidator;
import ai.nexora.service.AuditLogService;
import ai.nexora.service.UserAccountService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.method.annotation.AuthenticationPrincipalArgumentResolver;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.lang.reflect.Field;
import java.util.List;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class ProviderSettingsControllerTest {

    private final UserProviderSettingRepository settingRepo = mock(UserProviderSettingRepository.class);
    private final AiProviderRepository providerRepo = mock(AiProviderRepository.class);
    private final UserAccountService userAccountService = mock(UserAccountService.class);
    private final AesEncryptionService encryptionService = mock(AesEncryptionService.class);
    private final UrlSafetyValidator urlSafetyValidator = new UrlSafetyValidator();
    private final AuditLogService auditLogService = mock(AuditLogService.class);

    private final MockMvc mockMvc = MockMvcBuilders
            .standaloneSetup(new ProviderSettingsController(
                    settingRepo, providerRepo, userAccountService, encryptionService, urlSafetyValidator, auditLogService))
            .setControllerAdvice(new GlobalExceptionHandler())
            .setCustomArgumentResolvers(new AuthenticationPrincipalArgumentResolver())
            .build();

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    private void authAs(String userId) {
        AuthenticatedUser user = new AuthenticatedUser(userId, "fb-" + userId, userId + "@example.com", "User", List.of("ROLE_USER"));
        var token = new UsernamePasswordAuthenticationToken(user, null, List.of(new SimpleGrantedAuthority("ROLE_USER")));
        SecurityContext ctx = SecurityContextHolder.createEmptyContext();
        ctx.setAuthentication(token);
        SecurityContextHolder.setContext(ctx);
    }

    @Test
    void encryptsKeyWithAadAndNeverReturnsPlaintextKey() throws Exception {
        authAs("user-a");

        AiProvider provider = new AiProvider();
        setId(provider, "prov-1");
        provider.setProviderKey("openai");
        provider.setDisplayName("OpenAI");

        User user = new User();
        setId(user, "user-a");

        when(providerRepo.findByProviderKey("openai")).thenReturn(Optional.of(provider));
        when(userAccountService.getActiveUserOrThrow("user-a")).thenReturn(user);
        when(settingRepo.findByUserIdAndProviderId("user-a", "prov-1")).thenReturn(Optional.empty());
        when(encryptionService.isConfigured()).thenReturn(true);
        when(encryptionService.encrypt("sk-secret-key-9876", "user-a:openai"))
                .thenReturn(new AesEncryptionService.EncryptedPayload("cipher", new byte[12], "9876", 1));
        when(settingRepo.save(any(UserProviderSetting.class))).thenAnswer(inv -> inv.getArgument(0));

        mockMvc.perform(put("/api/v1/settings/providers/openai")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"apiKey\":\"sk-secret-key-9876\",\"dailyReqLimit\":50,\"enabled\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.hasApiKey").value(true))
                .andExpect(jsonPath("$.apiKeyLast4").value("9876"))
                .andExpect(jsonPath("$.encryptedApiKey").doesNotExist())
                .andExpect(jsonPath("$.apiKey").doesNotExist());

        verify(encryptionService).encrypt("sk-secret-key-9876", "user-a:openai");
        verify(auditLogService).record(eq("user-a"), eq("PROVIDER_SETTING_UPDATED"), eq("SUCCESS"), any(), eq("provider=openai"));
    }

    @Test
    void blocksPrivateSsrfCustomBaseUrl() throws Exception {
        authAs("user-a");

        AiProvider provider = new AiProvider();
        setId(provider, "prov-1");
        provider.setProviderKey("openai");
        provider.setDisplayName("OpenAI");

        User user = new User();
        setId(user, "user-a");

        when(providerRepo.findByProviderKey("openai")).thenReturn(Optional.of(provider));
        when(userAccountService.getActiveUserOrThrow("user-a")).thenReturn(user);
        when(settingRepo.findByUserIdAndProviderId("user-a", "prov-1")).thenReturn(Optional.empty());

        mockMvc.perform(put("/api/v1/settings/providers/openai")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"customBaseUrl\":\"http://127.0.0.1:8080/internal\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void blocksPlaintextHttpCustomBaseUrl() throws Exception {
        authAs("user-a");

        AiProvider provider = new AiProvider();
        setId(provider, "prov-1");
        provider.setProviderKey("openai");
        provider.setDisplayName("OpenAI");

        User user = new User();
        setId(user, "user-a");

        when(providerRepo.findByProviderKey("openai")).thenReturn(Optional.of(provider));
        when(userAccountService.getActiveUserOrThrow("user-a")).thenReturn(user);
        when(settingRepo.findByUserIdAndProviderId("user-a", "prov-1")).thenReturn(Optional.empty());

        mockMvc.perform(put("/api/v1/settings/providers/openai")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"customBaseUrl\":\"http://api.example.com/v1\"}"))
                .andExpect(status().isBadRequest());
    }

    private void setId(Object target, String id) throws Exception {
        Field f = target.getClass().getDeclaredField("id");
        f.setAccessible(true);
        f.set(target, id);
    }
}
