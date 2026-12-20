import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type UserCredential,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

// Ensure session persists reliably across mobile Safari/Chrome tabs and redirects
const persistenceReady = setPersistence(auth, browserLocalPersistence).catch(() => {
  // Ignore when browser restricts storage (handled gracefully during sign-in)
});

export function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent,
  );
}

export function isInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Twitter|Snapchat|LinkedInApp|WebView|; wv\)/i.test(
    navigator.userAgent,
  );
}

export function isInsideIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function formatAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err);

  switch (code) {
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Switching to Redirect Sign-In works best on mobile.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completing login. Please try again or use Redirect Sign-In.';
    case 'auth/cancelled-popup-request':
      return 'Previous sign-in request was cancelled. Please tap Sign in with Google again.';
    case 'auth/operation-not-supported-in-this-environment':
      return 'This browser view restricts Google popups. Tap "Mobile Redirect Sign-In" or open this link in Chrome or Safari.';
    case 'auth/web-storage-unsupported':
      return 'Browser storage is blocked. Enable cookies/storage or open this link in Chrome or Safari (not incognito/in-app preview).';
    case 'auth/unauthorized-domain': {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      return `Sign-in domain "${host}" is not authorized yet in Firebase Authentication. Add this domain under Authorized Domains in Firebase Console.`;
    }
    case 'auth/network-request-failed':
      return 'Network connection failed during sign-in. Check your internet connection and retry.';
    case 'auth/disallowed_useragent':
      return 'Google blocks sign-in inside embedded in-app browsers. Open this link in Chrome or Safari to sign in.';
    default:
      if (msg.includes('disallowed_useragent')) {
        return 'Google blocks sign-in inside embedded in-app browsers. Open this link in Chrome or Safari to sign in.';
      }
      return msg || 'Sign-in failed. Please try again.';
  }
}

export async function handleRedirectResult(): Promise<UserCredential | null> {
  await persistenceReady;
  try {
    return await getRedirectResult(auth);
  } catch (err) {
    throw new Error(formatAuthError(err));
  }
}

export async function signInWithGoogle(options?: {
  preferRedirect?: boolean;
}): Promise<UserCredential | 'redirecting'> {
  await persistenceReady;

  const useRedirectFirst = options?.preferRedirect === true;
  if (useRedirectFirst) {
    await signInWithRedirect(auth, googleAuthProvider);
    return 'redirecting';
  }

  try {
    return await signInWithPopup(auth, googleAuthProvider);
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    // Automatically fall back to redirect sign-in on mobile/popup-blocked environments
    const shouldFallbackToRedirect =
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      (isMobileBrowser() && code === 'auth/popup-closed-by-user');

    if (shouldFallbackToRedirect && !isInsideIframe()) {
      await signInWithRedirect(auth, googleAuthProvider);
      return 'redirecting';
    }
    throw new Error(formatAuthError(err));
  }
}

export const logOut = () => signOut(auth);

export async function getAuthToken(): Promise<string> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  return user.getIdToken();
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAuthToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401 && auth.currentUser) {
    // Force-refresh token once on transient expiry and retry
    const freshToken = await auth.currentUser.getIdToken(true);
    headers.set('Authorization', `Bearer ${freshToken}`);
    return fetch(input, { ...init, headers });
  }
  return response;
}
