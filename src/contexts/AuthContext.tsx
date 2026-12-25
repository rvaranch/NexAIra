import { createContext, useContext, useEffect, useState, ReactNode, useCallback } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { portalUrl } from '../lib/routes';

export type EmailStatus = {
  is_allowed: boolean;
  account_created: boolean;
  full_name: string | null;
};

// ── SESSION TIMEOUT SETTINGS ─────────────────────────────────────────────
// 🧪 TEST MODE: 2 min timeout, warn at 1 min
// To restore production values, change to:
//   SESSION_DURATION_MS = 24 * 60 * 60 * 1000  (24 hours)
//   WARN_BEFORE_MS      = 5 * 60 * 1000         (5 minutes)
//   CHECK_INTERVAL_MS   = 60 * 1000             (1 minute)
const SESSION_DURATION_MS = 24 * 60 * 60 * 1000  //(24 hours)
const WARN_BEFORE_MS      = 5 * 60 * 1000;  // 🧪 TEST: warn at 5 min left
const LAST_ACTIVE_KEY     = 'nexaira_last_active';
const LOGIN_TIME_KEY      = 'nexaira_login_time';
const CHECK_INTERVAL_MS   = 60 * 1000;      // 🧪 TEST: check every 1 minute

// ── SINGLE ACTIVE SESSION ────────────────────────────────────────────────
// Newest login wins: a fresh sign-in claims the account (active_sessions table,
// see supabase_schema_v3.sql) and every other device signs itself out.
const CLAIM_PENDING_KEY     = 'nexaira_claim_session';   // set just before a real login
const SESSION_CHECK_MS      = 30 * 1000;
const SIGNED_IN_ELSEWHERE   = 'Your account was signed in on another device, so you have been logged out here.';

// The Supabase session id is inside the access token (JWT) and stays the
// same across token refreshes for one login.
function sessionIdOf(session: Session): string {
  try {
    const payload = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).session_id ?? '';
  } catch {
    return '';
  }
}

// Reset the inactivity clock on any user interaction
function refreshActivityTimestamp() {
  localStorage.setItem(LAST_ACTIVE_KEY, Date.now().toString());
}

