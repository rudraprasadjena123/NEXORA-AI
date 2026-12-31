package ai.nexora.controller;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.entity.Conversation;
import ai.nexora.exception.GlobalExceptionHandler;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.QuotaService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.method.annotation.AuthenticationPrincipalArgumentResolver;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class ArenaControllerSseTest {

    private final ModelRouter modelRouter = mock(ModelRouter.class);
    private final QuotaService quotaService = mock(QuotaService.class);
    private final ConversationPersistenceService persistenceService = mock(ConversationPersistenceService.class);

    private final MockMvc mockMvc = MockMvcBuilders
            .standaloneSetup(new ArenaController(modelRouter, quotaService, persistenceService))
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
    void streamReturns400SynchronouslyWhenNoModelsAvailable() throws Exception {
        authAs("user-1");
        when(modelRouter.selectModels(any())).thenReturn(List.of());

        mockMvc.perform(post("/api/v1/arena/stream")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"prompt\":\"Hello\",\"taskCategory\":\"general\",\"autoRoute\":true}"))
                .andExpect(status().isBadRequest());

        verify(quotaService, never()).consumeQuota(anyString(), anyInt());
    }

    @Test
    void streamReturns429SynchronouslyWhenQuotaExhausted() throws Exception {
        authAs("user-1");
        when(modelRouter.selectModels(any())).thenReturn(List.of("gemini-3.5-flash-lite"));
        when(quotaService.consumeQuota("user-1", 1))
                .thenThrow(new ApiException(HttpStatus.TOO_MANY_REQUESTS, "Daily quota reached."));

        mockMvc.perform(post("/api/v1/arena/stream")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"prompt\":\"Hello\",\"taskCategory\":\"general\",\"autoRoute\":true}"))
                .andExpect(status().isTooManyRequests());

        verify(persistenceService, never()).startOrReuseTurn(any(), any(), any(), any(), any(), any(), any());
    }

    @Test
    void askPersistsTurnAndResponsesAndReturnsConversationIds() throws Exception {
        authAs("user-1");
        when(modelRouter.selectModels(any())).thenReturn(List.of("gemini-3.5-flash-lite"));
        when(quotaService.consumeQuota("user-1", 1)).thenReturn(1);
        when(quotaService.resolveDailyLimit("user-1")).thenReturn(100);
        when(persistenceService.startOrReuseTurn(
                eq("user-1"), isNull(), eq("Hello"), eq("general"), eq(Conversation.Mode.ARENA), isNull(), eq("idem-1")))
                .thenReturn(new ConversationPersistenceService.PersistedTurn("conv-123", "msg-456", false));
        when(modelRouter.findModelMetadata("gemini-3.5-flash-lite")).thenReturn(Optional.empty());
        when(modelRouter.dispatchByModelIds(eq(List.of("gemini-3.5-flash-lite")), eq("Hello"), isNull(), eq(65), eq(false), any()))
                .thenReturn(List.of(CompletableFuture.completedFuture(
                        new AIProvider.ProviderResponse("gemini", "gemini-3.5-flash-lite", "SUCCESS",
                                "Hi there!", null, null, 45L, 5, 10))));

        mockMvc.perform(post("/api/v1/arena/ask")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"prompt\":\"Hello\",\"taskCategory\":\"general\",\"autoRoute\":true,\"idempotencyKey\":\"idem-1\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.conversationId").value("conv-123"))
                .andExpect(jsonPath("$.messageId").value("msg-456"))
                .andExpect(jsonPath("$.responses[0].text").value("Hi there!"));

        verify(persistenceService, times(1)).persistModelResponses(eq("user-1"), eq("msg-456"), eq(1), anyList());
    }
}
