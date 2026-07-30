import { useState, useEffect } from "react";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL;

async function authenticate(action, credentials, fallbackMessage) {
  const res = await fetch(`${BACKEND_URL}/auth/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(credentials),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || fallbackMessage);
  return data.user;
}

export function useAuth() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch(`${BACKEND_URL}/auth/me`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.user) setUser(data.user);
      })
      .catch(() => {})
      .finally(() => { if (active) setAuthLoading(false); });
    return () => { active = false; };
  }, []);

  async function register(email, username, password) {
    const user = await authenticate("register", { email, username, password }, "Registration failed");
    setUser(user);
    return user;
  }

  async function login(email, password) {
    const user = await authenticate("login", { email, password }, "Login failed");
    setUser(user);
    return user;
  }

  async function logout() {
    await fetch(`${BACKEND_URL}/auth/logout`, {
      method: "POST",
      credentials: "include",
    });
    setUser(null);
  }

  return { user, authLoading, register, login, logout };
}
