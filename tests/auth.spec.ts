import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const configured = process.env.AUTH_TEST_CONFIGURED === "1";
const user = {
  id: "11111111-1111-4111-8111-111111111111",
  aud: "authenticated",
  role: "authenticated",
  email: "teste@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-10T00:00:00Z",
};
const session = {
  access_token: "synthetic-test-token",
  refresh_token: "synthetic-refresh",
  token_type: "bearer",
  expires_in: 3600,
  user,
};
async function mockAuth(page: Page) {
  await page.route("https://auth.example.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/user")) return route.fulfill({ json: user });
    if (path.endsWith("/profiles"))
      return route.fulfill({
        json:
          route.request().method() === "PATCH"
            ? { id: user.id }
            : { display_name: "Pessoa teste" },
      });
    if (path.endsWith("/logout")) return route.fulfill({ status: 204 });
    if (path.endsWith("/recover") || path.endsWith("/signup"))
      return route.fulfill({ json: {} });
    return route.fulfill({ json: session });
  });
}

for (const path of ["entrar", "recuperar", "perfil", "callback"]) {
  test(`conta estática acessível e responsiva: ${path}`, async ({ page }) => {
    if (configured) await mockAuth(page);
    await page.goto(`/conta/${path}/`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        (
          await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
            .analyze()
        ).violations,
      ).toEqual([]);
    }
  });
}
test("perfil sem sessão não consulta dados privados", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/rest/v1/")) reads.push(req.url());
  });
  await page.goto("/conta/perfil/");
  await expect(page.getByRole("button", { name: "Salvar perfil" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("status")).toContainText(
    configured ? "Entre" : "não configurada",
  );
  expect(reads).toEqual([]);
});

