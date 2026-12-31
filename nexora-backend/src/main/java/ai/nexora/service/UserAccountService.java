package ai.nexora.service;

import ai.nexora.dto.AuthDtos.UserProfileResponse;
import ai.nexora.entity.BlockedIdentity;
import ai.nexora.entity.Role;
import ai.nexora.entity.Subscription;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.BlockedIdentityRepository;
import ai.nexora.repository.RoleRepository;
import ai.nexora.repository.SubscriptionRepository;
import ai.nexora.repository.UserRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.security.VerifiedFirebaseToken;
import com.google.firebase.FirebaseApp;
import com.google.firebase.auth.FirebaseAuth;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * Manages MySQL user records mapped strictly from verified Firebase ID tokens.
 * - Never trusts user IDs or email addresses supplied in request payloads.
 * - Permanently checks `blocked_identities` BEFORE lookup or provisioning so deleted/disabled
 *   Firebase UIDs can NEVER silently recreate an application account.
 * - Implements an explicit deletion lifecycle: PENDING -> COMPLETED / FAILED with retry support.
 */
@Service
public class UserAccountService {

    private static final Logger log = LoggerFactory.getLogger(UserAccountService.class);
    private static final String DEFAULT_ROLE = "ROLE_USER";
    static final Duration RETRY_LEASE = Duration.ofMinutes(5);

    public record DeletionResult(
            User.DeletionStatus deletionStatus,
            BlockedIdentity.RemoteDeleteStatus remoteDeleteStatus,
            String message
    ) {}

