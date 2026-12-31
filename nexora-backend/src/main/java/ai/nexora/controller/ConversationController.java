package ai.nexora.controller;

import ai.nexora.dto.ApiDtos.ConversationDetailResponse;
import ai.nexora.dto.ApiDtos.ConversationResponse;
import ai.nexora.dto.ApiDtos.PagedResponse;
import ai.nexora.dto.ApiDtos.UpsertConversationRequest;
import ai.nexora.entity.Conversation;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.UserAccountService;
import jakarta.validation.Valid;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/conversations")
public class ConversationController {

    private final ConversationRepository conversationRepository;
    private final UserAccountService userAccountService;
    private final ConversationPersistenceService persistenceService;

    @org.springframework.beans.factory.annotation.Autowired
    public ConversationController(
            ConversationRepository conversationRepository,
            UserAccountService userAccountService,
            ConversationPersistenceService persistenceService) {
        this.conversationRepository = conversationRepository;
        this.userAccountService = userAccountService;
        this.persistenceService = persistenceService;
    }

    public ConversationController(
            ConversationRepository conversationRepository,
            UserAccountService userAccountService) {
        this(conversationRepository, userAccountService, null);
    }

    @GetMapping
    public ResponseEntity<PagedResponse<ConversationResponse>> list(
            @AuthenticationPrincipal AuthenticatedUser principal,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) String q) {
        requirePrincipal(principal);

        int safePage = Math.max(0, page);
        int safeSize = Math.min(50, Math.max(1, size));
        PageRequest pageable = PageRequest.of(safePage, safeSize);
        Page<Conversation> results = (q != null && !q.isBlank())
                ? conversationRepository.findByUserIdAndTitleContainingIgnoreCaseAndDeletedAtIsNull(
                        principal.userId(), q.trim(), pageable)
                : conversationRepository.findByUserIdAndDeletedAtIsNullOrderByUpdatedAtDesc(
                        principal.userId(), pageable);

        List<ConversationResponse> items = results.getContent().stream()
                .map(ConversationResponse::from)
                .toList();

        return ResponseEntity.ok(new PagedResponse<>(
                items,
                results.getNumber(),
                results.getSize(),
                results.getTotalElements(),
                results.getTotalPages()
        ));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ConversationResponse> getById(
            @PathVariable String id,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        return conversationRepository.findByIdAndUserIdAndDeletedAtIsNull(id, principal.userId())
                .map(ConversationResponse::from)
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    @GetMapping("/{id}/detail")
    public ResponseEntity<ConversationDetailResponse> getDetail(
            @PathVariable String id,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        if (persistenceService == null) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "Conversation detail service unavailable.");
        }
        return ResponseEntity.ok(persistenceService.getConversationDetail(principal.userId(), id.trim()));
    }

    @PostMapping
    public ResponseEntity<ConversationResponse> create(
            @Valid @RequestBody UpsertConversationRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        User user = userAccountService.getActiveUserOrThrow(principal.userId());

        String title = (req.title() == null || req.title().isBlank())
                ? "Untitled Session"
                : req.title().trim();
        Conversation conv = new Conversation();
        conv.setUser(user);
        conv.setTitle(title.substring(0, Math.min(title.length(), 180)));
        conv.setMode(req.mode() != null ? req.mode() : Conversation.Mode.ARENA);
        if (req.folderLabel() != null && !req.folderLabel().isBlank()) {
            conv.setFolderLabel(req.folderLabel().trim());
        }
        conv.setPinned(Boolean.TRUE.equals(req.pinned()));
        Conversation saved = conversationRepository.save(conv);
        return ResponseEntity.status(HttpStatus.CREATED).body(ConversationResponse.from(saved));
    }

    @PutMapping("/{id}")
    public ResponseEntity<ConversationResponse> update(
            @PathVariable String id,
            @Valid @RequestBody UpsertConversationRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        return conversationRepository.findByIdAndUserIdAndDeletedAtIsNull(id, principal.userId())
                .map(conv -> {
                    if (req.title() != null && !req.title().isBlank()) {
                        String t = req.title().trim();
                        conv.setTitle(t.substring(0, Math.min(t.length(), 180)));
                    }
                    if (req.folderLabel() != null) {
                        conv.setFolderLabel(req.folderLabel().isBlank() ? null : req.folderLabel().trim());
                    }
                    if (req.pinned() != null) {
                        conv.setPinned(req.pinned());
                    }
                    return ResponseEntity.ok(ConversationResponse.from(conversationRepository.save(conv)));
                })
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Map<String, Object>> delete(
            @PathVariable String id,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        return conversationRepository.findByIdAndUserIdAndDeletedAtIsNull(id, principal.userId())
                .map(conv -> {
                    conv.setDeletedAt(Instant.now());
                    conversationRepository.save(conv);
                    return ResponseEntity.ok(Map.<String, Object>of("deleted", true));
                })
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    private void requirePrincipal(AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
