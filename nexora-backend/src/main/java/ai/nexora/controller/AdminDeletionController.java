package ai.nexora.controller;

import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.UserAccountService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * Administrative endpoint to trigger safe, transaction-bounded retries of failed remote
 * Firebase Auth deletions. Strictly restricted to ROLE_ADMIN.
 */
@RestController
@RequestMapping("/api/v1/admin/deletions")
public class AdminDeletionController {

    private final UserAccountService userAccountService;

    public AdminDeletionController(UserAccountService userAccountService) {
        this.userAccountService = userAccountService;
    }

    @PostMapping("/{firebaseUid}/retry")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<Map<String, Object>> retry(
            @PathVariable String firebaseUid,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
        UserAccountService.DeletionResult result = userAccountService.retryRemoteDeletion(firebaseUid.trim());
        return ResponseEntity.ok(Map.of(
                "firebaseUid", firebaseUid.trim(),
                "deletionStatus", result.deletionStatus().name(),
                "remoteDeleteStatus", result.remoteDeleteStatus().name(),
                "message", result.message()
        ));
    }
}
