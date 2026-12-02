"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { createRecoveryAuth, getAuthClient } from "@/modules/auth/client";
import { minimumPasswordLength } from "@/modules/auth/password";
import { finishInvitationAuth, invitationPath } from "@/modules/groups/invitation-context";

type EmailAction = "signup" | "recovery";
type RecoveryAuth = NonNullable<ReturnType<typeof createRecoveryAuth>>;
const invalidLink = "Link inválido, expirado ou já utilizado. Solicite um novo link ou, se já confirmou seu e-mail, entre na sua conta.";

export default function CallbackPage() {
  const started = useRef(false);
  const pendingToken = useRef<string | null>(null);
  const recoveryAuth = useRef<RecoveryAuth | null>(null);
  const [action, setAction] = useState<EmailAction | null>(null);
  const [canReset, setCanReset] = useState(false);
  const [message, setMessage] = useState("Preparando link…");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Colar outro link nesta mesma rota pode mudar só o fragmento.
    function openNewLink() {
      if (new URLSearchParams(window.location.hash.slice(1)).has("token_hash")) {
        window.location.reload();
      }
    }
    window.addEventListener("hashchange", openNewLink);
    return () => window.removeEventListener("hashchange", openNewLink);
  }, []);

  useEffect(() => {
    // O fragmento fica no navegador. A query é aceita para e-mails já enviados.
    if (started.current) return;
    started.current = true;
    const query = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    window.history.replaceState(null, "", "/conta/callback/");

    async function prepare() {
      const client = getAuthClient();
      if (!client) {
        setMessage("Autenticação ainda não configurada.");
        return;
      }
      try {
        if (query.has("error") || fragment.has("error")) throw new Error();
        const params = fragment.has("token_hash") ? fragment : query;
        const token = params.get("token_hash");
        const type = params.get("type");
        const code = query.get("code");

        if (params.has("token_hash")) {
          if (!token || code || (type !== "signup" && type !== "recovery")) {
            throw new Error();
          }
          pendingToken.current = token;
          setAction(type);
          setMessage(
            type === "signup"
              ? "Confirme seu endereço de e-mail para concluir o cadastro."
              : "Valide o link para escolher uma nova senha.",
          );
          return;
        }

        if (!code) throw new Error();
        const flowId = query.get("sb_flow_id");
        let recoverySession: Session | null = null;
        const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
          if (event === "PASSWORD_RECOVERY") recoverySession = session;
        });
        try {
          const { data, error } = await client.auth.exchangeCodeForSession(
            code,
            flowId === null ? undefined : { flowId },
          );
          if (error) throw error;
          if (recoverySession && data.session === recoverySession) {
            // O link legado do Supabase já foi consumido antes de chegar aqui.
            await client.auth.signOut({ scope: "local" });
            setMessage("Solicite um novo link de recuperação para redefinir sua senha.");
            return;
          }
        } finally {
          subscription.unsubscribe();
        }
        if (finishInvitationAuth("google")) {
          window.location.replace(invitationPath);
          return;
        }
        setMessage("Autenticação concluída. Você pode acessar seu perfil.");
      } catch {
        setMessage(invalidLink);
      }
    }
    void prepare();
    return () => {
      void recoveryAuth.current?.dispose();
      recoveryAuth.current = null;
    };
  }, []);

  async function verifyEmailAction() {
    const token = pendingToken.current;
    if (!action || !token) return;
    pendingToken.current = null;
    setBusy(true);
    setMessage("Verificando link…");
    let recovery: RecoveryAuth | null = null;
    try {
      if (action === "recovery") {
        recovery = createRecoveryAuth();
        recoveryAuth.current = recovery;
      }
      const auth = action === "recovery" ? recovery : getAuthClient()?.auth;
      if (!auth) throw new Error();
      const { data, error } = await auth.verifyOtp({ token_hash: token, type: action });
      if (error || !data.session) throw new Error();
      if (recovery) {
        if (recoveryAuth.current !== recovery) return;
        setCanReset(true);
        setMessage("Link verificado. Escolha sua nova senha.");
      } else if (finishInvitationAuth("signup")) {
        window.location.replace(invitationPath);
      } else {
        setMessage("E-mail confirmado. Você pode acessar seu perfil.");
      }
    } catch {
      recoveryAuth.current = null;
      void recovery?.dispose();
      setMessage(invalidLink);
    } finally {
      setAction(null);
      setBusy(false);
    }
  }

  async function updatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const auth = recoveryAuth.current;
    if (!auth || busy) return;
    const values = new FormData(event.currentTarget);
    const password = String(values.get("password") || "");
    if (password.length < minimumPasswordLength) {
      setMessage(`Use pelo menos ${minimumPasswordLength} caracteres.`);
      return;
    }
    if (password !== values.get("confirm")) {
      setMessage("As senhas precisam ser iguais.");
      return;
    }

    setBusy(true);
    try {
      const { error } = await auth.updateUser({ password });
      if (error) throw error;
      recoveryAuth.current = null;
      setCanReset(false);
      try {
        const { error: logoutError } = await auth.signOut();
        if (logoutError) throw logoutError;
        setMessage("Senha atualizada. Entre novamente com a nova senha.");
      } catch {
        setMessage("Senha atualizada. O Supabase não confirmou o encerramento das sessões. Entre novamente com a nova senha.");
      } finally {
        void auth.dispose();
      }
    } catch {
      setMessage("Não foi possível atualizar a senha. Confira os requisitos e tente novamente. Se o link expirou, solicite outro.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card auth-card">
      <h1>Confirmar acesso</h1>
      <p role="status">{message}</p>
      {action && (
        <button type="button" disabled={busy} onClick={verifyEmailAction}>
          {action === "signup" ? "Confirmar meu e-mail" : "Validar link de recuperação"}
        </button>
      )}
      {canReset && (
        <form className="stack" onSubmit={updatePassword} aria-busy={busy}>
          <p>Use pelo menos {minimumPasswordLength} caracteres.</p>
          <label>
            Nova senha
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={minimumPasswordLength}
              maxLength={128}
              required
              disabled={busy}
            />
          </label>
          <label>
            Confirmar nova senha
            <input
              name="confirm"
              type="password"
              autoComplete="new-password"
              minLength={minimumPasswordLength}
              maxLength={128}
              required
              disabled={busy}
            />
          </label>
          <button disabled={busy}>
            {busy ? "Atualizando…" : "Salvar nova senha"}
          </button>
        </form>
      )}
      <p>
        <Link href="/conta/perfil/">Abrir perfil real</Link> ·{" "}
        <Link href="/conta/entrar/">Entrar ou criar conta</Link> ·{" "}
        <Link href="/conta/recuperar/">Solicitar recuperação</Link>
      </p>
    </section>
  );
}
