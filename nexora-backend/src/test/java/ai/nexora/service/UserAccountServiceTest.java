package ai.nexora.service;

import ai.nexora.entity.BlockedIdentity;
import ai.nexora.entity.Role;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.BlockedIdentityRepository;
import ai.nexora.repository.RoleRepository;
import ai.nexora.repository.SubscriptionRepository;
import ai.nexora.repository.UserRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.security.VerifiedFirebaseToken;
import com.google.firebase.FirebaseApp;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class UserAccountServiceTest {

    private UserRepository userRepository;
    private RoleRepository roleRepository;
    private SubscriptionRepository subscriptionRepository;
    private BlockedIdentityRepository blockedIdentityRepository;
    private AuditLogService auditLogService;
    private ObjectProvider<FirebaseApp> firebaseAppProvider;
    private PlatformTransactionManager transactionManager;
    private UserAccountService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        userRepository = mock(UserRepository.class);
        roleRepository = mock(RoleRepository.class);
        subscriptionRepository = mock(SubscriptionRepository.class);
        blockedIdentityRepository = mock(BlockedIdentityRepository.class);
        auditLogService = mock(AuditLogService.class);
        firebaseAppProvider = mock(ObjectProvider.class);
        transactionManager = mock(PlatformTransactionManager.class);
        when(firebaseAppProvider.getIfAvailable()).thenReturn(null);
        when(blockedIdentityRepository.findById(anyString())).thenReturn(Optional.empty());
        when(transactionManager.getTransaction(any())).thenAnswer(inv -> new SimpleTransactionStatus());

        service = new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, false);
    }

    @Test
    void provisionsNewUserWithNullPasswordHashAndFirebaseUid() {
        Role role = new Role();
        role.setName("ROLE_USER");

        when(userRepository.findByFirebaseUid("fb-new")).thenReturn(Optional.empty());
        when(userRepository.findByEmailIgnoreCaseAndFirebaseUidIsNull("new@example.com"))
                .thenReturn(Optional.empty());
        when(roleRepository.findByName("ROLE_USER")).thenReturn(Optional.of(role));
        when(userRepository.saveAndFlush(any(User.class))).thenAnswer(inv -> {
            User u = inv.getArgument(0);
            setUserId(u, "uuid-new");
            return u;
        });
        when(subscriptionRepository.findByUserId("uuid-new")).thenReturn(Optional.empty());

        VerifiedFirebaseToken token = new VerifiedFirebaseToken(
                "fb-new", "New@Example.com", true, "New User", "https://example.com/p.png", "google.com");

        AuthenticatedUser principal = service.findOrProvisionFromToken(token);

        assertEquals("uuid-new", principal.userId());
        assertEquals("fb-new", principal.firebaseUid());
        assertEquals("new@example.com", principal.email());
        verify(auditLogService).record(eq("uuid-new"), eq("ACCOUNT_PROVISIONED"), eq("SUCCESS"), isNull(), anyString());
        verify(subscriptionRepository).save(any());
    }

    @Test
    void blocksDeletedOrDisabledFirebaseUidFromReProvisioning() {
        BlockedIdentity block = new BlockedIdentity();
        block.setFirebaseUid("fb-deleted");
        block.setUserId("old-user");
        block.setReason(BlockedIdentity.Reason.DELETED);
        block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
        when(blockedIdentityRepository.findById("fb-deleted")).thenReturn(Optional.of(block));

        VerifiedFirebaseToken token = new VerifiedFirebaseToken(
                "fb-deleted", "deleted@example.com", true, "Old User", null, "google.com");

        ApiException ex = assertThrows(ApiException.class, () -> service.findOrProvisionFromToken(token));
        assertEquals(403, ex.getStatus().value());
        verify(userRepository, never()).saveAndFlush(any());
    }

    @Test
    void deleteAccountMarksFailedWhenRemoteDeleteDisabledButStillPermanentlyBlocksUid() {
        User active = new User();
        setUserId(active, "u-100");
        active.setFirebaseUid("fb-100");
        active.setEmail("real@example.com");
        active.setFullName("Real Name");
        active.setPasswordHash("legacy-hash");
        active.setPhotoUrl("https://example.com/photo.png");
        active.setAccountStatus(User.AccountStatus.ACTIVE);
        active.setDeletionStatus(User.DeletionStatus.NONE);

        BlockedIdentity storedBlock = new BlockedIdentity();
        storedBlock.setFirebaseUid("fb-100");
        AtomicReference<BlockedIdentity.RemoteDeleteStatus> statusAtSaveAndFlush = new AtomicReference<>();

        when(userRepository.findById("u-100")).thenReturn(Optional.of(active));
        when(userRepository.saveAndFlush(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.findById("fb-100"))
                .thenReturn(Optional.empty())
                .thenReturn(Optional.of(storedBlock));
        when(blockedIdentityRepository.saveAndFlush(any(BlockedIdentity.class))).thenAnswer(inv -> {
            BlockedIdentity b = inv.getArgument(0);
            statusAtSaveAndFlush.set(b.getRemoteDeleteStatus());
            return b;
        });
        when(blockedIdentityRepository.save(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));

        UserAccountService.DeletionResult result = service.deleteAccount("u-100", "127.0.0.1");

        assertEquals(User.DeletionStatus.FAILED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.FAILED, result.remoteDeleteStatus());
        assertEquals(User.AccountStatus.DELETED, active.getAccountStatus());
        assertEquals(User.DeletionStatus.FAILED, active.getDeletionStatus());
        assertNull(active.getFirebaseUid());
        assertEquals("Deleted User", active.getFullName());
        assertTrue(active.getEmail().startsWith("deleted-u-100@"));
        assertEquals(BlockedIdentity.RemoteDeleteStatus.PENDING, statusAtSaveAndFlush.get());
        verify(blockedIdentityRepository).saveAndFlush(any(BlockedIdentity.class));
        verify(blockedIdentityRepository).save(argThat(b ->
                "fb-100".equals(b.getFirebaseUid())
                        && b.getReason() == BlockedIdentity.Reason.DELETED
                        && b.getRemoteDeleteStatus() == BlockedIdentity.RemoteDeleteStatus.FAILED));
    }

    @Test
    void deleteAccountCommitsPendingBlockBeforeAttemptingRemoteFirebaseDelete() {
        UserAccountService remoteEnabledService = new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, true);

        User active = new User();
        setUserId(active, "u-200");
        active.setFirebaseUid("fb-200");
        active.setEmail("remote@example.com");
        active.setFullName("Remote User");
        active.setAccountStatus(User.AccountStatus.ACTIVE);
        active.setDeletionStatus(User.DeletionStatus.NONE);

        BlockedIdentity persistedPending = new BlockedIdentity();
        persistedPending.setFirebaseUid("fb-200");
        persistedPending.setUserId("u-200");
        persistedPending.setReason(BlockedIdentity.Reason.PENDING_DELETION);
        persistedPending.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);

        TransactionStatus tx1 = new SimpleTransactionStatus();
        TransactionStatus tx2 = new SimpleTransactionStatus();
        when(transactionManager.getTransaction(any())).thenReturn(tx1, tx2);
        when(userRepository.findById("u-200")).thenReturn(Optional.of(active));
        when(userRepository.saveAndFlush(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.findById("fb-200"))
                .thenReturn(Optional.empty())
                .thenReturn(Optional.of(persistedPending));
        AtomicReference<BlockedIdentity.RemoteDeleteStatus> statusAtSaveAndFlush = new AtomicReference<>();
        when(blockedIdentityRepository.saveAndFlush(any(BlockedIdentity.class))).thenAnswer(inv -> {
            BlockedIdentity b = inv.getArgument(0);
            statusAtSaveAndFlush.set(b.getRemoteDeleteStatus());
            return b;
        });
        when(blockedIdentityRepository.save(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));

        UserAccountService.DeletionResult result = remoteEnabledService.deleteAccount("u-200", "127.0.0.1");

        assertEquals(BlockedIdentity.RemoteDeleteStatus.PENDING, statusAtSaveAndFlush.get());
        assertEquals(User.DeletionStatus.FAILED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.FAILED, result.remoteDeleteStatus());

        InOrder order = inOrder(blockedIdentityRepository, transactionManager, firebaseAppProvider);
        order.verify(blockedIdentityRepository).saveAndFlush(any(BlockedIdentity.class));
        order.verify(transactionManager).commit(tx1);
        order.verify(firebaseAppProvider).getIfAvailable();
        order.verify(blockedIdentityRepository).save(any(BlockedIdentity.class));
        order.verify(transactionManager).commit(tx2);
    }

    @Test
    void linksLegacyUserOnlyWhenEmailIsVerifiedAndFirebaseUidIsNull() {
        User legacy = new User();
        setUserId(legacy, "legacy-uuid");
        legacy.setEmail("legacy@example.com");
        legacy.setFullName("Legacy User");
        legacy.setAccountStatus(User.AccountStatus.ACTIVE);
        legacy.setDeletionStatus(User.DeletionStatus.NONE);

        when(userRepository.findByFirebaseUid("fb-link")).thenReturn(Optional.empty());
        when(userRepository.findByEmailIgnoreCaseAndFirebaseUidIsNull("legacy@example.com"))
                .thenReturn(Optional.of(legacy));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));

        VerifiedFirebaseToken token = new VerifiedFirebaseToken(
                "fb-link", "legacy@example.com", true, "Legacy User", null, "password");

        AuthenticatedUser principal = service.findOrProvisionFromToken(token);

        assertEquals("legacy-uuid", principal.userId());
        assertEquals("fb-link", legacy.getFirebaseUid());
        verify(auditLogService).record(eq("legacy-uuid"), eq("LEGACY_ACCOUNT_LINKED"), eq("SUCCESS"), isNull(), anyString());
    }

    @Test
    void retryRemoteDeletionMethodIsNotAnnotatedTransactional() throws NoSuchMethodException {
        Method method = UserAccountService.class.getMethod("retryRemoteDeletion", String.class);
        assertNull(method.getAnnotation(Transactional.class));
    }

    @Test
    void retryRemoteDeletionCommitsPendingClaimBeforeRemoteCallAndMarksCompletedOnSuccess() {
        UserAccountService spied = spy(new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, true));

        User user = new User();
        setUserId(user, "u-300");
        user.setAccountStatus(User.AccountStatus.DELETED);
        user.setDeletionStatus(User.DeletionStatus.FAILED);
        user.setDeletionAttempts(1);

        BlockedIdentity block = new BlockedIdentity();
        block.setFirebaseUid("fb-300");
        block.setUserId("u-300");
        block.setReason(BlockedIdentity.Reason.DELETED);
        block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
        block.setRemoteDeleteError("timeout");
        block.setAttempts(1);

        TransactionStatus tx1 = new SimpleTransactionStatus();
        TransactionStatus tx2 = new SimpleTransactionStatus();
        when(transactionManager.getTransaction(any())).thenReturn(tx1, tx2);
        when(blockedIdentityRepository.findById("fb-300")).thenReturn(Optional.of(block));
        when(blockedIdentityRepository.claimForRetry(
                eq("fb-300"),
                eq(BlockedIdentity.RemoteDeleteStatus.PENDING),
                eq(BlockedIdentity.RemoteDeleteStatus.FAILED),
                any(Instant.class),
                any(Instant.class)))
                .thenAnswer(inv -> {
                    block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
                    block.setAttempts(block.getAttempts() + 1);
                    return 1;
                });
        when(userRepository.findById("u-300")).thenReturn(Optional.of(user));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.save(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));

        doReturn(new UserAccountService.RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.COMPLETED, null))
                .when(spied).attemptRemoteFirebaseDelete("fb-300", "u-300");

        UserAccountService.DeletionResult result = spied.retryRemoteDeletion("fb-300");

        assertEquals(User.DeletionStatus.COMPLETED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.COMPLETED, result.remoteDeleteStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.COMPLETED, block.getRemoteDeleteStatus());
        assertNull(block.getRemoteDeleteError());
        assertEquals(2, block.getAttempts());
        assertEquals(User.DeletionStatus.COMPLETED, user.getDeletionStatus());
        assertNull(user.getDeletionError());
        assertEquals(2, user.getDeletionAttempts());

        InOrder order = inOrder(blockedIdentityRepository, transactionManager, spied);
        order.verify(blockedIdentityRepository).claimForRetry(
                eq("fb-300"),
                eq(BlockedIdentity.RemoteDeleteStatus.PENDING),
                eq(BlockedIdentity.RemoteDeleteStatus.FAILED),
                any(Instant.class),
                any(Instant.class));
        order.verify(transactionManager).commit(tx1);
        order.verify(spied).attemptRemoteFirebaseDelete("fb-300", "u-300");
        order.verify(blockedIdentityRepository).save(block);
        order.verify(transactionManager).commit(tx2);
        verify(auditLogService).record(eq("u-300"), eq("ACCOUNT_DELETE_REMOTE_COMPLETED"),
                eq("SUCCESS"), isNull(), eq("retry_completed:COMPLETED"));
    }

    @Test
    void retryRemoteDeletionKeepsIdentityBlockedAndMarksFailedOnFirebaseFailure() {
        UserAccountService spied = spy(new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, true));

        User user = new User();
        setUserId(user, "u-301");
        user.setAccountStatus(User.AccountStatus.DELETED);
        user.setDeletionStatus(User.DeletionStatus.FAILED);
        user.setDeletionAttempts(1);

        BlockedIdentity block = new BlockedIdentity();
        block.setFirebaseUid("fb-301");
        block.setUserId("u-301");
        block.setReason(BlockedIdentity.Reason.DELETED);
        block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
        block.setAttempts(1);

        TransactionStatus tx1 = new SimpleTransactionStatus();
        TransactionStatus tx2 = new SimpleTransactionStatus();
        when(transactionManager.getTransaction(any())).thenReturn(tx1, tx2);
        when(blockedIdentityRepository.findById("fb-301")).thenReturn(Optional.of(block));
        when(blockedIdentityRepository.claimForRetry(
                eq("fb-301"),
                eq(BlockedIdentity.RemoteDeleteStatus.PENDING),
                eq(BlockedIdentity.RemoteDeleteStatus.FAILED),
                any(Instant.class),
                any(Instant.class)))
                .thenAnswer(inv -> {
                    block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
                    block.setAttempts(block.getAttempts() + 1);
                    return 1;
                });
        when(userRepository.findById("u-301")).thenReturn(Optional.of(user));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.save(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));

        doReturn(new UserAccountService.RemoteDeleteOutcome(
                BlockedIdentity.RemoteDeleteStatus.FAILED, "Remote Firebase deletion failed: FirebaseAuthException"))
                .when(spied).attemptRemoteFirebaseDelete("fb-301", "u-301");

        UserAccountService.DeletionResult result = spied.retryRemoteDeletion("fb-301");

        assertEquals(User.DeletionStatus.FAILED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.FAILED, result.remoteDeleteStatus());
        assertEquals(BlockedIdentity.Reason.DELETED, block.getReason());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.FAILED, block.getRemoteDeleteStatus());
        assertEquals("Remote Firebase deletion failed: FirebaseAuthException", block.getRemoteDeleteError());
        assertEquals(User.DeletionStatus.FAILED, user.getDeletionStatus());
        assertEquals("Remote Firebase deletion failed: FirebaseAuthException", user.getDeletionError());

        InOrder order = inOrder(blockedIdentityRepository, transactionManager, spied);
        order.verify(transactionManager).commit(tx1);
        order.verify(spied).attemptRemoteFirebaseDelete("fb-301", "u-301");
        order.verify(transactionManager).commit(tx2);
        verify(auditLogService).record(eq("u-301"), eq("ACCOUNT_DELETE_REMOTE_RETRY_FAILED"),
                eq("FAILURE"), isNull(), eq("uid_remains_blocked"));
    }

    @Test
    void retryRemoteDeletionRejectsConcurrentRetryWith409WhenAlreadyClaimed() throws Exception {
        UserAccountService spied = spy(new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, true));

        User user = new User();
        setUserId(user, "u-302");
        user.setAccountStatus(User.AccountStatus.DELETED);
        user.setDeletionStatus(User.DeletionStatus.FAILED);
        user.setDeletionAttempts(1);

        BlockedIdentity block = new BlockedIdentity();
        block.setFirebaseUid("fb-302");
        block.setUserId("u-302");
        block.setReason(BlockedIdentity.Reason.DELETED);
        block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
        block.setAttempts(1);

        AtomicInteger claimCounter = new AtomicInteger(0);
        CountDownLatch remoteStarted = new CountDownLatch(1);
        CountDownLatch releaseRemote = new CountDownLatch(1);

        when(blockedIdentityRepository.findById("fb-302")).thenReturn(Optional.of(block));
        when(blockedIdentityRepository.claimForRetry(
                eq("fb-302"),
                eq(BlockedIdentity.RemoteDeleteStatus.PENDING),
                eq(BlockedIdentity.RemoteDeleteStatus.FAILED),
                any(Instant.class),
                any(Instant.class)))
                .thenAnswer(inv -> {
                    if (claimCounter.compareAndSet(0, 1)) {
                        block.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
                        block.setAttempts(block.getAttempts() + 1);
                        return 1;
                    }
                    return 0;
                });
        when(userRepository.findById("u-302")).thenReturn(Optional.of(user));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.save(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));

        doAnswer(inv -> {
            remoteStarted.countDown();
            assertTrue(releaseRemote.await(5, TimeUnit.SECONDS));
            return new UserAccountService.RemoteDeleteOutcome(BlockedIdentity.RemoteDeleteStatus.COMPLETED, null);
        }).when(spied).attemptRemoteFirebaseDelete("fb-302", "u-302");

        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<UserAccountService.DeletionResult> first = executor.submit(() -> spied.retryRemoteDeletion("fb-302"));
            assertTrue(remoteStarted.await(5, TimeUnit.SECONDS));

            Future<ApiException> second = executor.submit(() ->
                    assertThrows(ApiException.class, () -> spied.retryRemoteDeletion("fb-302")));

            ApiException conflict = second.get(5, TimeUnit.SECONDS);
            assertEquals(409, conflict.getStatus().value());

            releaseRemote.countDown();
            UserAccountService.DeletionResult firstResult = first.get(5, TimeUnit.SECONDS);
            assertEquals(User.DeletionStatus.COMPLETED, firstResult.deletionStatus());
            assertEquals(BlockedIdentity.RemoteDeleteStatus.COMPLETED, block.getRemoteDeleteStatus());
            verify(spied, times(1)).attemptRemoteFirebaseDelete("fb-302", "u-302");
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    void retryRemoteDeletionIsIdempotentWhenAlreadyCompleted() {
        UserAccountService spied = spy(service);

        BlockedIdentity completed = new BlockedIdentity();
        completed.setFirebaseUid("fb-done");
        completed.setUserId("u-done");
        completed.setReason(BlockedIdentity.Reason.DELETED);
        completed.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.COMPLETED);

        when(blockedIdentityRepository.findById("fb-done")).thenReturn(Optional.of(completed));

        UserAccountService.DeletionResult result = spied.retryRemoteDeletion("fb-done");

        assertEquals(User.DeletionStatus.COMPLETED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.COMPLETED, result.remoteDeleteStatus());
        verify(blockedIdentityRepository, never()).claimForRetry(anyString(), any(), any(), any(), any());
        verify(spied, never()).attemptRemoteFirebaseDelete(anyString(), any());
    }

    @Test
    void retryRemoteDeletionDoesNotDowngradeCompletedIdentityOnLateFailure() {
        UserAccountService spied = spy(new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, true));

        BlockedIdentity pending = new BlockedIdentity();
        pending.setFirebaseUid("fb-303");
        pending.setUserId("u-303");
        pending.setReason(BlockedIdentity.Reason.DELETED);
        pending.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
        pending.setAttempts(1);

        BlockedIdentity alreadyCompleted = new BlockedIdentity();
        alreadyCompleted.setFirebaseUid("fb-303");
        alreadyCompleted.setUserId("u-303");
        alreadyCompleted.setReason(BlockedIdentity.Reason.DELETED);
        alreadyCompleted.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.COMPLETED);
        alreadyCompleted.setAttempts(2);

        AtomicReference<BlockedIdentity> current = new AtomicReference<>(pending);
        when(blockedIdentityRepository.findById("fb-303")).thenAnswer(inv -> Optional.of(current.get()));
        when(blockedIdentityRepository.claimForRetry(
                eq("fb-303"),
                eq(BlockedIdentity.RemoteDeleteStatus.PENDING),
                eq(BlockedIdentity.RemoteDeleteStatus.FAILED),
                any(Instant.class),
                any(Instant.class)))
                .thenAnswer(inv -> {
                    pending.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
                    pending.setAttempts(2);
                    return 1;
                });
        when(userRepository.findById("u-303")).thenReturn(Optional.empty());

        doAnswer(inv -> {
            current.set(alreadyCompleted);
            return new UserAccountService.RemoteDeleteOutcome(
                    BlockedIdentity.RemoteDeleteStatus.FAILED, "stale failure");
        }).when(spied).attemptRemoteFirebaseDelete("fb-303", "u-303");

        UserAccountService.DeletionResult result = spied.retryRemoteDeletion("fb-303");

        assertEquals(User.DeletionStatus.COMPLETED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.COMPLETED, result.remoteDeleteStatus());
        verify(blockedIdentityRepository, never()).save(any(BlockedIdentity.class));
    }

    @Test
    void retryRemoteDeletionDoesNotOverwriteNewerAttemptOnLateFailure() {
        UserAccountService spied = spy(new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, transactionManager, 100, true));

        BlockedIdentity first = new BlockedIdentity();
        first.setFirebaseUid("fb-304");
        first.setUserId("u-304");
        first.setReason(BlockedIdentity.Reason.DELETED);
        first.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.FAILED);
        first.setAttempts(1);

        BlockedIdentity newerInFlight = new BlockedIdentity();
        newerInFlight.setFirebaseUid("fb-304");
        newerInFlight.setUserId("u-304");
        newerInFlight.setReason(BlockedIdentity.Reason.DELETED);
        newerInFlight.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
        newerInFlight.setAttempts(3);

        AtomicReference<BlockedIdentity> current = new AtomicReference<>(first);
        when(blockedIdentityRepository.findById("fb-304")).thenAnswer(inv -> Optional.of(current.get()));
        when(blockedIdentityRepository.claimForRetry(
                eq("fb-304"),
                eq(BlockedIdentity.RemoteDeleteStatus.PENDING),
                eq(BlockedIdentity.RemoteDeleteStatus.FAILED),
                any(Instant.class),
                any(Instant.class)))
                .thenAnswer(inv -> {
                    first.setRemoteDeleteStatus(BlockedIdentity.RemoteDeleteStatus.PENDING);
                    first.setAttempts(2);
                    return 1;
                });
        when(userRepository.findById("u-304")).thenReturn(Optional.empty());

        doAnswer(inv -> {
            current.set(newerInFlight);
            return new UserAccountService.RemoteDeleteOutcome(
                    BlockedIdentity.RemoteDeleteStatus.FAILED, "stale worker timeout");
        }).when(spied).attemptRemoteFirebaseDelete("fb-304", "u-304");

        UserAccountService.DeletionResult result = spied.retryRemoteDeletion("fb-304");

        assertEquals(User.DeletionStatus.PENDING, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.PENDING, result.remoteDeleteStatus());
        verify(blockedIdentityRepository, never()).save(any(BlockedIdentity.class));
    }

    private void setUserId(User user, String id) {
        try {
            Field f = User.class.getDeclaredField("id");
            f.setAccessible(true);
            f.set(user, id);
        } catch (ReflectiveOperationException ex) {
            throw new RuntimeException(ex);
        }
    }
}
