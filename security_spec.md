# NEXORA AI — Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership Isolation (PII Protection)**: Every document under `/users/{userId}` and its subcollections (`conversations`, `usageLogs`) is readable and writable **only** by the verified authenticated user whose `request.auth.uid == userId`. Zero blanket `isSignedIn()` reads exist.
2. **Email Verification Required**: All reads and writes enforce `request.auth.token.email_verified == true`.
3. **Master Gate on Subcollections**: Creating a `conversation` or `usageLog` requires that the parent `/users/{userId}` profile document exists and that `ownerId == request.auth.uid`.
4. **Immutability & Privilege Prevention**: Users cannot assign roles/admin fields, raise `dailyLimit`, change `plan`, alter `uid`/`email`/`ownerId`, or forge `createdAt`/`updatedAt` timestamps (enforced via `request.time`).
5. **Append-Only Usage Logs**: `usageLogs` allow `create`, `get`, `list` (scoped to `resource.data.ownerId == request.auth.uid`), and `delete` (only for owner account cleanup), and strictly deny `update`.
6. **Bounded Payloads**: Every string, ID, and array has explicit `.size()` caps preventing resource poisoning or Denial-of-Wallet writes.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-user profile read**: User B attempts `get /users/{userA}`.
2. **Cross-user conversation list**: User B attempts `list /users/{userA}/conversations` without ownership.
3. **Unverified email write**: Signed-in user with `email_verified: false` creates `/users/{uid}`.
4. **Identity spoofing on create**: User A creates `/users/{userA}/conversations/c1` with `ownerId: "userB"`.
5. **Plan escalation on create**: User A creates `/users/{userA}` with `plan: "Enterprise Unlimited"`.
6. **Quota escalation on update**: User A updates `/users/{userA}` with `{ dailyLimit: 999999, updatedAt: serverTimestamp() }`.
7. **Shadow/ghost field injection**: User A creates `/users/{userA}` with extra field `isAdmin: true`.
8. **Timestamp spoofing**: User A creates a conversation with client-supplied `createdAt: "2020-01-01T00:00:00Z"`.
9. **ID poisoning**: User A creates `/users/{userA}/conversations/{150-char-junk-id}`.
10. **Oversized prompt / Denial-of-Wallet**: User A creates a conversation with `question` length `12000` (> `8000` limit).
11. **Usage log tampering**: User A attempts `update /users/{userA}/usageLogs/log1` to rewrite `outcome` or `latencyMs`.
12. **Orphaned subcollection write**: User A attempts to create a `conversation` before `/users/{userA}` exists.

## 3. Red Team Verification Checklist
- Shadow Update Test (`affectedKeys().hasOnly(...)` + `hasAll`/`hasOnly` on create): Covered across all 3 collections.
- Email Spoofing Test (`email_verified == true`): Enforced in `isVerifiedUser()`.
- PII Blanket Test (no `isSignedIn()` reads): Enforced via `isOwner(userId)` + `resource.data.ownerId == request.auth.uid`.
- Query Trust Test (every `allow list` validates `resource.data.ownerId == request.auth.uid`): Enforced on both subcollections; `users` collection has no `allow list`.
- Value Poisoning Test (`isValid*` wraps every `create` and `update`): Enforced.