test.describe("contratos do SDK com respostas simuladas (não validam OAuth real)", () => {
  test.skip(
    !configured,
    "Requer build com variáveis sintéticas descritas em AUTH.md",
  );
  test.beforeEach(async ({ page }) => {
    await mockAuth(page);
  });
  test("login, carregamento, perfil, atualização e logout", async ({
    page,
  }) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/auth/v1/token?grant_type=password", async (route) => {
      await pending;
      await route.fulfill({ json: session });
    });
    await page.goto("/conta/entrar/");
    await page.getByLabel("E-mail", { exact: true }).fill("teste@example.test");
    await page
      .getByLabel("Senha", { exact: true })
      .fill("synthetic-password-123");
    await page.getByRole("button", { name: "Entrar com e-mail" }).click();
    await expect(page.getByRole("button", { name: "Aguarde…" })).toBeDisabled();
    release();
    await expect(page).toHaveURL(/\/conta\/perfil\//);
    await expect(page.getByLabel("Nome de exibição")).toHaveValue(
      "Pessoa teste",
    );
    await page.getByLabel("Nome de exibição").fill("Novo nome");
    await page.getByRole("button", { name: "Salvar perfil" }).click();
    await expect(page.getByRole("status")).toHaveText("Perfil salvo.");
    await page.getByRole("button", { name: "Sair da conta" }).click();
    await expect(page.getByLabel("Nome de exibição")).toHaveCount(0);
  });
  test("cadastro e recuperação retornam mensagens sem enumerar contas", async ({
    page,
  }) => {
    // Manter o cadastro visível até liberar a navegação reproduz a corrida da CI.
    let releaseNavigation!: () => void;
    const recoveryNavigation = new Promise<void>((resolve) => {
      releaseNavigation = resolve;
    });
    await page.route(
      "http://127.0.0.1:3000/conta/recuperar/**",
      async (route) => {
        await recoveryNavigation;
        await route.continue();
      },
    );
    let releaseRecovery!: () => void;
    const recoveryResponse = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    await page.route(
      "https://auth.example.test/auth/v1/recover**",
      async (route) => {
        await recoveryResponse;
        await route.fulfill({ json: {} });
      },
    );
    const signups: unknown[] = [];
    await page.route("**/auth/v1/signup**", (route) => {
      signups.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    });
    await page.goto("/conta/entrar/");
    await page.getByRole("button", { name: "Criar conta com e-mail" }).click();
    await page.getByLabel("E-mail", { exact: true }).fill("teste@example.test");
    const password = page.getByLabel("Senha", { exact: true });
    const signup = page.getByRole("button", { name: "Cadastrar", exact: true });
    await expect(password).toHaveAttribute("minlength", "8");
    await password.fill("Test123");
    await signup.click();
    expect(await password.evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
    expect(signups).toEqual([]);
    await password.fill("Test123!");
    await signup.click();
    await expect(page.getByRole("status")).toContainText("Confira seu e-mail");
    expect(signups).toEqual([expect.objectContaining({ password: "Test123!" })]);
    await page.getByRole("link", { name: "Esqueci minha senha" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Criar conta", exact: true }),
    ).toBeVisible();
    releaseNavigation();
    // O cadastro também tem E-mail: aguardar a nova rota e seu formulário
    // antes de preencher evita escrever no campo da página que está saindo.
    await expect(page).toHaveURL("/conta/recuperar/");
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Recuperar senha",
        exact: true,
      }),
    ).toBeVisible();
    const email = page.getByLabel("E-mail", { exact: true });
    await email.fill("teste@example.test");
    await expect(email).toHaveValue("teste@example.test");
    const requestPromise = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.origin === "https://auth.example.test" &&
        url.pathname === "/auth/v1/recover" &&
        request.method() === "POST"
      );
    });
    await page.getByRole("button", { name: "Enviar recuperação" }).click();
    const request = await requestPromise;
    expect(request.postDataJSON()).toMatchObject({
      email: "teste@example.test",
    });
    expect(new URL(request.url()).searchParams.get("redirect_to")).toBe(
      "http://127.0.0.1:3000/conta/callback/",
    );
    await expect(page.getByRole("button", { name: "Aguarde…" })).toBeDisabled();
    await expect(page.locator("form")).toHaveAttribute("aria-busy", "true");
    releaseRecovery();
    await expect(page.getByRole("status")).toHaveText(
      "Se o endereço puder receber a mensagem, enviaremos um link de recuperação. Confira também o spam.",
    );
    await expect(
      page.getByRole("button", { name: "Enviar recuperação" }),
    ).toBeEnabled();
    await expect(page.locator("form")).toHaveAttribute("aria-busy", "false");
  });
  test("erros de credenciais e callback inválido não liberam perfil", async ({
    page,
  }) => {
    await page.route("**/auth/v1/token?grant_type=password", (route) =>
      route.fulfill({
        status: 400,
        json: {
          error_code: "invalid_credentials",
          msg: "Invalid login credentials",
        },
      }),
    );
    await page.goto("/conta/entrar/");
    await page.getByLabel("E-mail", { exact: true }).fill("teste@example.test");
    await page.getByLabel("Senha", { exact: true }).fill("invalid");
    await page.getByRole("button", { name: "Entrar com e-mail" }).click();
    await expect(page.getByRole("status")).toContainText("Não foi possível");
    await page.goto(
      "/conta/callback/?error=access_denied&next=https://evil.example",
    );
    await expect(page.getByRole("status")).toContainText("Link inválido");
    await expect(page).toHaveURL(/\/conta\/callback\/$/);
    await expect(page.getByLabel("Nova senha", { exact: true })).toHaveCount(0);
  });
  test("confirmação só verifica o token após o clique e aceita links antigos", async ({ page }) => {
    const verifications: unknown[] = [];
    await page.route("**/auth/v1/verify", (route) => {
      verifications.push(route.request().postDataJSON());
      return route.fulfill({ json: session });
    });

    // A primeira visita simula a abertura do mesmo link por um scanner.
    const link = "/conta/callback/?token_hash=synthetic-confirmation&type=signup";
    const confirm = page.getByRole("button", { name: "Confirmar meu e-mail" });
    await page.goto(link);
    await expect(confirm).toBeEnabled();
    await expect(page).toHaveURL("/conta/callback/");
    expect(verifications).toEqual([]);
    await page.goto(link);
    await confirm.click();
    await expect(page.getByRole("status")).toContainText("E-mail confirmado");
    expect(verifications).toEqual([
      expect.objectContaining({ token_hash: "synthetic-confirmation", type: "signup" }),
    ]);
    await expect(page.getByRole("link", { name: "Abrir perfil real" })).toBeVisible();
    await expect(page.getByLabel("Nova senha", { exact: true })).toHaveCount(0);
  });

  test("recuperação exige clique, usa sessão isolada e aceita oito caracteres", async ({ page }) => {
    const verifications: unknown[] = [];
    const updates: unknown[] = [];
    const requests: string[] = [];
    const recoverySession = { ...session, access_token: "synthetic-recovery-session" };
    page.on("request", (request) => requests.push(request.url()));
    await page.route("**/auth/v1/verify", (route) => {
      verifications.push(route.request().postDataJSON());
      return route.fulfill({ json: recoverySession });
    });
    await page.route("**/auth/v1/user", (route) => {
      if (route.request().method() !== "PUT") return route.fulfill({ json: user });
      expect(route.request().headers().authorization).toBe("Bearer synthetic-recovery-session");
      updates.push(route.request().postDataJSON());
      return route.fulfill({ json: user });
    });
    await page.route("**/auth/v1/logout?scope=global", (route) => {
      expect(route.request().headers().authorization).toBe("Bearer synthetic-recovery-session");
      return route.fulfill({ status: 204 });
    });

    // Começar com uma sessão comum não deve habilitar a troca de senha.
    await page.addInitScript((existing) => {
      localStorage.setItem("sb-auth-auth-token", JSON.stringify(existing));
    }, { ...session, expires_at: Math.floor(Date.now() / 1000) + 3600 });

    await page.goto("/conta/callback/#token_hash=synthetic-reset&type=recovery");
    const validateLink = page.getByRole("button", { name: "Validar link de recuperação" });
    const password = page.getByLabel("Nova senha", { exact: true });
    await expect(validateLink).toBeEnabled();
    await expect(page).toHaveURL("/conta/callback/");
    await expect(password).toHaveCount(0);
    expect(verifications).toEqual([]);
    expect(requests.filter((url) => url.includes("synthetic-reset"))).toEqual([]);
    await validateLink.click();
    await expect(password).toBeVisible();
    expect(verifications).toEqual([
      expect.objectContaining({ token_hash: "synthetic-reset", type: "recovery" }),
    ]);
    const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(storage).toContain("synthetic-test-token");
    expect(storage).not.toContain("synthetic-recovery-session");
    expect(storage).not.toContain("synthetic-reset");

    const confirm = page.getByLabel("Confirmar nova senha");
    const save = page.getByRole("button", { name: "Salvar nova senha" });
    await expect(password).toHaveAttribute("minlength", "8");
    await expect(confirm).toHaveAttribute("minlength", "8");
    await password.fill("Test123");
    await confirm.fill("Test123");
    await save.click();
    expect(await password.evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
    expect(updates).toEqual([]);
    await password.fill("Test123!");
    await confirm.fill("Test123?");
    await save.click();
    await expect(page.getByRole("status")).toHaveText("As senhas precisam ser iguais.");
    expect(updates).toEqual([]);
    await confirm.fill("Test123!");
    await save.click();
    await expect(page.getByRole("status")).toHaveText("Senha atualizada. Entre novamente com a nova senha.");
    expect(updates).toEqual([expect.objectContaining({ password: "Test123!" })]);
    await expect(password).toHaveCount(0);
  });

  for (const type of ["signup", "recovery"]) {
    test(`links de ${type} inválidos, expirados e usados não liberam acesso`, async ({ page }) => {
      let consumed = false;
      await page.route("**/auth/v1/verify", (route) => {
        const { token_hash, type: requestedType } = route.request().postDataJSON();
        expect(requestedType).toBe(type);
        if (token_hash === "one-time" && !consumed) {
          consumed = true;
          return route.fulfill({ json: session });
        }
        return route.fulfill({
          status: 403,
          json: { error_code: "otp_expired", msg: "Raw Supabase error" },
        });
      });

      const button = page.getByRole("button", {
        name: type === "signup" ? "Confirmar meu e-mail" : "Validar link de recuperação",
      });
      await page.goto(`/conta/callback/#token_hash=one-time&type=${type}`);
      await button.click();
      await expect(page.getByRole("status")).toContainText(
        type === "signup" ? "E-mail confirmado" : "Link verificado",
      );
      for (const token of ["invalid", "expired", "one-time"]) {
        await page.goto(`/conta/callback/#token_hash=${token}&type=${type}`);
        await button.click();
        await expect(page.getByRole("status")).toContainText("Link inválido, expirado ou já utilizado");
        await expect(page.getByLabel("Nova senha", { exact: true })).toHaveCount(0);
      }
    });
  }
  test("sessão rejeitada pelo servidor não consulta perfil", async ({
    page,
  }) => {
    await page.addInitScript(
      ({ session }) => {
        // Fixture sintética no formato do SDK; a aplicação nunca escreve tokens diretamente.
        localStorage.setItem(
          "sb-auth-auth-token",
          JSON.stringify({
            ...session,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
          }),
        );
      },
      { session },
    );
    await page.route("**/auth/v1/user", (route) =>
      route.fulfill({ status: 401, json: { msg: "JWT expired" } }),
    );
    const reads: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/rest/v1/")) reads.push(r.url());
    });
    await page.goto("/conta/perfil/");
    await expect(page.getByRole("status")).toContainText(
      "Sessão ausente ou expirada",
    );
    expect(reads).toEqual([]);
  });
  test("troca PKCE com identificador de fluxo usa o SDK", async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "sb-auth-auth-token-flow-11111111111111111111111111111111-code-verifier",
        JSON.stringify("synthetic-verifier"),
      ),
    );
    await page.goto(
      "/conta/callback/?code=synthetic-code&sb_flow_id=11111111111111111111111111111111",
    );
    await expect(page.getByRole("status")).toContainText(
      "Autenticação concluída",
    );
  });
  test("recuperação PKCE legada orienta a pedir um novo link", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "sb-auth-auth-token-flow-11111111111111111111111111111111-code-verifier",
        JSON.stringify("synthetic-verifier/recovery"),
      );
    });
    const logout = page.waitForRequest("**/auth/v1/logout?scope=local");
    await page.goto(
      "/conta/callback/?code=synthetic-code&sb_flow_id=11111111111111111111111111111111",
    );
    await expect(page.getByRole("status")).toContainText("Solicite um novo link de recuperação");
    expect((await logout).method()).toBe("POST");
    await expect(page.getByLabel("Nova senha", { exact: true })).toHaveCount(0);
  });
  test("Google inicia PKCE com callback permitido", async ({ page }) => {
    let destination = "";
    await page.route("**/auth/v1/authorize?**", (route) => {
      destination = route.request().url();
      return route.fulfill({
        contentType: "text/html",
        body: "Provedor simulado",
      });
    });
    await page.goto("/conta/entrar/");
    await page.getByRole("button", { name: "Continuar com Google" }).click();
    await expect.poll(() => destination).toContain("code_challenge=");
    const url = new URL(destination);
    expect(url.searchParams.get("provider")).toBe("google");
    expect(url.searchParams.get("redirect_to")).toBe(
      "http://127.0.0.1:3000/conta/callback/",
    );
  });
});
