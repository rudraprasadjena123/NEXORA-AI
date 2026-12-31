import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  createUserWithEmailAndPassword,
  onIdTokenChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type AuthProvider,
  type User,
} from 'firebase/auth';
import {
  auth,
  githubProvider,
  googleProvider,
  testConnection,
} from '../lib/firebase';
import { isRemoteBackendConfigured, setAccessToken, setTokenProvider } from '../lib/apiClient';
import { nexoraApi } from '../lib/nexoraApi';

export type SocialProviderKey = 'google' | 'github';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  authNotice: string | null;
  signInWithGoogle: () => Promise<User | null>;
  signInWithSocial: (provider: SocialProviderKey) => Promise<User | null>;
  signInWithEmail: (email: string, password: string) => Promise<User | null>;
  registerWithEmail: (fullName: string, email: string, password: string) => Promise<User | null>;
  sendPasswordReset: (email: string) => Promise<boolean>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
  clearAuthNotice: () => void;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

const PROVIDER_LABELS: Record<SocialProviderKey, string> = {
  google: 'Google',
  github: 'GitHub',
};

function mapAuthError(err: unknown, context: string): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';

  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in was cancelled. Try again whenever you are ready.';
    case 'auth/popup-blocked':
      return 'Pop-up was blocked by your browser. Please allow pop-ups and retry.';
    case 'auth/unauthorized-domain':
      return 'This domain is not yet authorized in Firebase Console > Authentication > Settings > Authorized domains.';
    case 'auth/operation-not-allowed':
      if (context === 'Password Reset') {
        return 'Email/Password sign-in is not enabled yet (auth/operation-not-allowed). Turn on Email/Password in Firebase Console > Authentication > Sign-in method.';
      }
      return `${context} is not enabled yet. Turn it on in Firebase Console > Authentication > Sign-in method.`;
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method. Sign in with your original method first.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Log In instead.';
    case 'auth/missing-email':
      return 'Please enter your email address first.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address (for example, name@example.com).';
    case 'auth/user-disabled':
      return 'This account has been disabled (auth/user-disabled).';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/user-not-found':
      return context === 'Password Reset'
        ? 'No Email/Password account was found for that email (auth/user-not-found). If you signed up with Google or GitHub, use that sign-in option instead.'
        : 'Incorrect email or password. Double-check your credentials or reset your password.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
      return context === 'Password Reset'
        ? `Unable to send password reset email (${code}). Make sure the account uses Email/Password sign-in.`
        : 'Incorrect email or password. Double-check your credentials or reset your password.';
    case 'auth/missing-continue-uri':
    case 'auth/invalid-continue-uri':
    case 'auth/unauthorized-continue-uri':
      return `Reset link redirect domain is not authorized (${code}). Check Firebase Console > Authentication > Settings > Authorized domains.`;
    case 'auth/invalid-sender':
    case 'auth/invalid-recipient-email':
    case 'auth/invalid-message-payload':
      return `Firebase could not send the reset email (${code}). Check Firebase Console > Authentication > Templates > Password reset.`;
    case 'auth/too-many-requests':
      return context === 'Password Reset'
        ? 'Too many reset requests for this email (auth/too-many-requests). Please wait a few minutes and check your inbox/spam folder before retrying.'
        : 'Too many attempts. Please wait a few minutes before trying again.';
    case 'auth/network-request-failed':
      return 'Network error contacting Firebase Authentication. Check your connection and retry.';
    default:
      return code ? `${context} failed (${code}). Please try again.` : `${context} failed. Please try again.`;
  }
}

