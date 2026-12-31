package ai.nexora.controller;

import ai.nexora.ai.judge.AiJudgeEngine;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.exception.GlobalExceptionHandler;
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

import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class EvaluationAndDebateControllerTest {

    private final ModelRouter modelRouter = mock(ModelRouter.class);
    private final AiJudgeEngine judgeEngine = new AiJudgeEngine();
    private final QuotaService quotaService = mock(QuotaService.class);

    private final MockMvc mockMvc = MockMvcBuilders
            .standaloneSetup(new EvaluationController(modelRouter, judgeEngine, quotaService))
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
    void rejectsUnauthenticatedDebateWith401() throws Exception {
        mockMvc.perform(post("/api/v1/debate/run")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"Compare\",\"initialResponses\":[{\"modelId\":\"m1\",\"provider\":\"gemini\",\"status\":\"SUCCESS\",\"text\":\"A\"}]}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void runsBoundedOneRoundDebateAndReturnsStructuredVerdict() throws Exception {
        authAs("user-1");

        AIProvider debater = mock(AIProvider.class);
        when(debater.isConfigured()).thenReturn(true);
        when(debater.isEnabled()).thenReturn(true);
        when(debater.providerKey()).thenReturn("gemini");
        when(debater.generate(any(AIProvider.ProviderRequest.class)))
                .thenReturn(CompletableFuture.completedFuture(
                        new AIProvider.ProviderResponse("gemini", "gemini-3.5-flash-lite", "SUCCESS",
                                "Rebuttal text", null, null, 30L, 15, 20)))
                .thenReturn(CompletableFuture.completedFuture(
                        new AIProvider.ProviderResponse("gemini", "gemini-3.5-flash-lite", "SUCCESS",
                                "{\"similarities\":[\"Point A\"],\"disagreements\":[],\"rubric\":[],\"consolidatedAnswer\":\"Balanced verdict\",\"uncertaintyNotes\":\"Verify.\"}",
                                null, null, 40L, 40, 30)));

        when(modelRouter.findProviderForModel("gemini-3.5-flash-lite")).thenReturn(Optional.of(debater));
        when(quotaService.consumeQuota("user-1", 2)).thenReturn(2);
        when(quotaService.resolveDailyLimit("user-1")).thenReturn(100);

        mockMvc.perform(post("/api/v1/debate/run")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "question": "SQL vs NoSQL?",
                                  "judgeModelId": "gemini-3.5-flash-lite",
                                  "initialResponses": [
                                    {"modelId": "gemini-3.5-flash-lite", "provider": "gemini", "status": "SUCCESS", "text": "Use SQL for ACID."}
                                  ]
                                }"""))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.roundsExecuted").value(1))
                .andExpect(jsonPath("$.rebuttalResponses[0].text").value("Rebuttal text"))
                .andExpect(jsonPath("$.verdict.evaluationType").value("DEBATE_VERDICT"))
                .andExpect(jsonPath("$.verdict.consolidatedAnswer").value("Balanced verdict"));
    }

    @Test
    void returns502WhenJudgeOutputsMalformedJson() throws Exception {
        authAs("user-1");

        AIProvider judge = mock(AIProvider.class);
        when(judge.isConfigured()).thenReturn(true);
        when(judge.isEnabled()).thenReturn(true);
        when(judge.providerKey()).thenReturn("gemini");
        when(judge.generate(any(AIProvider.ProviderRequest.class)))
                .thenReturn(CompletableFuture.completedFuture(
                        new AIProvider.ProviderResponse("gemini", "gemini-3.5-flash-lite", "SUCCESS",
                                "plain non-json text", null, null, 20L, 10, 10)));

        when(modelRouter.findProviderForModel("gemini-3.5-flash-lite")).thenReturn(Optional.of(judge));
        when(quotaService.consumeQuota("user-1", 1)).thenReturn(1);
        when(quotaService.resolveDailyLimit("user-1")).thenReturn(100);

        mockMvc.perform(post("/api/v1/evaluations/judge")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "question": "Test",
                                  "judgeModelId": "gemini-3.5-flash-lite",
                                  "responses": [{"modelId":"m1","provider":"gemini","status":"SUCCESS","text":"Answer"}]
                                }"""))
                .andExpect(status().isBadGateway());
    }
}