type AuthContextType = {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isPasswordRecovery: boolean;
  sessionExpiring: boolean;      // true when < 5 min left
  sessionExpiresAt: Date | null; // exact expiry time
  googleAuthError: string | null;
  clearGoogleAuthError: () => void;
  checkEmailStatus: (email: string) => Promise<EmailStatus>;
  signInWithEmail: (email: string, password: string) => Promise<{ error: string | null }>;
  createAccount: (email: string, password: string) => Promise<{ error: string | null; needsConfirmation?: boolean }>;
  signInWithGoogle: () => Promise<{ error: string | null }>;
  sendPasswordReset: (email: string) => Promise<{ error: string | null }>;
  updatePassword: (newPassword: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser]                             = useState<User | null>(null);
  const [session, setSession]                       = useState<Session | null>(null);
  const [loading, setLoading]                       = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [googleAuthError, setGoogleAuthError]       = useState<string | null>(null);
  const [sessionExpiring, setSessionExpiring]       = useState(false);
  const [sessionExpiresAt, setSessionExpiresAt]     = useState<Date | null>(null);

  // ── Session timeout checker (based on last activity, not login time) ────
  const checkSessionTimeout = useCallback(async (currentUser: User | null) => {
    if (!currentUser) return;

    const lastActiveStr = localStorage.getItem(LAST_ACTIVE_KEY);
    if (!lastActiveStr) {
      // No activity recorded yet — set it now
      refreshActivityTimestamp();
      return;
    }

    const lastActive = parseInt(lastActiveStr, 10);
    const expiresAt  = lastActive + SESSION_DURATION_MS;
    const now        = Date.now();
    const remaining  = expiresAt - now;

    setSessionExpiresAt(new Date(expiresAt));

    if (remaining <= 0) {
      // 24 hours of inactivity — sign out
      localStorage.removeItem(LAST_ACTIVE_KEY);
      localStorage.removeItem(LOGIN_TIME_KEY);
      await supabase.auth.signOut({ scope: 'local' });
      return;
    }

    if (remaining <= WARN_BEFORE_MS) {
      setSessionExpiring(true);
    } else {
      setSessionExpiring(false);
    }
  }, []);

  // ── Auth state listener ─────────────────────────────────────────────────
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    // NOTE: this callback must stay synchronous. Awaiting other Supabase calls
    // inside it deadlocks the client's auth lock (page stuck on "Loading..."
    // after reload). Any Supabase work is deferred with setTimeout instead.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        localStorage.setItem(CLAIM_PENDING_KEY, '1'); // reset link is a fresh login
        setIsPasswordRecovery(true);
        setSession(session);
        setUser(session?.user ?? null);
        setLoading(false);
        return;
      }

      if (event === 'SIGNED_IN' && session?.user?.app_metadata?.provider === 'google') {
        const email = session.user.email!;
        setTimeout(async () => {
          const status = await checkEmailStatus(email);
          if (!status.is_allowed) {
            await supabase.auth.signOut({ scope: 'local' });
            setGoogleAuthError('This Google account is not registered with NexAIra. Please contact your trainer to get access.');
            setSession(null);
            setUser(null);
            return;
          }
          if (!status.account_created) {
            await supabase.rpc('mark_account_created', { user_email: email });
          }
        }, 0);
      }

      // Record login time and initial activity timestamp on fresh sign-in
      if (event === 'SIGNED_IN' && session?.user) {
        if (!localStorage.getItem(LOGIN_TIME_KEY)) {
          localStorage.setItem(LOGIN_TIME_KEY, Date.now().toString());
        }
        // Always refresh activity on sign-in (covers page reloads too)
        refreshActivityTimestamp();
      }

      if (event === 'SIGNED_OUT') {
        localStorage.removeItem(LOGIN_TIME_KEY);
        localStorage.removeItem(LAST_ACTIVE_KEY);
        setSessionExpiring(false);
        setSessionExpiresAt(null);
      }

      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  // ── Periodic session timeout check ─────────────────────────────────────
  useEffect(() => {
    if (!user) return;

    // Run immediately on mount
    checkSessionTimeout(user);

    const interval = setInterval(() => {
      checkSessionTimeout(user);
    }, CHECK_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [user, checkSessionTimeout]);

  // ── Single active session ──────────────────────────────────────────────
  // After a real login this device claims the account and ends the account's
  // other sessions. Otherwise it keeps checking that it is still the active
  // login (instantly via realtime, plus every 30 s and when the tab is shown)
  // and signs itself out if another device has taken over.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    let running = false;

    const claim = async () => {
      const { error } = await supabase.rpc('claim_session', {
        device_info: navigator.userAgent,
      });
      if (error) return false;
      localStorage.removeItem(CLAIM_PENDING_KEY);
      await supabase.auth.signOut({ scope: 'others' }); // revoke other devices' logins
      return true;
    };

    const check = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        const { data: { session: current } } = await supabase.auth.getSession();
        if (!current || cancelled) return;
        const mySessionId = sessionIdOf(current);
        if (!mySessionId) return;

        if (localStorage.getItem(CLAIM_PENDING_KEY)) {
          await claim();
          return;
        }

        const { data, error } = await supabase
          .from('active_sessions')
          .select('session_id')
          .eq('user_id', current.user.id)
          .maybeSingle();
        if (error || cancelled) return;         // table missing / offline: don't kick anyone out

        if (!data) {                            // learners signed in before this feature
          await claim();
        } else if (data.session_id !== mySessionId) {
          setGoogleAuthError(SIGNED_IN_ELSEWHERE); // shown on the login page
          await supabase.auth.signOut({ scope: 'local' });
        }
      } finally {
        running = false;
      }
    };

    check();
    const interval = setInterval(check, SESSION_CHECK_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    const channel = supabase
      .channel(`active-session-${user.id}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'active_sessions', filter: `user_id=eq.${user.id}` },
        () => { check(); })
      .subscribe();

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [user?.id]);

  // ── Activity listeners — reset inactivity clock on any interaction ──────
  useEffect(() => {
    if (!user) return;

    const events = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'];
    
    // Throttle: only update localStorage at most once every 30 seconds
    let lastUpdate = 0;
    const handleActivity = () => {
      const now = Date.now();
      if (now - lastUpdate > 30_000) {
        lastUpdate = now;
        refreshActivityTimestamp();
        // If warning was showing, dismiss it since user is active
        setSessionExpiring(false);
      }
    };

    events.forEach(e => window.addEventListener(e, handleActivity, { passive: true }));
    return () => events.forEach(e => window.removeEventListener(e, handleActivity));
  }, [user]);

  // ── Auth methods ────────────────────────────────────────────────────────
  const checkEmailStatus = useCallback(async (email: string): Promise<EmailStatus> => {
    const { data, error } = await supabase.rpc('check_email_allowed', {
      check_email: email.toLowerCase().trim(),
    });
    if (error || !data) return { is_allowed: false, account_created: false, full_name: null };
    return data as EmailStatus;
  }, []);

  const signInWithEmail = async (email: string, password: string) => {
    localStorage.setItem(CLAIM_PENDING_KEY, '1');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) localStorage.removeItem(CLAIM_PENDING_KEY);
    return { error: error?.message ?? null };
  };

  const createAccount = async (email: string, password: string) => {
    localStorage.setItem(CLAIM_PENDING_KEY, '1');
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) { localStorage.removeItem(CLAIM_PENDING_KEY); return { error: error.message }; }
    if (!data.session) return { error: null, needsConfirmation: true };
    await supabase.rpc('mark_account_created', { user_email: email });
    return { error: null, needsConfirmation: false };
  };

  const signInWithGoogle = async () => {
    setGoogleAuthError(null);
    localStorage.setItem(CLAIM_PENDING_KEY, '1'); // claimed after Google redirects back
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: portalUrl() },
    });
    if (error) localStorage.removeItem(CLAIM_PENDING_KEY);
    return { error: error?.message ?? null };
  };

  const sendPasswordReset = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: portalUrl(),
    });
    return { error: error?.message ?? null };
  };

  const updatePassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (!error) setIsPasswordRecovery(false);
    return { error: error?.message ?? null };
  };

  const clearGoogleAuthError = () => setGoogleAuthError(null);

  const signOut = async () => {
    localStorage.removeItem(LOGIN_TIME_KEY);
    localStorage.removeItem(LAST_ACTIVE_KEY);
    localStorage.removeItem(CLAIM_PENDING_KEY);
    // Local only: a stale device logging out must not end the active device's login
    await supabase.auth.signOut({ scope: 'local' });
    setIsPasswordRecovery(false);
    setSessionExpiring(false);
    setSessionExpiresAt(null);
  };

  return (
    <AuthContext.Provider value={{
      user, session, loading,
      isPasswordRecovery, sessionExpiring, sessionExpiresAt,
      googleAuthError, clearGoogleAuthError,
      checkEmailStatus, signInWithEmail, createAccount,
      signInWithGoogle, sendPasswordReset, updatePassword, signOut,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
