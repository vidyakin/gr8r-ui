/* Защита оболочки: без сессии открывается экран входа, без воркспейсов — онбординг (кроме общего демо-аккаунта) */
import { Navigate } from 'react-router';
import { Button } from '@/components/ui';
import { useT } from '@/i18n';
import { useSession } from '../data/session';
import { LoadingScreen } from '../data/store';

function isSharedDemoEmail(email: string | undefined): boolean {
  if (!email) return false;
  const rt = typeof window === 'undefined' ? undefined : window.__ERP_CONFIG__;
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const demoEmail = (rt?.demoEmail || env?.VITE_DEMO_EMAIL || '').trim().toLowerCase();
  return Boolean(demoEmail && email.trim().toLowerCase() === demoEmail);
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { status, user, workspaces, signOut } = useSession();
  const t = useT();

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'anon') return <Navigate to="/signin" replace />;
  if (!workspaces.length) {
    if (isSharedDemoEmail(user?.email)) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] p-6">
          <div className="max-w-md space-y-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6 text-center">
            <h1 className="text-lg font-semibold">{t('pages.auth.demoResettingTitle')}</h1>
            <p className="text-sm text-[var(--ink-2)]">{t('pages.auth.demoResettingBody')}</p>
            <div className="flex justify-center gap-2 pt-2">
              <Button variant="primary" onClick={() => window.location.reload()}>
                {t('pages.auth.demoRetry')}
              </Button>
              <Button variant="ghost" onClick={() => void signOut()}>
                {t('pages.auth.demoSignOut')}
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return <Navigate to="/onboarding" replace />;
  }
  return children;
}
