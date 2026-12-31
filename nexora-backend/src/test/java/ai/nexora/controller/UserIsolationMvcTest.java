package ai.nexora.controller;

import ai.nexora.entity.Conversation;
import ai.nexora.exception.GlobalExceptionHandler;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.UserAccountService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.method.annotation.AuthenticationPrincipalArgumentResolver;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Verifies strict per-user isolation on ConversationController endpoints.
 */
class UserIsolationMvcTest {

    private final ConversationRepository conversationRepository = mock(ConversationRepository.class);
    private final UserAccountService userAccountService = mock(UserAccountService.class);
    private final ConversationPersistenceService persistenceService = mock(ConversationPersistenceService.class);

    private final MockMvc mockMvc = MockMvcBuilders
            .standaloneSetup(new ConversationController(conversationRepository, userAccountService, persistenceService))
            .setControllerAdvice(new GlobalExceptionHandler())
            .setCustomArgumentResolvers(new AuthenticationPrincipalArgumentResolver())
            .build();

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    private void setAuthenticatedUser(AuthenticatedUser user) {
        var auth = new UsernamePasswordAuthenticationToken(
                user, null, List.of(new SimpleGrantedAuthority("ROLE_USER")));
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(auth);
        SecurityContextHolder.setContext(context);
    }

    @Test
    void rejectsUnauthenticatedRequestWith401() throws Exception {
        mockMvc.perform(get("/api/v1/conversations"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void userBCannotDeleteOrReadUserAConversation() throws Exception {
        AuthenticatedUser userB = new AuthenticatedUser(
                "user-b-id", "fb-b", "b@example.com", "User B", List.of("ROLE_USER"));
        setAuthenticatedUser(userB);

        when(conversationRepository.findByIdAndUserIdAndDeletedAtIsNull("conv-owned-by-a", "user-b-id"))
                .thenReturn(Optional.empty());
        when(persistenceService.getConversationDetail("user-b-id", "conv-owned-by-a"))
                .thenThrow(new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));

        mockMvc.perform(delete("/api/v1/conversations/conv-owned-by-a"))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/conversations/conv-owned-by-a"))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/conversations/conv-owned-by-a/detail"))
                .andExpect(status().isNotFound());

        verify(conversationRepository, never()).save(any(Conversation.class));
    }

    @Test
    void listReturnsPagedDtoOnlyForAuthenticatedUserId() throws Exception {
        AuthenticatedUser userA = new AuthenticatedUser(
                "user-a-id", "fb-a", "a@example.com", "User A", List.of("ROLE_USER"));
        setAuthenticatedUser(userA);

        Conversation c = new Conversation();
        c.setTitle("Architecture Notes");
        c.setMode(Conversation.Mode.ARENA);

        when(conversationRepository.findByUserIdAndDeletedAtIsNullOrderByUpdatedAtDesc(eq("user-a-id"), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(c)));

        mockMvc.perform(get("/api/v1/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].title").value("Architecture Notes"))
                .andExpect(jsonPath("$.content[0].mode").value("ARENA"))
                .andExpect(jsonPath("$.totalElements").value(1));
    }
}
