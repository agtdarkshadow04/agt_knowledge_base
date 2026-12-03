import { FormEvent, type ReactNode, useEffect, useState } from 'react';
import { parseCredentials, parseIamCredentials, validate } from '../lib/validation';
import { useAppSettings } from './AppSettingsContext';
import { useAuth } from './AuthContext';
import { formErrors, noFormErrors, TextField } from './Field';
import { useI18n } from './I18n';
import { LockKeyholeIcon, LogInIcon } from './Icons';
import { useNavigation } from './Navigation';

type Method = 'local' | 'agt';
const methods: Method[] = ['local', 'agt'];

export function LoginPage() {
  const { user, signIn, signInWithAgt } = useAuth();
  const { settings } = useAppSettings();
  const { route, navigate } = useNavigation();
  const next = route.page === 'login' ? route.next : null;
  const { t } = useI18n();
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<Method>('local');
  // AGT sign-in is offered only while the server says it is on and configured (issue #30).
  const method: Method = settings.iam.signIn ? chosen : 'local';

  // Once signed in, continue to the page that asked for the sign-in (only pages of this app, FE-4).
  useEffect(() => { if (user && next !== null) navigate(next, { replace: true }); }, [navigate, next, user]);
  if (user) return null;

  function choose(next: Method) {
    setChosen(next);
    setErrors(noFormErrors);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password'));
    // MEM-11: only while the server offers Remember me; the box starts unchecked on every visit.
    const rememberMe = settings.rememberMe.enabled && data.get('rememberMe') === 'on';
    if (method === 'agt') {
      const input = { travellerName: String(data.get('travellerName')), password };
      const checked = validate(parseIamCredentials, input);
      setErrors(formErrors(checked, t));
      if (!checked.ok) return;
      setBusy(true);
      try {
        await signInWithAgt(input.travellerName, input.password, rememberMe);
      } catch (cause) {
        setErrors(formErrors(cause, t));
      } finally { setBusy(false); }
      return;
    }
    const input = { username: String(data.get('username')), password };
    const checked = validate(parseCredentials, input);
    setErrors(formErrors(checked, t));
    if (!checked.ok) return;
    setBusy(true);
    try {
      await signIn(input.username, input.password, rememberMe);
    } catch (cause) {
      setErrors(formErrors(cause, t));
    } finally { setBusy(false); }
  }

  const form = (
    <form key={method} onSubmit={handleSubmit} className="stack-form" noValidate>
      {method === 'agt' ? (
        <TextField label={t.login.travellerName} name="travellerName" autoComplete="username" required maxLength={42} error={errors.fields.travellerName} />
      ) : (
        <TextField label={t.login.username} name="username" autoComplete="username" required error={errors.fields.username} />
      )}
      <TextField
        label={t.login.password}
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={errors.fields.password}
      />
      {settings.rememberMe.enabled && (
        <div className="remember-me">
          <label className="auth-method">
            <input type="checkbox" name="rememberMe" aria-describedby="remember-me-help" />
            <span>{t.login.rememberMe}</span>
          </label>
          <p id="remember-me-help" className="field-help">{t.login.rememberMeHelp}</p>
        </div>
      )}
      <button className="button button-primary" disabled={busy} type="submit"><LogInIcon />{busy ? t.login.submitting : t.login.submit}</button>
    </form>
  );

  return (
    <div className="page auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <LockKeyholeIcon className="auth-icon" />
        <p className="eyebrow">{t.login.eyebrow}</p>
        <h1 id="login-title">{t.login.title}</h1>
        {/* IAM-10: a labelled radio group, Local account first, while AGT sign-in is available. */}
        {settings.iam.signIn && (
          <fieldset className="auth-methods">
            <legend>{t.login.methods}</legend>
            {methods.map((option) => (
              <label key={option} className="auth-method">
                <input type="radio" name="login-method" value={option} checked={method === option} onChange={() => choose(option)} />
                <span>{option === 'agt' ? t.login.agtTab : t.login.localTab}</span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="auth-method-panel">
          <p>{method === 'agt' ? t.login.agtText : t.login.text}</p>
          {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
          {form}
          {/* IAM-10: travellers manage their AGT password at AGT IAM, which has no separate reset page. */}
          {method === 'agt' && settings.iam.url && (
            <p className="field-help">
              {t.login.agtForgot} <IamLink url={settings.iam.url}>{t.login.agtReset}</IamLink>
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

/** A link to AGT IAM (IAM-10), in a new tab; the server never requests it (SEC-14). */
export function IamLink({ url, children }: { url: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {children}<span className="sr-only"> {t.common.opensInNewTab}</span>
    </a>
  );
}
