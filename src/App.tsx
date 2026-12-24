import { useState, useEffect, useCallback } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import Navbar from './components/Navbar';
import Hero from './components/Hero';
import Services from './components/Services';
import Features from './components/Features';
import Contact from './components/Contact';
import Footer from './components/Footer';
import LoginPage from './components/LoginPage';
import Dashboard from './components/dashboard/Dashboard';
import SetNewPassword from './components/SetNewPassword';
import { PORTAL_PATH } from './lib/routes';

const isPortalPath = (path: string) =>
  path === PORTAL_PATH || path.startsWith(`${PORTAL_PATH}/`);

function AppContent() {
  const { user, loading, isPasswordRecovery, googleAuthError } = useAuth();
  const [path, setPath] = useState(window.location.pathname);

  const navigate = useCallback((to: string) => {
    if (window.location.pathname !== to) window.history.pushState({}, '', to);
    setPath(to);
    window.scrollTo(0, 0);
  }, []);

  // Keep in sync with browser back/forward buttons
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Clean up any Zoho OAuth params from the URL on load
  // (Zoho redirects back with ?code=... which confuses Supabase auth)
  useEffect(() => {
    const url = new URL(window.location.href);
    const hasZohoCode = url.searchParams.has('code') &&
      url.searchParams.has('accounts-server');
    if (hasZohoCode) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  // When Google OAuth returns with a blocked account, show it on the portal login
  useEffect(() => {
    if (googleAuthError) navigate(PORTAL_PATH);
  }, [googleAuthError, navigate]);

  const goToPortal = useCallback(() => navigate(PORTAL_PATH), [navigate]);
  const goHome = useCallback(() => navigate('/'), [navigate]);

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <div className="text-center">
          <span className="text-3xl font-bold text-white">
            Nex<span className="text-yellow-400">AI</span>ra
          </span>
          <p className="text-gray-400 mt-2 text-sm animate-pulse">Loading...</p>
        </div>
      </div>
    );
  }

  if (isPasswordRecovery) {
    return <SetNewPassword onSuccess={goToPortal} />;
  }

  // ── Learner portal: /learn ──
  if (isPortalPath(path)) {
    if (user) return <Dashboard onLogout={goToPortal} />;
    return <LoginPage onBack={goHome} onSuccess={goToPortal} />;
  }

  // ── Marketing site ──
  return (
    <div className="min-h-screen">
      <Navbar onDashboardClick={goToPortal} />
      <Hero />
      <Services />
      <Features />
      <Contact />
      <Footer />
    </div>
  );
}

function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}

export default App;