    private record PendingDeletion(String userId, String firebaseUid) {}
    private record PendingRetry(String firebaseUid, String userId, int claimedAttempts) {}
    private record RetryClaim(DeletionResult immediateResult, PendingRetry pendingRetry) {}
    record RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus status, String error) {}

    private final UserRepository userRepository;
    private final RoleRepository roleRepository;
    private final SubscriptionRepository subscriptionRepository;
    private final BlockedIdentityRepository blockedIdentityRepository;
    private final AuditLogService auditLogService;
    private final ObjectProvider<FirebaseApp> firebaseAppProvider;
    private final TransactionTemplate requiresNewTx;
    private final int defaultDailyLimit;
    private final boolean deleteRemoteUserEnabled;

    public UserAccountService(
            UserRepository userRepository,
            RoleRepository roleRepository,
            SubscriptionRepository subscriptionRepository,
            BlockedIdentityRepository blockedIdentityRepository,
            AuditLogService auditLogService,
            ObjectProvider<FirebaseApp> firebaseAppProvider,
            PlatformTransactionManager transactionManager,
            @Value("${nexora.quota.default-daily-limit:100}") int defaultDailyLimit,
            @Value("${nexora.firebase.delete-remote-user:false}") boolean deleteRemoteUserEnabled) {
        this.userRepository = userRepository;
        this.roleRepository = roleRepository;
        this.subscriptionRepository = subscriptionRepository;
        this.blockedIdentityRepository = blockedIdentityRepository;
        this.auditLogService = auditLogService;
        this.firebaseAppProvider = firebaseAppProvider;
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.requiresNewTx = template;
        this.defaultDailyLimit = Math.max(1, defaultDailyLimit);
        this.deleteRemoteUserEnabled = deleteRemoteUserEnabled;
    }

    @Transactional
    public AuthenticatedUser findOrProvisionFromToken(VerifiedFirebaseToken token) {
        if (token == null || token.uid() == null || token.uid().isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Verified Firebase token is missing UID.");
        }

        String uid = token.uid().trim();

        // CRITICAL: Block deleted, pending-deletion, or disabled Firebase UIDs before ANY lookup or auto-provisioning.
        Optional<BlockedIdentity> blocked = blockedIdentityRepository.findById(uid);
        if (blocked.isPresent()) {
            auditLogService.record(blocked.get().getUserId(), "BLOCKED_IDENTITY_LOGIN", "DENIED", null,
                    "reason=" + blocked.get().getReason().name());
            throw new ApiException(HttpStatus.FORBIDDEN, "This account has been deleted or disabled.");
        }

        Optional<User> existingByUid = userRepository.findByFirebaseUid(uid);
        User user;

        if (existingByUid.isPresent()) {
            user = existingByUid.get();
            assertActive(user);
            syncTokenMetadata(user, token);
            user = userRepository.save(user);
        } else {
            user = linkLegacyOrProvision(uid, token);
        }

        return toPrincipal(user);
    }

    private User linkLegacyOrProvision(String uid, VerifiedFirebaseToken token) {
        String normalizedEmail = normalizeEmail(token.email(), uid);

        if (token.emailVerified() && token.email() != null && !token.email().isBlank()) {
            Optional<User> legacy = userRepository.findByEmailIgnoreCaseAndFirebaseUidIsNull(normalizedEmail);
            if (legacy.isPresent()) {
                User user = legacy.get();
                assertActive(user);
                user.setFirebaseUid(uid);
                syncTokenMetadata(user, token);
                User saved = userRepository.save(user);
                auditLogService.record(saved.getId(), "LEGACY_ACCOUNT_LINKED", "SUCCESS", null, "firebase_uid_linked");
                return saved;
            }
        }

        User created = new User();
        created.setFirebaseUid(uid);
        created.setEmail(normalizedEmail);
        created.setFullName(resolveDisplayName(token, normalizedEmail));
        created.setPhotoUrl(truncate(token.pictureUrl(), 512));
        created.setPasswordHash(null);
        created.setEmailVerified(token.emailVerified());
        created.setAuthProvider(truncate(token.signInProvider(), 40));
        created.setAccountStatus(User.AccountStatus.ACTIVE);
        created.setDeletionStatus(User.DeletionStatus.NONE);
        created.setLastLoginAt(Instant.now());

        Role userRole = roleRepository.findByName(DEFAULT_ROLE)
                .orElseThrow(() -> new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "Default user role missing."));
        created.getRoles().add(userRole);

        try {
            User saved = userRepository.saveAndFlush(created);
            provisionDefaultSubscription(saved);
            auditLogService.record(saved.getId(), "ACCOUNT_PROVISIONED", "SUCCESS", null, "firebase_first_login");
            return saved;
        } catch (DataIntegrityViolationException ex) {
            return userRepository.findByFirebaseUid(uid)
                    .map(u -> {
                        assertActive(u);
                        return u;
                    })
                    .orElseThrow(() -> new ApiException(
                            HttpStatus.CONFLICT,
                            "An account with this email already exists and could not be linked automatically."));
        }
    }

    private void provisionDefaultSubscription(User user) {
        if (subscriptionRepository.findByUserId(user.getId()).isPresent()) {
            return;
        }
        Subscription sub = new Subscription();
        sub.setUser(user);
        sub.setPlanTier(Subscription.PlanTier.FREE);
        sub.setStatus(Subscription.Status.ACTIVE);
        sub.setDailyRequestLimit(defaultDailyLimit);
        sub.setMonthlyTokenBudget(500_000L);
        Instant now = Instant.now();
        sub.setPeriodStart(now);
        sub.setPeriodEnd(now.plus(30, ChronoUnit.DAYS));
        subscriptionRepository.save(sub);
    }

    private void syncTokenMetadata(User user, VerifiedFirebaseToken token) {
        if (token.emailVerified() && token.email() != null && !token.email().isBlank()) {
            user.setEmailVerified(true);
        }
        if (token.pictureUrl() != null && !token.pictureUrl().isBlank()) {
            user.setPhotoUrl(truncate(token.pictureUrl(), 512));
        }
        if (token.signInProvider() != null && !token.signInProvider().isBlank()) {
            user.setAuthProvider(truncate(token.signInProvider(), 40));
        }
        user.setLastLoginAt(Instant.now());
    }

    @Transactional(readOnly = true)
    public User getActiveUserOrThrow(String userId) {
        User user = userRepository.findById(userId)
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "Account not found."));
        assertActive(user);
        return user;
    }

    @Transactional(readOnly = true)
    public UserProfileResponse getProfileResponse(String userId) {
        User user = getActiveUserOrThrow(userId);
        return toProfileResponse(user);
    }

    /**
     * Explicit account-deletion lifecycle:
     * 1. Commits `PENDING` in both `users` and `blocked_identities` in its own transaction BEFORE the remote call,
     *    so concurrent logins are blocked immediately even while Firebase Auth deletion is in flight or crashes.
     * 2. Outside any DB transaction, attempts Firebase refresh-token revocation + remote user deletion when enabled.
     * 3. In a separate transaction, marks `COMPLETED` on remote success, or `FAILED` while keeping the Firebase UID
     *    permanently blocked in `blocked_identities` so it can never silently recreate an account.
     */
    public DeletionResult deleteAccount(String userId, String remoteAddr) {
        // Phase 1: commit PENDING state & permanent UID block in its own transaction
        PendingDeletion pending = requiresNewTx.execute(status -> {
            User user = getActiveUserOrThrow(userId);
            String firebaseUid = user.getFirebaseUid();
            Instant now = Instant.now();

            user.setAccountStatus(User.AccountStatus.DELETED);
            user.setDeletionStatus(User.DeletionStatus.PENDING);
            user.setDeletionRequestedAt(now);
            user.setDeletedAt(now);
            user.setDeletionAttempts(user.getDeletionAttempts() + 1);
            user.setEmail("deleted-" + user.getId() + "@deleted.nexora.invalid");
            user.setFullName("Deleted User");
            user.setPhotoUrl(null);
            user.setPasswordHash(null);
            user.setFirebaseUid(null);
            user.setResetTokenHash(null);
            user.setResetExpiresAt(null);
            userRepository.saveAndFlush(user);

            if (firebaseUid != null && !firebaseUid.isBlank()) {
                BlockedIdentity block = blockedIdentityRepository.findById(firebaseUid).orElseGet(BlockedIdentity::new);
                block.setFirebaseUid(firebaseUid);
                block.setUserId(user.getId());
                block.setReason(BlockedIdentity.Reason.PENDING_DELETION);
                block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
                block.setAttempts(block.getAttempts() + 1);
                blockedIdentityRepository.saveAndFlush(block);
            }
            return new PendingDeletion(user.getId(), firebaseUid);
        });

        // Phase 2: Remote Firebase deletion OUTSIDE the DB transaction
        RemoteDeleteOutcome remote = attemptRemoteFirebaseDelete(pending.firebaseUid(), pending.userId());

        // Phase 3: Finalize status in a separate committed transaction
        return requiresNewTx.execute(status -> {
            User user = userRepository.findById(pending.userId())
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Account not found."));
            BlockedIdentity block = (pending.firebaseUid() == null || pending.firebaseUid().isBlank())
                    ? null
                    : blockedIdentityRepository.findById(pending.firebaseUid()).orElse(null);

            if (remote.status() == BlockedIdentity.RemoteDeleteStatus.COMPLETED
                    || remote.status() == BlockedIdentity.RemoteDeleteStatus.NOT_REQUIRED) {
                user.setDeletionStatus(User.DeletionStatus.COMPLETED);
                user.setDeletionError(null);
                if (block != null) {
                    block.setReason(BlockedIdentity.Reason.DELETED);
                    block.setRemoteDeleteStatus(remote.status());
                    block.setRemoteDeleteError(null);
                    blockedIdentityRepository.save(block);
                }
                userRepository.save(user);
                auditLogService.record(user.getId(), "ACCOUNT_DELETED", "SUCCESS", remoteAddr,
                        "deletion_completed:" + remote.status().name());
                return new DeletionResult(User.DeletionStatus.COMPLETED, remote.status(),
                        "Account deleted and identity permanently blocked from re-provisioning.");
            }

            user.setDeletionStatus(User.DeletionStatus.FAILED);
            user.setDeletionError(remote.error());
            if (block != null) {
                block.setReason(BlockedIdentity.Reason.DELETED);
                block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
                block.setRemoteDeleteError(remote.error());
                blockedIdentityRepository.save(block);
            }
            userRepository.save(user);
            auditLogService.record(user.getId(), "ACCOUNT_DELETE_REMOTE_FAILED", "FAILURE", remoteAddr,
                    "uid_remains_blocked");
            return new DeletionResult(User.DeletionStatus.FAILED, BlockedIdentity.RemoteDeleteStatus.FAILED,
                    "Local account deleted and UID permanently blocked, but remote Firebase Auth deletion failed and awaits retry.");
        });
    }

    /**
     * Retries remote Firebase Auth deletion for a previously FAILED (or stale-lease PENDING) blocked identity:
     * 1. Atomically claims the retry row in its own committed transaction (blocking concurrent active retries).
     * 2. Executes the remote Firebase call strictly outside any DB transaction.
     * 3. Commits the final status in a separate transaction without ever downgrading a COMPLETED identity
     *    or overwriting a newer retry attempt.
     */
    public DeletionResult retryRemoteDeletion(String firebaseUid) {
        // Phase 1: atomically claim FAILED or stale PENDING state in its own transaction
        RetryClaim claim = requiresNewTx.execute(status -> {
            BlockedIdentity block = blockedIdentityRepository.findById(firebaseUid)
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Blocked identity not found."));
            if (isRemoteDeleteTerminal(block.getRemoteDeleteStatus())) {
                return new RetryClaim(
                        new DeletionResult(User.DeletionStatus.COMPLETED, block.getRemoteDeleteStatus(),
                                "Remote Firebase deletion already completed."),
                        null);
            }

            String userId = block.getUserId();
            Instant now = Instant.now();
            int claimed = blockedIdentityRepository.claimForRetry(
                    firebaseUid,
                    BlockedIdentity.RemoteDeleteStatus.PENDING,
                    BlockedIdentity.RemoteDeleteStatus.FAILED,
                    now,
                    now.minus(RETRY_LEASE));

            if (claimed == 0) {
                BlockedIdentity latest = blockedIdentityRepository.findById(firebaseUid).orElse(null);
                if (latest != null && isRemoteDeleteTerminal(latest.getRemoteDeleteStatus())) {
                    return new RetryClaim(
                            new DeletionResult(User.DeletionStatus.COMPLETED, latest.getRemoteDeleteStatus(),
                                    "Remote Firebase deletion already completed."),
                            null);
                }
                throw new ApiException(HttpStatus.CONFLICT,
                        "Remote Firebase deletion retry is already in progress.");
            }

            BlockedIdentity claimedBlock = blockedIdentityRepository.findById(firebaseUid)
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Blocked identity not found."));
            int claimedAttempts = claimedBlock.getAttempts();

            if (userId != null) {
                userRepository.findById(userId).ifPresent(user -> {
                    user.setDeletionAttempts(user.getDeletionAttempts() + 1);
                    userRepository.save(user);
                });
            }

            return new RetryClaim(null, new PendingRetry(firebaseUid, userId, claimedAttempts));
        });

        if (claim == null) {
            throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "Failed to initiate remote deletion retry.");
        }
        if (claim.immediateResult() != null) {
            return claim.immediateResult();
        }

        PendingRetry pending = claim.pendingRetry();

        // Phase 2: Execute remote Firebase deletion strictly OUTSIDE any DB transaction
        RemoteDeleteOutcome remote = attemptRemoteFirebaseDelete(pending.firebaseUid(), pending.userId());

        // Phase 3: Commit final status in a separate independent transaction
        return requiresNewTx.execute(status -> {
            BlockedIdentity block = blockedIdentityRepository.findById(pending.firebaseUid())
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Blocked identity not found."));
            User user = pending.userId() == null ? null : userRepository.findById(pending.userId()).orElse(null);

            if (isRemoteDeleteTerminal(block.getRemoteDeleteStatus())) {
                return new DeletionResult(User.DeletionStatus.COMPLETED, block.getRemoteDeleteStatus(),
                        "Remote Firebase deletion already completed.");
            }

            if (isRemoteDeleteTerminal(remote.status())) {
                block.setReason(BlockedIdentity.Reason.DELETED);
                block.setRemoteDeleteStatus(remote.status());
                block.setRemoteDeleteError(null);
                blockedIdentityRepository.save(block);
                if (user != null) {
                    user.setDeletionStatus(User.DeletionStatus.COMPLETED);
                    user.setDeletionError(null);
                    userRepository.save(user);
                }
                auditLogService.record(user == null ? null : user.getId(),
                        "ACCOUNT_DELETE_REMOTE_COMPLETED", "SUCCESS", null,
                        "retry_completed:" + remote.status().name());
                return new DeletionResult(User.DeletionStatus.COMPLETED, remote.status(),
                        "Remote Firebase deletion completed.");
            }

            if (block.getRemoteDeleteStatus() == BlockedIdentity.RemoteDeleteStatus.PENDING
                    && block.getAttempts() > pending.claimedAttempts()) {
                return new DeletionResult(User.DeletionStatus.PENDING, BlockedIdentity.RemoteDeleteStatus.PENDING,
                        "A newer remote Firebase deletion retry is already in progress.");
            }

            block.setReason(BlockedIdentity.Reason.DELETED);
            block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
            block.setRemoteDeleteError(remote.error());
            blockedIdentityRepository.save(block);
            if (user != null) {
                user.setDeletionStatus(User.DeletionStatus.FAILED);
                user.setDeletionError(remote.error());
                userRepository.save(user);
            }
            auditLogService.record(user == null ? null : user.getId(),
                    "ACCOUNT_DELETE_REMOTE_RETRY_FAILED", "FAILURE", null,
                    "uid_remains_blocked");
            return new DeletionResult(User.DeletionStatus.FAILED, BlockedIdentity.RemoteDeleteStatus.FAILED,
                    "Remote Firebase deletion retry failed; identity remains blocked.");
        });
    }

    private boolean isRemoteDeleteTerminal(BlockedIdentity.RemoteDeleteStatus status) {
        return status == BlockedIdentity.RemoteDeleteStatus.COMPLETED
                || status == BlockedIdentity.RemoteDeleteStatus.NOT_REQUIRED;
    }

    RemoteDeleteOutcome attemptRemoteFirebaseDelete(String firebaseUid, String userId) {
        if (firebaseUid == null || firebaseUid.isBlank()) {
            return new RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.NOT_REQUIRED, null);
        }
        if (!deleteRemoteUserEnabled) {
            String msg = truncate("Remote Firebase deletion disabled (FIREBASE_DELETE_REMOTE_USER=false); UID blocked locally.", 255);
            return new RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.FAILED, msg);
        }
        FirebaseApp app = firebaseAppProvider.getIfAvailable();
        if (app == null) {
            String msg = truncate("Firebase Admin SDK app with IAM credentials is not initialized.", 255);
            return new RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.FAILED, msg);
        }
        try {
            FirebaseAuth auth = FirebaseAuth.getInstance(app);
            auth.revokeRefreshTokens(firebaseUid);
            auth.deleteUser(firebaseUid);
            return new RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.COMPLETED, null);
        } catch (Exception ex) {
            log.warn("Remote Firebase Auth deletion failed for userId={}; UID remains blocked.",
                    userId == null ? "unknown" : userId);
            String msg = truncate("Remote Firebase deletion failed: " + ex.getClass().getSimpleName(), 255);
            return new RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.FAILED, msg);
        }
    }

    private void assertActive(User user) {
        if (user.getAccountStatus() != User.AccountStatus.ACTIVE
                || user.getDeletionStatus() != User.DeletionStatus.NONE) {
            throw new ApiException(HttpStatus.FORBIDDEN, "This account is deleted or not active.");
        }
    }

    private AuthenticatedUser toPrincipal(User user) {
        List<String> roleNames = user.getRoles().stream()
                .map(Role::getName)
                .sorted()
                .toList();
        return new AuthenticatedUser(
                user.getId(),
                user.getFirebaseUid(),
                user.getEmail(),
                user.getFullName(),
                roleNames
        );
    }

    public UserProfileResponse toProfileResponse(User user) {
        List<String> roleNames = user.getRoles().stream()
                .map(Role::getName)
                .sorted()
                .toList();
        return new UserProfileResponse(
                user.getId(),
                user.getFirebaseUid(),
                user.getEmail(),
                user.getFullName(),
                user.getPhotoUrl(),
                user.isEmailVerified(),
                user.getAuthProvider(),
                user.getPreferredTheme().name().toLowerCase(Locale.ROOT),
                roleNames
        );
    }

    private String normalizeEmail(String email, String uid) {
        if (email == null || email.isBlank()) {
            return uid + "@firebase-user.nexora.invalid";
        }
        return email.trim().toLowerCase(Locale.ROOT);
    }

    private String resolveDisplayName(VerifiedFirebaseToken token, String normalizedEmail) {
        if (token.name() != null && !token.name().isBlank()) {
            return truncate(token.name().trim(), 120);
        }
        int at = normalizedEmail.indexOf('@');
        String local = at > 0 ? normalizedEmail.substring(0, at) : "NEXORA User";
        return truncate(local, 120);
    }

    private String truncate(String val, int max) {
        if (val == null) return null;
        return val.length() > max ? val.substring(0, max) : val;
    }
}
