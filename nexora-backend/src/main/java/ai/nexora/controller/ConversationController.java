package ai.nexora.controller;

import ai.nexora.entity.Conversation;
import ai.nexora.entity.User;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.repository.UserRepository;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/conversations")
public class ConversationController {

    private final ConversationRepository conversationRepository;
    private final UserRepository userRepository;

    public ConversationController(ConversationRepository conversationRepository, UserRepository userRepository) {
        this.conversationRepository = conversationRepository;
        this.userRepository = userRepository;
    }

    public record UpsertConversationRequest(String title, Conversation.Mode mode, Boolean pinned) {}

    @GetMapping
    public ResponseEntity<?> list(
            Authentication auth,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) String q) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        PageRequest pageable = PageRequest.of(Math.max(0, page), Math.min(50, Math.max(1, size)));
        Page<Conversation> results = (q != null && !q.isBlank())
                ? conversationRepository.findByUserIdAndTitleContainingIgnoreCaseAndDeletedAtIsNull(user.getId(), q.trim(), pageable)
                : conversationRepository.findByUserIdAndDeletedAtIsNullOrderByUpdatedAtDesc(user.getId(), pageable);
        return ResponseEntity.ok(results);
    }

    @PostMapping
    public ResponseEntity<?> create(@RequestBody UpsertConversationRequest req, Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        String title = (req.title() == null || req.title().isBlank()) ? "Untitled Session" : req.title().trim();
        Conversation conv = new Conversation();
        conv.setUser(user);
        conv.setTitle(title.substring(0, Math.min(title.length(), 180)));
        conv.setMode(req.mode() != null ? req.mode() : Conversation.Mode.ARENA);
        conv.setPinned(Boolean.TRUE.equals(req.pinned()));
        return ResponseEntity.ok(conversationRepository.save(conv));
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> update(
            @PathVariable String id,
            @RequestBody UpsertConversationRequest req,
            Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        return conversationRepository.findByIdAndUserIdAndDeletedAtIsNull(id, user.getId())
                .map(conv -> {
                    if (req.title() != null && !req.title().isBlank()) {
                        String t = req.title().trim();
                        conv.setTitle(t.substring(0, Math.min(t.length(), 180)));
                    }
                    if (req.pinned() != null) conv.setPinned(req.pinned());
                    return ResponseEntity.ok(conversationRepository.save(conv));
                })
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> delete(@PathVariable String id, Authentication auth) {
        User user = resolveActiveUser(auth);
        if (user == null) return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));

        return conversationRepository.findByIdAndUserIdAndDeletedAtIsNull(id, user.getId())
                .map(conv -> {
                    conv.setDeletedAt(Instant.now());
                    conversationRepository.save(conv);
                    return ResponseEntity.ok(Map.of("deleted", true));
                })
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    private User resolveActiveUser(Authentication auth) {
        if (auth == null || auth.getName() == null) return null;
        return userRepository.findByEmailIgnoreCase(auth.getName())
                .filter(u -> u.getAccountStatus() == User.AccountStatus.ACTIVE)
                .orElse(null);
    }
}
