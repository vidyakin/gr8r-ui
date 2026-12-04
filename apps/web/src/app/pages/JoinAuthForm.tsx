/* Форма входа или создания аккаунта прямо на странице приглашения #/join/:token */
import * as React from 'react';
import { useNavigate } from 'react-router';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { RECOVERY_CODE_RE, TOTP_CODE_RE } from '@erp/shared';
import { cn } from '@/lib/utils';
import { useT } from '@/i18n';
import { FieldErr, StrengthMeter, useBusy } from '../components/auth-shell';
import { ApiError, errorMessage } from '../data/api';
import { useSession } from '../data/session';
import { authForm, pendingInvite, pwWeak } from '../lib/auth';

export interface InvitePreview {
  workspaceName: string;
  workspaceColor: string;
  email: string;
  role: string;
  userExists: boolean;
}

export function JoinAuthForm({ token, preview }: { token: string; preview: InvitePreview }) {
  const tr = useT();
  const navigate = useNavigate();
  const session = useSession();
  const [name, setName] = React.useState(authForm.name);
  const [pw, setPw] = React.useState('');
  const [show, setShow] = React.useState(false);
  const [err, setErr] = React.useState<{ name?: string; pw?: string }>({});
  const [challenge, setChallenge] = React.useState<string | null>(null);
  const [code, setCode] = React.useState('');
  const [factorError, setFactorError] = React.useState('');
  const [expired, setExpired] = React.useState(false);
  const [busy, run] = useBusy();

  const submitSignUp = (e: React.FormEvent) => {
    e.preventDefault();
    const nm = name.trim();
    const x: typeof err = {};
    authForm.name = nm;
    authForm.email = preview.email;
    if (!nm) x.name = tr('pages.auth.err.nameMissing');
    if (pwWeak(pw)) x.pw = tr('pages.auth.pwRule');
    setErr(x);
    if (x.name || x.pw) return;
    pendingInvite.set(token);
    void run(async () => {
      try {
        await session.signUp({ email: preview.email, password: pw, name: nm });
      } catch (ex) {
        setErr({ pw: errorMessage(ex) });
      }
    });
  };

  const submitSignIn = (e: React.FormEvent) => {
    e.preventDefault();
    authForm.email = preview.email;
    if (!pw) {
      setErr({ pw: tr('pages.auth.err.pwMissing') });
      return;
    }
    setErr({});
    pendingInvite.set(token);
    void run(async () => {
      try {
        const challengeToken = await session.signIn(preview.email, pw);
        if (challengeToken) {
          setPw('');
          setChallenge(challengeToken);
        }
      } catch (ex) {
        setErr({ pw: errorMessage(ex) });
      }
    });
  };

  const submitFactor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!challenge || expired) return;
    const value = code.trim();
    if (!TOTP_CODE_RE.test(value) && !RECOVERY_CODE_RE.test(value)) {
      setFactorError(tr('settings.loginSecurity.codeFormat'));
      return;
    }
    setFactorError('');
    void run(async () => {
      try {
        await session.signInWithFactor(challenge, value);
      } catch (ex) {
        setFactorError(errorMessage(ex));
        setExpired(ex instanceof ApiError && ex.code === 'invalid_login_challenge');
      }
    });
  };

  if (challenge) {
    return (
      <form className="contents" noValidate onSubmit={submitFactor}>
        <p className="sub">{tr('settings.loginSecurity.signInHelp')}</p>
        <div className="field">
          <label className="label" htmlFor="join-factor">{tr('settings.loginSecurity.loginCode')}</label>
          <input id="join-factor" className="input input-lg" autoFocus autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false}
            required maxLength={9} value={code} disabled={expired || busy} onChange={e => setCode(e.target.value)}
            aria-invalid={!!factorError} />
          <FieldErr>{factorError}</FieldErr>
        </div>
        <button type="submit" className={cn('btn btn-primary btn-lg btn-block', busy && 'is-loading')} disabled={busy || expired}>
          {tr('pages.join.signInAndJoin')}
        </button>
        <button type="button" className="btn btn-ghost btn-block" disabled={busy} onClick={() => { setChallenge(null); setCode(''); setFactorError(''); setExpired(false); }}>
          <KeyRound size={14} /> {tr('settings.loginSecurity.backToPassword')}
        </button>
      </form>
    );
  }

  return (
    <form className="contents" noValidate onSubmit={preview.userExists ? submitSignIn : submitSignUp}>
      <p className="sub">{preview.userExists ? tr('pages.join.signInPrompt') : tr('pages.join.signUpPrompt')}</p>
      <div className="field">
        <label className="label" htmlFor="j-email">{tr('pages.auth.email')}</label>
        <input className="input input-lg" id="j-email" type="email" value={preview.email} readOnly disabled />
      </div>
      {!preview.userExists && (
        <div className="field">
          <label className="label" htmlFor="j-name">{tr('pages.auth.fullName')}</label>
          <input className={cn('input input-lg', err.name && 'is-error')} id="j-name" autoFocus autoComplete="name"
            placeholder={tr('pages.auth.fullNamePlaceholder')} value={name} onChange={e => setName(e.target.value)} />
          <FieldErr>{err.name}</FieldErr>
        </div>
      )}
      <div className="field">
        <div className="row">
          <label className="label" htmlFor="j-pw">{preview.userExists ? tr('pages.auth.password') : tr('pages.join.createPassword')}</label>
          {preview.userExists && (
            <>
              <span className="sp" />
              <button type="button" className="link" style={{ fontSize: 12.5 }} onClick={() => { pendingInvite.set(token); authForm.email = preview.email; navigate('/forgot'); }}>
                {tr('pages.auth.forgot')}
              </button>
            </>
          )}
        </div>
        <div className="inwrap">
          <input className={cn('input input-lg', err.pw && 'is-error')} id="j-pw" type={show ? 'text' : 'password'}
            autoFocus={preview.userExists} autoComplete={preview.userExists ? 'current-password' : 'new-password'}
            style={{ paddingRight: 38 }} value={pw} onChange={e => setPw(e.target.value)} />
          <button type="button" className="ibtn ibtn-sm" style={{ position: 'absolute', right: 5 }}
            aria-label={show ? tr('pages.auth.hidePw') : tr('pages.auth.showPw')} onClick={() => setShow(s => !s)}>
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
        {!preview.userExists && <StrengthMeter pw={pw} />}
        {err.pw ? <FieldErr>{err.pw}</FieldErr> : !preview.userExists && <span className="hint">{tr('pages.auth.pwHint')}</span>}
      </div>
      <button type="submit" className={cn('btn btn-primary btn-lg btn-block', busy && 'is-loading')} disabled={busy}>
        {preview.userExists ? tr('pages.join.signInAndJoin') : tr('pages.join.signUpAndJoin')}
      </button>
    </form>
  );
}
