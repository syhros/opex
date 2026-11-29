import { useNavigate, useSearch } from '@tanstack/react-router';
import { AlertCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { isApiError } from '@/lib/api';
import { useDocumentTitle } from '@/lib/hooks';
import { useLogin } from '@/queries/auth';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Controls';
import { Logo } from '@/components/shell/Logo';

function loginError(e: unknown): string {
  if (isApiError(e)) {
    if (e.status === 401) return 'Wrong username or password.';
    if (e.status === 429) return 'Too many sign-in attempts. Wait a minute, then try again.';
    if (e.isNetwork) return 'Can’t reach the opex server. Check that you’re connected to your tailnet.';
    return e.message;
  }
  return 'Something went wrong. Try again.';
}

export function LoginPage() {
  useDocumentTitle('Sign in');
  const search = useSearch({ strict: false }) as { redirect?: string };
  const navigate = useNavigate();
  const login = useLogin();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate(
      { username: username.trim(), password },
      {
        onSuccess: () => {
          const to = search.redirect && search.redirect.startsWith('/') && !search.redirect.startsWith('//') ? search.redirect : '/';
          void navigate({ to, replace: true });
        },
      },
    );
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden px-5 pt-safe pb-safe">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{ background: 'radial-gradient(60% 50% at 50% 0%, var(--accent-soft), transparent 70%)' }}
      />
      <form
        data-testid="login-form"
        onSubmit={submit}
        className="relative w-full max-w-sm rounded-xl border border-line-2 bg-bg-1 p-6 sm:p-8"
        noValidate
      >
        <Logo className="mb-6" />
        <h1 className="text-2xl font-bold">Sign in</h1>
        <p className="mt-1 mb-6 text-base text-fg-2">Welcome back to your library.</p>
        <div className="flex flex-col gap-4">
          <Field label="Username" htmlFor="username">
            <input
              id="username"
              name="username"
              className="field"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          <Field label="Password" htmlFor="password">
            <input
              id="password"
              name="password"
              type="password"
              className="field"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          {login.isError ? (
            <p role="alert" className="flex items-start gap-2 rounded-md bg-danger/10 px-3 py-2.5 text-sm text-danger">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {loginError(login.error)}
            </p>
          ) : null}
          <Button type="submit" variant="primary" size="lg" loading={login.isPending} disabled={!username.trim() || !password} className="mt-2 w-full">
            Sign in
          </Button>
        </div>
      </form>
    </div>
  );
}
