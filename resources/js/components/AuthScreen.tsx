import { useState } from 'react';
import { ArrowRight, Lock, Sparkles } from 'lucide-react';
import { apiFetch, parseJsonResponse, setCsrfToken } from '../lib/csrf';
import { EveLogo } from './EveLogo';

export interface AuthUser {
  id: string | number;
  name: string;
  email: string;
  role?: string;
  canEnrollVoice?: boolean;
}

export interface MasterHint {
  name: string;
  email: string;
  role: string;
}

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthScreen({
  onAuthenticated,
}: AuthScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const res = await apiFetch('/api/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });

      const data = await parseJsonResponse<{
        user?: AuthUser;
        csrfToken?: string;
        message?: string;
        errors?: Record<string, string[]>;
      }>(res);

      setCsrfToken(data.csrfToken);

      if (!res.ok || !data.user) {
        const firstFieldErr = data.errors ? Object.values(data.errors)[0]?.[0] : null;
        setError(firstFieldErr || data.message || 'Invalid email or password.');
        return;
      }

      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-viewport">
      <div className="auth-card">
        <div className="auth-logo">
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              color: 'var(--accent)',
              marginBottom: 12,
            }}
          >
            <Sparkles size={13} />
            <span>Private Studio Access</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <EveLogo size={46} showWordmark />
          </div>
          <p>Poised Intelligence · Real-Time Voice</p>
        </div>

        {error && (
          <div className="notice-bar notice-error" style={{ fontSize: 12 }}>
            {error}
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit} autoComplete="off">
          <div className="input-field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              name="eve_login_email"
              type="email"
              required
              autoFocus
              autoComplete="off"
              placeholder="e.g. varun.jain@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="input-field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              name="eve_login_password"
              type="password"
              required
              autoComplete="new-password"
              placeholder="Create or enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <button className="btn btn-luxury" type="submit" disabled={submitting} style={{ marginTop: 4 }}>
            <Lock size={14} />
            <span>{submitting ? 'Signing in…' : 'Sign In to Eve'}</span>
            <ArrowRight size={15} />
          </button>

          <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--muted)', textAlign: 'center', lineHeight: 1.45 }}>
            New here? Enter any email (like <code>varun.jain@gmail.com</code>) and create a password for your own private space.
          </p>
        </form>
      </div>
    </div>
  );
}
