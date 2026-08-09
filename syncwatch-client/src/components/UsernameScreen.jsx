import React from "react";
import { AuthBrand, Login } from "./Login";

export const UsernameScreen = ({ onLogin, onRegister }) => (
  <div className="sw auth-root">
    <main className="auth-screen auth-counter">
      <AuthBrand />
      <Login onLogin={onLogin} onRegister={onRegister} />
    </main>
  </div>
);
