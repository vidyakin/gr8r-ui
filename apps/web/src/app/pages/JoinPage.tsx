/* Принятие приглашения по ссылке #/join/:token: показываем воркспейс и роль, без сессии даём сразу задать пароль или войти, с сессией — принимаем */
import * as React from 'react';
import { useNavigate, useParams } from 'react-router';
import { Badge, toast } from '@/components/ui';
import { tEnum, useT } from '@/i18n';
import { Logo } from '../components/brand';
import { AuthCard, AuthShell } from '../components/auth-shell';
import { ApiError, apiFor, errorMessage, ok } from '../data/api';
import { rememberWorkspace, useSession } from '../data/session';
import { pendingInvite } from '../lib/auth';
import { SECTIONS } from '../routes';
import { JoinAuthForm, type InvitePreview } from './JoinAuthForm';

const roleLabel = (role: string) => tEnum('role', role.charAt(0).toUpperCase() + role.slice(1), role);

export function JoinPage() {
  const tr = useT();
  const navigate = useNavigate();
  const { token = '' } = useParams();
  const session = useSession();
  const [preview, setPreview] = React.useState<InvitePreview | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [signingOut, setSigningOut] = React.useState(false);
  const started = React.useRef(false);

  // Загружаем публичный предпросмотр приглашения (название воркспейса, роль, email и есть ли аккаунт)
  React.useEffect(() => {
    let active = true;
    started.current = false;
    setPreview(null);
    setError('');
    setPreviewLoading(true);
    ok<InvitePreview>(apiFor().invites.preview.$post({ json: { token } }))
      .then(info => {
        if (active) setPreview(info);
      })
      .catch(e => {
        if (active) setError(errorMessage(e));
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const emailMatches = !!(preview && session.user && preview.email.toLowerCase() === session.user.email.toLowerCase());

  // Когда пользователь вошёл под нужным email — автоматически принимаем приглашение
  React.useEffect(() => {
    if (session.status !== 'authed' || !preview || !emailMatches || started.current) return;
    started.current = true;
    pendingInvite.set(null);
    ok<{ id: string; name: string }>(apiFor().invites.accept.$post({ json: { token } }))
      .then(async ws => {
        rememberWorkspace(ws.id);
        await session.refreshWorkspaces();
        session.switchWorkspace(ws.id);
        toast(tr('pages.join.joined', { name: ws.name }));
        navigate(SECTIONS.home.path, { replace: true });
      })
      .catch(e => {
        if (e instanceof ApiError && e.code === 'totp_required') {
          navigate('/setup-2fa', { replace: true, state: { returnTo: `/join/${token}` } });
        } else {
          setError(errorMessage(e));
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.status, preview, emailMatches]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await session.signOut();
    } finally {
      setSigningOut(false);
    }
  };

  const loading = previewLoading || session.status === 'loading';

  return (
    <AuthShell>
      <AuthCard>
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Logo height={30} />
        </div>
        <h1>{preview ? tr('pages.join.inviteTitle', { name: preview.workspaceName }) : tr('pages.join.title')}</h1>
        {preview && (
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 4 }}>
            <Badge tone="neutral">{tr('pages.join.inviteRole', { role: roleLabel(preview.role) })}</Badge>
          </div>
        )}
        {loading && <p className="sub">{tr('pages.join.checking')}</p>}
        {!loading && error && (
          <>
            <p className="sub">{error}</p>
            <p className="sub">{tr('pages.join.errorHint')}</p>
            <button
              type="button"
              className="btn btn-secondary btn-lg btn-block"
              onClick={() => navigate(session.status === 'authed' ? SECTIONS.home.path : '/signin', { replace: true })}
            >
              {session.status === 'authed' ? tr('pages.join.toApp') : tr('pages.auth.signIn')}
            </button>
          </>
        )}
        {!loading && !error && preview && session.status === 'anon' && <JoinAuthForm token={token} preview={preview} />}
        {!loading && !error && preview && session.status === 'authed' && emailMatches && (
          <p className="sub">{tr('pages.join.joining')}</p>
        )}
        {!loading && !error && preview && session.status === 'authed' && !emailMatches && session.user && (
          <>
            <p className="sub">{tr('pages.join.wrongAccount', { current: session.user.email, email: preview.email })}</p>
            <button type="button" className="btn btn-primary btn-lg btn-block" disabled={signingOut} onClick={() => void handleSignOut()}>
              {tr('pages.join.signOutAndContinue')}
            </button>
            <button type="button" className="btn btn-secondary btn-lg btn-block" onClick={() => navigate(SECTIONS.home.path, { replace: true })}>
              {tr('pages.join.toApp')}
            </button>
          </>
        )}
      </AuthCard>
    </AuthShell>
  );
}
