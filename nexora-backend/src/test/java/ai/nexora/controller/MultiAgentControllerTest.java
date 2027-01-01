package ai.nexora.controller;

import ai.nexora.ai.multiagent.AgentRoleKey;
import ai.nexora.ai.multiagent.CostEstimate;
import ai.nexora.ai.multiagent.ExecutionPlan;
import ai.nexora.ai.multiagent.ExecutionStrategy;
import ai.nexora.ai.multiagent.MultiAgentCoordinator;
import ai.nexora.ai.multiagent.MultiAgentEvent;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.SessionDetail;
import ai.nexora.entity.AgentExecution;
import ai.nexora.entity.MultiAgentSession;
import ai.nexora.exception.GlobalExceptionHandler;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.method.annotation.AuthenticationPrincipalArgumentResolver;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class MultiAgentControllerTest {

    private final MultiAgentCoordinator coordinator = mock(MultiAgentCoordinator.class);
    private final MultiAgentPersistenceService persistenceService = mock(MultiAgentPersistenceService.class);

    private final MockMvc mockMvc = MockMvcBuilders
            .standaloneSetup(new MultiAgentController(coordinator, persistenceService))
            .setControllerAdvice(new GlobalExceptionHandler())
            .setCustomArgumentResolvers(new AuthenticationPrincipalArgumentResolver())
            .build();

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    private void authAs(String userId) {
        AuthenticatedUser user = new AuthenticatedUser(
                userId, "fb-" + userId, userId + "@example.com", "User", List.of("ROLE_USER"));
        var token = new UsernamePasswordAuthenticationToken(
                user, null, List.of(new SimpleGrantedAuthority("ROLE_USER")));
        SecurityContext ctx = SecurityContextHolder.createEmptyContext();
        ctx.setAuthentication(token);
        SecurityContextHolder.setContext(ctx);
    }

    @Test
    void planPreviewReturnsUnknownCostAndQuotaUnitsWithoutCallingProviders() throws Exception {
        authAs("user-1");
        ExecutionPlan.Plan plan = new ExecutionPlan.Plan(
                ExecutionStrategy.PARALLEL, 4, List.of(),
                4, 4, 1, 16000, 120_000L, 60_000L, 45, 0, 4,
                CostEstimate.unknown(), List.of("Model pricing is not seeded; cost will be shown as unknown."));
        when(coordinator.estimate(any(), any())).thenReturn(plan);

        mockMvc.perform(post("/api/v1/multi-agent/plan")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"prompt\":\"Compare SQL and NoSQL\",\"strategy\":\"PARALLEL\",\"agentCount\":4}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.strategy").value("PARALLEL"))
                .andExpect(jsonPath("$.agentCount").value(4))
                .andExpect(jsonPath("$.plannedCalls").value(4))
                .andExpect(jsonPath("$.quotaUnitsReserved").value(4))
                .andExpect(jsonPath("$.cost.status").value("UNKNOWN"))
                .andExpect(jsonPath("$.cost.display").value("unknown"));

        verify(coordinator, never()).execute(any(), any(), any(), any());
    }

    @Test
    void cancelEnforcesOwnerIsolationAndReturns404ForForeignSession() throws Exception {
        authAs("user-b");
        when(coordinator.cancelActiveSession("user-b", "sess-owned-by-a")).thenReturn(false);

        mockMvc.perform(post("/api/v1/multi-agent/sessions/sess-owned-by-a/cancel"))
                .andExpect(status().isNotFound());

        authAs("user-a");
        when(coordinator.cancelActiveSession("user-a", "sess-owned-by-a")).thenReturn(true);

        mockMvc.perform(post("/api/v1/multi-agent/sessions/sess-owned-by-a/cancel"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.cancelled").value(true))
                .andExpect(jsonPath("$.sessionId").value("sess-owned-by-a"));
    }

    @Test
    void streamValidatesSynchronouslyBeforeOpeningSseAndEmitsEvents() throws Exception {
        authAs("user-1");
        ExecutionPlan.Plan plan = new ExecutionPlan.Plan(
                ExecutionStrategy.PARALLEL, 2, List.of(),
                2, 2, 1, 8000, 60_000L, 30_000L, 30, 0, 2,
                CostEstimate.unknown(), List.of());
        when(coordinator.estimate(any(), any())).thenReturn(plan);

        doAnswer(inv -> {
            Consumer<MultiAgentEvent> listener = inv.getArgument(3);
            listener.accept(new MultiAgentEvent.SessionStarted("sess-1", "conv-1", "msg-1", plan));
            listener.accept(new MultiAgentEvent.AgentCompleted(
                    "sess-1", "exec-1", 1, AgentRoleKey.ANALYST, "m1",
                    "SUCCESS", 120L, 40, 60, CostEstimate.unknown(), false, "[A1]"));
            listener.accept(new MultiAgentEvent.SessionFinished(
                    "sess-1", MultiAgentSession.Status.COMPLETED, 2, 2, 80, 120,
                    CostEstimate.unknown(), "Final synthesis", null, List.of()));
            return null;
        }).when(coordinator).execute(any(), any(), any(), any());

        MvcResult asyncResult = mockMvc.perform(post("/api/v1/multi-agent/stream")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"prompt\":\"Test SSE\",\"strategy\":\"PARALLEL\",\"agentCount\":2}"))
                .andExpect(request().asyncStarted())
                .andReturn();

        mockMvc.perform(asyncDispatch(asyncResult))
                .andExpect(status().isOk());

        String body = asyncResult.getResponse().getContentAsString();
        assertTrue(body.contains("session.started"));
        assertTrue(body.contains("agent.completed"));
        assertTrue(body.contains("session.finished"));
    }

    @Test
    void streamReturns404SynchronouslyWhenConversationNotOwned() throws Exception {
        authAs("attacker");
        when(coordinator.estimate(any(), any()))
                .thenThrow(new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));

        mockMvc.perform(post("/api/v1/multi-agent/stream")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"prompt\":\"Hijack\",\"strategy\":\"PARALLEL\",\"agentCount\":2,\"conversationId\":\"conv-victim\"}"))
                .andExpect(status().isNotFound());

        verify(coordinator, never()).execute(any(), any(), any(), any());
    }

    @Test
    void listGetAndDeleteSessionsDelegateWithAuthenticatedUserId() throws Exception {
        authAs("user-1");
        MultiAgentSession s = new MultiAgentSession();
        s.setId("sess-1");
        s.setConversationId("conv-1");
        s.setMessageId("msg-1");
        s.setUserId("user-1");
        s.setStrategy(MultiAgentSession.Strategy.DEBATE);
        s.setStatus(MultiAgentSession.Status.COMPLETED);
        s.setRequestedAgents((short) 4);
        s.setMaxCalls(6);
        s.setCallsExecuted(6);
        s.setMaxRounds((short) 2);
        s.setRoundsExecuted((short) 2);
        s.setTokenBudget(16000);
        s.setQuotaReserved(6);
        s.setQuotaCharged(6);
        s.setCostStatus(MultiAgentSession.CostStatus.UNKNOWN);
        s.setFinalAnswer("Verdict text");

        AgentExecution exec = new AgentExecution();
        exec.setId("exec-1");
        exec.setSessionId("sess-1");
        exec.setAgentSlot((short) 1);
        exec.setRoleKey("ANALYST");
        exec.setStageIndex((short) 0);
        exec.setRoundNumber((short) 1);
        exec.setProviderId("gemini");
        exec.setModelId("gemini-3.5-flash-lite");
        exec.setStatus(AgentExecution.Status.SUCCESS);
        exec.setCostStatus(MultiAgentSession.CostStatus.UNKNOWN);

        when(persistenceService.listSessions(eq("user-1"), isNull(), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(List.of(s), PageRequest.of(0, 20), 1));
        when(persistenceService.getSessionDetail("user-1", "sess-1"))
                .thenReturn(new SessionDetail(s, List.of(exec), List.of()));

        mockMvc.perform(get("/api/v1/multi-agent/sessions"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].id").value("sess-1"))
                .andExpect(jsonPath("$.content[0].cost.display").value("unknown"));

        mockMvc.perform(get("/api/v1/multi-agent/sessions/sess-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.finalAnswer").value("Verdict text"))
                .andExpect(jsonPath("$.executions[0].roleKey").value("ANALYST"));

        mockMvc.perform(delete("/api/v1/multi-agent/sessions/sess-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.deleted").value(true));

        verify(persistenceService).deleteSession("user-1", "sess-1");
    }
}
