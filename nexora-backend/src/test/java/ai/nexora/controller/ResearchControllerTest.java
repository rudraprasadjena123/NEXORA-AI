package ai.nexora.controller;

import ai.nexora.ai.research.ResearchSearchProvider;
import ai.nexora.ai.research.ResearchService;
import ai.nexora.exception.GlobalExceptionHandler;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.repository.ResearchSourceRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.QuotaService;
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

import java.time.Instant;
import java.util.List;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class ResearchControllerTest {

    private final ResearchService researchService = mock(ResearchService.class);
    private final ResearchSourceRepository sourceRepository = mock(ResearchSourceRepository.class);
    private final ConversationRepository conversationRepository = mock(ConversationRepository.class);
    private final QuotaService quotaService = mock(QuotaService.class);

    private final MockMvc mockMvc = MockMvcBuilders
            .standaloneSetup(new ResearchController(researchService, sourceRepository, conversationRepository, quotaService, 5))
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
    void rejectsUnauthenticatedSearchWith401() throws Exception {
        mockMvc.perform(post("/api/v1/research/search")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"query\":\"Spring Boot 3.3\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void rejectsConversationOwnedByAnotherUserWith404() throws Exception {
        authAs("user-b");
        when(conversationRepository.findByIdAndUserIdAndDeletedAtIsNull("conv-a", "user-b"))
                .thenReturn(Optional.empty());

        mockMvc.perform(post("/api/v1/research/search")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"query\":\"Spring Boot\",\"conversationId\":\"conv-a\"}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void returnsFilteredSourcesOnSuccess() throws Exception {
        authAs("user-a");
        when(quotaService.consumeQuota("user-a", 1)).thenReturn(1);
        when(quotaService.resolveDailyLimit("user-a")).thenReturn(100);
        when(researchService.searchAndPersist("user-a", null, "Spring Boot", 5))
                .thenReturn(new ResearchService.SafeResearchResult(
                        "tavily",
                        false,
                        null,
                        1,
                        List.of(new ResearchSearchProvider.SearchHit("https://spring.io", "Spring", "Official docs", Instant.now())),
                        "<untrusted_web_source>Spring</untrusted_web_source>"));

        mockMvc.perform(post("/api/v1/research/search")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"query\":\"Spring Boot\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.providerUsed").value("tavily"))
                .andExpect(jsonPath("$.blockedUnsafeUrls").value(1))
                .andExpect(jsonPath("$.sources[0].url").value("https://spring.io"));
    }
}