function getProviderInstance(key: SocialProviderKey): AuthProvider {
  if (key === 'github') {
    return githubProvider;
  }
  return googleProvider;
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isRemoteBackendConfigured()) {
      void testConnection();
    }
    setTokenProvider(async () => (auth.currentUser ? auth.currentUser.getIdToken() : null));
    const unsubscribe = onIdTokenChanged(
      auth,
      async (nextUser) => {
        setUser(nextUser);
        if (nextUser) {
          try {
            const token = await nextUser.getIdToken();
            setAccessToken(token);
            if (isRemoteBackendConfigured()) {
              void nexoraApi.syncAuth().catch(() => {
                // Non-blocking sync; protected API calls surface auth errors directly
              });
            }
          } catch {
            setAccessToken(null);
          }
        } else {
          setAccessToken(null);
        }
        setAuthReady(true);
      },
      (err) => {
        setAccessToken(null);
        setAuthError(err instanceof Error ? err.message : 'Unable to initialize authentication.');
        setAuthReady(true);
      }
    );
    return () => {
      setTokenProvider(null);
      setAccessToken(null);
      unsubscribe();
    };
  }, []);

  const signInWithSocial = useCallback(async (providerKey: SocialProviderKey): Promise<User | null> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const credential = await signInWithPopup(auth, getProviderInstance(providerKey));
      return credential.user;
    } catch (err) {
      setAuthError(mapAuthError(err, `${PROVIDER_LABELS[providerKey]} Sign-In`));
      return null;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signInWithGoogle = useCallback(() => signInWithSocial('google'), [signInWithSocial]);

  const signInWithEmail = useCallback(async (email: string, password: string): Promise<User | null> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
      return credential.user;
    } catch (err) {
      setAuthError(mapAuthError(err, 'Email/Password Sign-In'));
      return null;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const registerWithEmail = useCallback(
    async (fullName: string, email: string, password: string): Promise<User | null> => {
      setAuthBusy(true);
      setAuthError(null);
      setAuthNotice(null);
      try {
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        const trimmedName = fullName.trim();
        if (trimmedName) {
          await updateProfile(credential.user, { displayName: trimmedName }).catch(() => {
            // Non-blocking profile update
          });
        }
        await sendEmailVerification(credential.user).catch(() => {
          // Non-blocking verification email
        });
        setAuthNotice('Account created! A verification link was sent to your email.');
        return credential.user;
      } catch (err) {
        setAuthError(mapAuthError(err, 'Email/Password Registration'));
        return null;
      } finally {
        setAuthBusy(false);
      }
    },
    []
  );

  const sendPasswordReset = useCallback(async (email: string): Promise<boolean> => {
    const trimmedEmail = email.trim().toLowerCase();
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      await sendPasswordResetEmail(auth, trimmedEmail);
      const sender = auth.config.authDomain ? `noreply@${auth.config.authDomain}` : 'Firebase';
      setAuthNotice(
        `Reset request accepted for ${trimmedEmail}. Check your inbox and Spam/Promotions folder for an email from ${sender}. Note: accounts created with Google or GitHub do not have a password to reset.`
      );
      return true;
    } catch (err) {
      setAuthError(mapAuthError(err, 'Password Reset'));
      return false;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthBusy(true);
    try {
      await signOut(auth);
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);
  const clearAuthNotice = useCallback(() => setAuthNotice(null), []);

  const value = useMemo<FirebaseContextValue>(
    () => ({
      user,
      authReady,
      authBusy,
      authError,
      authNotice,
      signInWithGoogle,
      signInWithSocial,
      signInWithEmail,
      registerWithEmail,
      sendPasswordReset,
      signOutUser,
      clearAuthError,
      clearAuthNotice,
    }),
    [
      user,
      authReady,
      authBusy,
      authError,
      authNotice,
      signInWithGoogle,
      signInWithSocial,
      signInWithEmail,
      registerWithEmail,
      sendPasswordReset,
      signOutUser,
      clearAuthError,
      clearAuthNotice,
    ]
  );

  return <FirebaseContext.Provider value={value}>{children}</FirebaseContext.Provider>;
}

export function useFirebaseAuth() {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used inside FirebaseProvider');
  }
  return ctx;
}
