import { useState, type FormEvent } from 'react';
import { Database, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import type { AuthIdentity } from '../engine/types';
import { hermesApi, setAuthToken, type AuthStatusResponse } from '../services/api';

interface AuthGateProps {
  authStatus: AuthStatusResponse;
  onAuthenticated: (identity: AuthIdentity) => void;
}

const INPUT_CLASS =
  'w-full h-11 px-3.5 text-[15px] rounded-xl border border-black/[0.1] dark:border-white/[0.14] bg-[#F2F2F7]/70 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#3A3A3C] focus:ring-2 focus:ring-[#007AFF]/45';

export function AuthGate({ authStatus, onAuthenticated }: AuthGateProps) {
  const isFirstSetup = authStatus.needsInitialAdminSetup;
  const [username, setUsername] = useState(isFirstSetup ? 'admin' : '');
  const [displayName, setDisplayName] = useState('Administrator');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isFirstSetup) {
      if (password.length < 8) {
        setError('Das Passwort muss mindestens 8 Zeichen lang sein.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Die beiden Passwörter stimmen nicht überein.');
        return;
      }
    }

    setBusy(true);
    try {
      if (isFirstSetup) {
        const res = await hermesApi.setupInitialAdmin({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          password,
        });
        setAuthToken(res.token);
        onAuthenticated({
          subject: res.user.id,
          username: res.user.username,
          displayName: res.user.displayName,
          role: res.user.role,
          authMethod: 'session',
        });
      } else {
        const res = await hermesApi.login({
          username: username.trim(),
          password,
        });
        setAuthToken(res.token);
        onAuthenticated(res.identity);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F2F2F7] dark:bg-[#000000] text-[#1D1D1F] dark:text-[#F5F5F7] flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-[420px] space-y-5">
        <div className="text-center space-y-2">
          <div className="mx-auto w-14 h-14 rounded-[18px] bg-[#007AFF] dark:bg-[#0A84FF] text-white flex items-center justify-center shadow-[0_6px_20px_rgba(0,122,255,0.28)]">
            {isFirstSetup ? <UserPlus className="w-7 h-7" /> : <Lock className="w-7 h-7" />}
          </div>
          <h1 className="text-[26px] font-display font-bold tracking-[-0.03em]">
            Hermes Cockpit
          </h1>
          <p className="text-[14px] text-[#6E6E73] dark:text-[#98989D]">
            {isFirstSetup
              ? 'Ersteinrichtung: Lege jetzt dein lokales Administrator-Konto an.'
              : 'Serverseitig geschützte Anmeldung mit rollenbasierter Zugriffskontrolle.'}
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl p-5 sm:p-6 shadow-[0_2px_10px_rgba(0,0,0,0.04)] space-y-4"
        >
          {error && (
            <div className="p-3 rounded-xl bg-[#FF3B30]/10 border border-[#FF3B30]/25 text-[13px] font-medium text-[#D70015] dark:text-[#FF453A]">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-username" className="block text-[13px] font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Benutzername
            </label>
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="z. B. admin"
              className={INPUT_CLASS}
            />
          </div>

          {isFirstSetup && (
            <div className="space-y-1.5">
              <label htmlFor="auth-displayname" className="block text-[13px] font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
                Anzeigename
              </label>
              <input
                id="auth-displayname"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Administrator"
                className={INPUT_CLASS}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block text-[13px] font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Passwort
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={isFirstSetup ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isFirstSetup ? 'Mindestens 8 Zeichen' : 'Passwort eingeben'}
              className={INPUT_CLASS}
            />
          </div>

          {isFirstSetup && (
            <div className="space-y-1.5">
              <label htmlFor="auth-confirm" className="block text-[13px] font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
                Passwort bestätigen
              </label>
              <input
                id="auth-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Passwort wiederholen"
                className={INPUT_CLASS}
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[46px] rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold hover:opacity-92 active:scale-[0.985] transition-all disabled:opacity-50"
          >
            {busy
              ? 'Wird geprüft…'
              : isFirstSetup
              ? 'Administrator anlegen & starten'
              : 'Anmelden'}
          </button>

          <div className="pt-3 border-t border-black/[0.06] dark:border-white/[0.08] space-y-1.5 text-[12px] text-[#6E6E73] dark:text-[#98989D]">
            <div className="flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
              <span>Datenbank: {authStatus.databaseLabel}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-[#248A3D] dark:text-[#30D158]" />
              <span>Sitzungs-Token wird ausschließlich im Arbeitsspeicher gehalten.</span>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
