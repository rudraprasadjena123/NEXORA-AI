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
import org.springframework.beans.factory.ObjectProvider;

import java.lang.reflect.Field;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class UserAccountServiceTest {

    private UserRepository userRepository;
    private RoleRepository roleRepository;
    private SubscriptionRepository subscriptionRepository;
    private BlockedIdentityRepository blockedIdentityRepository;
    private AuditLogService auditLogService;
    private UserAccountService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        userRepository = mock(UserRepository.class);
        roleRepository = mock(RoleRepository.class);
        subscriptionRepository = mock(SubscriptionRepository.class);
        blockedIdentityRepository = mock(BlockedIdentityRepository.class);
        auditLogService = mock(AuditLogService.class);
        ObjectProvider<FirebaseApp> firebaseAppProvider = mock(ObjectProvider.class);
        when(firebaseAppProvider.getIfAvailable()).thenReturn(null);
        when(blockedIdentityRepository.findById(anyString())).thenReturn(Optional.empty());

        service = new UserAccountService(
                userRepository, roleRepository, subscriptionRepository,
                blockedIdentityRepository, auditLogService, firebaseAppProvider, 100, false);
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

        when(userRepository.findById("u-100")).thenReturn(Optional.of(active));
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.saveAndFlush(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(blockedIdentityRepository.save(any(BlockedIdentity.class))).thenAnswer(inv -> inv.getArgument(0));

        UserAccountService.DeletionResult result = service.deleteAccount("u-100", "127.0.0.1");

        assertEquals(User.DeletionStatus.FAILED, result.deletionStatus());
        assertEquals(BlockedIdentity.RemoteDeleteStatus.FAILED, result.remoteDeleteStatus());
        assertEquals(User.AccountStatus.DELETED, active.getAccountStatus());
        assertEquals(User.DeletionStatus.FAILED, active.getDeletionStatus());
        assertNull(active.getFirebaseUid());
        assertEquals("Deleted User", active.getFullName());
        assertTrue(active.getEmail().startsWith("deleted-u-100@"));
        verify(blockedIdentityRepository).saveAndFlush(argThat(b ->
                "fb-100".equals(b.getFirebaseUid())
                        && b.getRemoteDeleteStatus() == BlockedIdentity.RemoteDeleteStatus.PENDING));
        verify(blockedIdentityRepository).save(argThat(b ->
                "fb-100".equals(b.getFirebaseUid())
                        && b.getReason() == BlockedIdentity.Reason.DELETED
                        && b.getRemoteDeleteStatus() == BlockedIdentity.RemoteDeleteStatus.FAILED));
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
