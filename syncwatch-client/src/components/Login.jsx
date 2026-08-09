import { useState } from "react";
import { Projector, SteppedButton, Wordmark } from "./PixelChrome";

function inviteCode() {
  try { return new URLSearchParams(window.location.search).get("room")?.trim() || ""; }
  catch { return ""; }
}

export const Login = ({ onLogin, onRegister }) => {
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [invite] = useState(inviteCode);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError("");

    if (!email.trim() || !password.trim()) {
      setError("all fields are required");
      return;
    }
    if (mode === "register" && !username.trim()) {
      setError("username cannot be empty");
      return;
    }
    if (password.length < 6) {
      setError("password must be at least 6 characters");
      return;
    }

    setLoading(true);
    try {
      if (mode === "login") {
        await onLogin(email.trim(), password);
      } else {
        await onRegister(email.trim(), username.trim(), password);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const toggleMode = () => {
    setMode((m) => (m === "login" ? "register" : "login"));
    setError("");
    setEmail("");
    setUsername("");
    setPassword("");
    setShowPassword(false);
  };

  return (
    <div className="win-wrap auth-window-wrap">
      <section className="win auth-panel" aria-labelledby="auth-title">
        <header className="auth-header">
          <span className="auth-title-lights" aria-hidden="true" />
          <h2 id="auth-title">{mode === "login" ? "Sign in" : "Create account"}</h2>
          {invite && <p className="auth-invite">Room <strong>{invite}</strong></p>}
        </header>
        <div className="auth-body">
          <form className="auth-fields" onSubmit={handleSubmit}>
            {mode === "register" && (
              <label>
                Username
                <span className="auth-input">
                  <input type="text" name="username" autoComplete="username" spellCheck="false" required
                    value={username} onChange={(e) => { setUsername(e.target.value); setError(""); }} />
                </span>
              </label>
            )}
            <label>
              Email
              <span className="auth-input">
                <input type="email" name="email" inputMode="email" autoComplete="email" spellCheck="false" required autoFocus
                  value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} />
              </span>
            </label>
            <div className="password-field">
              <label htmlFor="auth-password">Password</label>
              <div className="auth-input has-toggle">
                <input id="auth-password" name="password" type={showPassword ? "text" : "password"}
                  autoComplete={mode === "register" ? "new-password" : "current-password"} required
                  value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} />
                <button type="button" aria-controls="auth-password" aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? "Hide" : "Show"}</button>
              </div>
            </div>
            {error && <p className="err" role="alert">{error}</p>}
            <SteppedButton type="submit" disabled={loading}>
              {loading ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
            </SteppedButton>
            <div className="auth-actions">
              <span>{mode === "login" ? "New to SyncWatch?" : "Already have an account?"}</span>
              <button className="auth-link" type="button" onClick={toggleMode}>
                {mode === "login" ? "Create account" : "Sign in"}
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
};

export function AuthBrand() {
  return (
    <div className="auth-brand">
      <div className="auth-projector"><Projector width={158} /></div>
      <Wordmark />
    </div>
  );
}
