# Autenticação com Supabase

O Caffeine Hunters usa Supabase Auth para autenticação, PostgreSQL/RLS para acesso a perfis e grupos e exportação estática do Next.js no Cloudflare Pages. O SMTP transacional de autenticação usa Resend.

## Arquitetura e fronteira de segurança

O HTML/JS de todas as páginas é público. `/conta/perfil/` é uma casca estática sem dados pessoais no build: o componente `RequireAuth` impede renderização e consultas antes de verificar o usuário com `auth.getUser()`. Isso é controle de experiência; a autorização efetiva é feita pelo Supabase Auth e pelo PostgreSQL/RLS, inclusive quando alguém ignora a interface e usa REST diretamente. Não há necessidade de SSR, cookies de servidor, middleware ou Pages Functions para esse escopo.

O SDK oficial `@supabase/supabase-js` usa PKCE, persistência e renovação automática para as sessões de conta. O SDK usa armazenamento do navegador: scripts executados na mesma origem podem acessá-lo, portanto evitar scripts de terceiros e tratar XSS como risco de sessão. Nenhum service worker/cache offline foi adicionado. O provider alimenta o cabeçalho de conta compartilhado. Os dados de demonstração vêm de fixtures públicas.

`supabase/migrations/202611100001_profiles.sql` cria `profiles.id → auth.users.id`, nome de exibição (0–80 caracteres) e data de criação. Um trigger restrito cria um perfil vazio por usuário; usuários existentes recebem perfil no backfill. Não copia e-mail, foto ou metadados não confiáveis. RLS é habilitada e forçada: somente `authenticated` pode ler o próprio perfil e atualizar seu `display_name`. Sem insert/delete pelo cliente, sem update de id/data e sem acesso anônimo. Nenhum papel administrativo é derivado de metadados. A migração é transacional e deve ser aplicada uma única vez, em ordem, pelo responsável do banco.

Rotas futuras com dados privados devem usar `RequireAuth` e módulos próprios com RLS específica; a guarda não concede autorização de grupo. Não adicionar dados privados a Server Components pré-renderizados, HTML, payloads RSC, arquivos públicos ou caches. Na demonstração, grupos, ciclos, avaliações e rankings continuam fictícios. A evolução de grupos reais fica em `/conta/grupos/`, conforme [GROUPS.md](GROUPS.md). A criação de grupos usa RPC transacional no PostgreSQL. Jobs, segredos e outras operações futuras demandam desenho de backend próprio antes da implementação.

Evolução posterior: `/conta/grupos/` usa o mesmo provider para [grupos reais](GROUPS.md). A demonstração continua separada; a criação agora usa RPC transacional com RLS, sem runtime adicional.

## Rotas

| Rota | Função |
| --- | --- |
| `/`, `/grupos/`, `/ciclos/*`, `/avaliacoes/*`, `/perfil/` | Demonstração pública existente, dados sintéticos, sem persistência |
| `/conta/entrar/` | Google ou e-mail/senha; cadastro com confirmação obrigatória |
| `/conta/recuperar/` | Solicitação de recuperação com mensagem sem enumeração de contas |
| `/conta/callback/` | Retorno PKCE do Google e página intermediária de confirmação e recuperação |
| `/conta/convite/` | Retomada e aceite explícito de convite privado |
| `/conta/perfil/` | Perfil real, edição do nome e logout; consulta somente após validar sessão |

### Confirmação e recuperação por e-mail

O callback anterior chamava `verifyOtp` ao montar a página. Um scanner com JavaScript podia consumir um token enviado nesse formato. Se o e-mail usava `ConfirmationURL`, o primeiro GET ao próprio Supabase também podia consumi-lo. A entrega registrada no Resend, a quarentena no Defender e a conta já confirmada são compatíveis com a hipótese de acesso automatizado. A autoria do consumo segue sem confirmação nos logs.

Os templates apontam diretamente para `/conta/callback/` e carregam `TokenHash` no fragmento. Ao abrir a página, o aplicativo remove o fragmento da URL e mantém o token em memória. **Confirmar meu e-mail** envia `verifyOtp` com `type: "signup"`. O Supabase valida e consome o token, estabelece a sessão de conta e permite ir ao perfil. Um [convite pendente](INVITATIONS.md) no mesmo navegador e origem é retomado após o clique. Em outro dispositivo ou com armazenamento bloqueado, reabra o convite original após confirmar e entrar.

Na recuperação, **Validar link de recuperação** chama `verifyOtp` com `type: "recovery"`. Só a sessão retornada habilita o formulário de redefinição. Ela fica em memória em um cliente separado do SDK, com renovação automática desativada e independente de qualquer conta já aberta no navegador. Recarregar ou sair da página após verificar exige outro link. Após atualizar a senha, o aplicativo pede ao Supabase o encerramento global das sessões da conta recuperada e orienta novo login. Um JWT emitido pode continuar válido até expirar.

O SDK envia o token no corpo do POST ao Supabase. O fragmento fica fora da requisição HTTP ao Pages e do cabeçalho `Referer`. A página usa `no-referrer` via metadado e via cabeçalho no Pages. Links antigos com `token_hash` na query continuam funcionando com ação explícita. A primeira requisição desses links pode colocar a query nos logs do host, antes de o callback limpar a URL. Trate o hash como credencial de uso único. Reescritores de links, extensões e scripts com acesso à página podem ler o link. Um agente que simule a ação no botão ainda pode consumir o token.

O Google conserva o retorno PKCE no mesmo navegador e origem. O callback usa destinos internos fixos e mensagens em português para tokens inválidos, expirados ou já utilizados. Se o e-mail já foi confirmado, entre normalmente. Se a confirmação ainda estiver pendente, repita a solicitação de cadastro respeitando os limites de envio. Para recuperação, solicite outro link. E-mails antigos de recuperação que já passaram por `ConfirmationURL` e chegam como código PKCE de recuperação exigem uma nova mensagem no formato atualizado.

O cabeçalho usa o nome de exibição do perfil, o avatar Google quando disponível e a inicial como alternativa. Ações de perfil e saída acompanham a conta atual. Sessões são verificadas ao abrir a aplicação e em eventos do SDK; login/renovação/logout sincronizam a interface. Falha de validação fecha o acesso visual ao perfil. Logout usa o escopo global padrão do SDK, revogando refresh tokens; um access token já emitido pode continuar válido até sua expiração. RLS continua aplicável. Escolher validade curta adequada do JWT no painel, sem prometer revogação instantânea de tokens emitidos.

## Configuração manual pelo responsável

1. Criar/usar um projeto **Supabase Free de propriedade do responsável**, sem upgrade, faturamento, add-ons ou recursos pagos. Caso o painel exija contratação, parar. Aplicar a migração em ambiente de teste primeiro, pelo SQL Editor ou ferramenta de migrações do responsável. Para produção, siga o fluxo de [migrações Supabase](SUPABASE_MIGRATIONS.md), incluindo a reconciliação de perfis. Mantenha as credenciais de implantação no environment protegido do GitHub.
2. Em Auth, habilitar e-mail/senha e **Confirm email**; manter usuários anônimos e vinculação manual de identidades desabilitados. Configurar **Minimum password length** em **8** nas configurações do provedor Email ou de segurança do Auth, conforme a versão do painel. O mínimo cobre cadastro comum, cadastro por convite e redefinição. O perfil ainda não oferece alteração de senha. Preserve as demais exigências de senha, proteção contra senhas vazadas quando habilitada, alterações seguras de senha/e-mail, limites e expiração de OTP/JWT.
3. Definir **Site URL** como a origem HTTPS canônica, sem caminho ou barra final. Para validar os templates fora de produção, use um projeto Supabase separado e configure a origem exata do ambiente de teste. Adicionar à lista Redirect URLs os endereços exatos terminados em `/conta/callback/`: localhost de desenvolvimento, produção e somente previews explicitamente confiáveis. Exemplo local: `http://localhost:3000/conta/callback/`. Não liberar wildcard amplo `*.pages.dev` nem permitir previews não confiáveis no projeto de produção. As URLs de exemplos não são URLs de deploy existentes.
4. No Google Cloud do responsável, configurar consentimento OAuth e um cliente Web, com origens autorizadas apropriadas. Usar somente `openid email profile`. Adicionar **como redirect URI do Google** o callback mostrado pelo Supabase: `https://<project-ref>.supabase.co/auth/v1/callback` (não a página da aplicação). Inserir Client ID/Client Secret somente no painel Supabase, habilitar Google, manter verificações de e-mail do provedor. Em modo de teste do consentimento, cadastrar testadores autorizados; revisar requisitos Google antes de publicar. Não ativar APIs pagas ou billing.
5. Em Auth → Email Templates, copie o assunto e o HTML da tabela para o template correspondente. Preserve `{{ .SiteURL }}` e `{{ .TokenHash }}`. O link aponta para a aplicação. A variável `ConfirmationURL` aponta para um endpoint que pode consumir o token no primeiro GET.

   | Template do Supabase | Assunto | Corpo HTML |
   | --- | --- | --- |
   | Confirm signup | Confirme seu e-mail no Caffeine Hunters | [confirm-signup.html](../supabase/templates/confirm-signup.html) |
   | Reset password | Redefina sua senha no Caffeine Hunters | [reset-password.html](../supabase/templates/reset-password.html) |

6. Copiar `.env.example` para `.env.local` para execução local. Preencher apenas `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (chave publishable; anon legada é compatível). Essas variáveis são públicas, incorporadas no build. O build rejeita configuração parcial e chaves que não sejam publishable ou JWT com papel anon, antes de gerar o bundle. Nunca usar `service_role`, `sb_secret_...`, senha PostgreSQL, Client Secret Google ou chave administrativa. Nenhuma conexão direta PostgreSQL vai para o cliente.
7. Após aprovação humana para configuração de produção, o responsável poderá definir essas duas variáveis no build do Pages e reconstruir. Sem elas, a demonstração funciona e os formulários reais ficam indisponíveis. O build continua `npm run build:static`, diretório `out`, sem runtime adicional. Não fazer esses passos automaticamente. Previews devem preferir projeto de teste separado, dentro da cota gratuita, e não compartilhar sessões com produção.

Os [convites de grupos](INVITATIONS.md) usam os mesmos callbacks e provedores. O cadastro por e-mail/senha para usuários externos exige SMTP do Auth, mesmo quando a entrega dos convites estiver disponível.

## Identidades e duplicatas

Não há tabela paralela de contas, busca pública por e-mail, fusão por nome ou chamadas a `linkIdentity`. A unicidade é gerida pelo Supabase Auth; o perfil usa somente o UUID de `auth.users`. Cadastro repetido usa a resposta ofuscada do serviço, com orientação genérica para entrar/recuperar senha.

O Supabase faz vinculação automática para o mesmo e-mail com verificações do serviço e proteção contra identidades não confirmadas (documentação oficial abaixo). Não se deve desativar confirmação para contornar esse fluxo. E-mails diferentes permanecem contas diferentes: não há como concluir que pertencem à mesma pessoa com segurança. Validar manualmente ambos os sentidos Google → e-mail e e-mail confirmado → Google e tentativa com e-mail não confirmado, assegurando que nenhuma identidade não verificada dê acesso a conta alheia. Se o comportamento do projeto/provedor divergir dessas garantias, bloquear ativação e revisar a solução antes de liberar. Apple e Microsoft constam somente no registro de provedores, ambos `false`; sua ativação e eventuais custos/requisitos exigem revisão própria.

## Plano gratuito e limitação de entrega de e-mails

O projeto usa SMTP personalizado do Resend. Confira se **click tracking** e **open tracking** estão desativados para o domínio remetente, evitando reescrita de links e pixels externos. Os templates usam a identidade visual do aplicativo com um único link de ação. O SMTP padrão do Supabase, caso seja usado em teste, restringe destinatários à equipe do projeto e tem limites próprios. [SMTP do Supabase](https://supabase.com/docs/guides/auth/auth-smtp) · [Rastreamento de cliques do Resend](https://resend.com/docs/dashboard/domains/click-tracking)

Na consulta oficial de 10/11/2026: Free inclui 50.000 usuários ativos/mês, PostgreSQL de 500 MB e 5 GB de egress; até dois projetos ativos, com pausa após uma semana de inatividade. Storage não é usado. Confirmar limites vigentes no painel; cotas não são promessa de disponibilidade ilimitada. Ao atingir limites, interromper/reduzir uso ou aguardar renovação; nenhum upgrade está autorizado. Não há garantias de produção ou backups gerenciados presumidas. Pages Free e sua configuração existente são preservados.

## Validação reproduzível

```sh
npm ci
npm run lint
npm run typecheck
npm run build
npm test
npm run build:static
npm run test:static
npm run test:rls
```

`test:rls` requer Docker local e baixa a imagem oficial PostgreSQL 17 Alpine. Usa container descartável sem rede ou portas publicadas, sem dados/credenciais reais e remove o container ao concluir. Executa a migração e os testes SQL de acesso anônimo, dois usuários, leitura/escrita cruzada, ausência de identidade, insert/delete, mudança de id e limite de nome. É PostgreSQL real; os contratos mínimos de `auth.users`/`auth.uid()` são fixtures, portanto isso não comprova configuração de Auth/JWT/PostgREST de um Supabase real. Para testar no Supabase local completo, aplicar a migração e executar `supabase/tests/profiles.sql` com `ON_ERROR_STOP=1` somente em banco descartável, nunca em produção.

Para exercitar contratos do SDK e da interface sem um projeto externo, reconstruir com variáveis sintéticas e executar os testes com a flag abaixo (a CI usa somente esses valores):

```sh
export NEXT_PUBLIC_SUPABASE_URL=https://auth.example.test
export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic_test
export AUTH_TEST_CONFIGURED=1
npm run build
npm test
npm run build:static
npm run test:static
```

Playwright intercepta esse domínio com fixtures sintéticas. A suíte testa abertura sem consumo, clique explícito, links rejeitados, isolamento da sessão de recuperação, o limite de 8 caracteres, login e logout, retorno PKCE do Google e retomada dos convites, além da acessibilidade e responsividade. **Não comprova OAuth real nem entrega de e-mails.** Sem variáveis, os testes de contrato são pulados explicitamente; testes de páginas, ausência de sessão e demonstração continuam executados. Para testar o modo sem configuração, remover as três variáveis e reconstruir.

## Publicação e rollback

1. Publique a exportação de teste no Pages com as duas variáveis públicas do Supabase de teste. Use `npm run build:static` e diretório de saída `out`. Valide os templates, o mínimo de senha e a preservação do fragmento pelo SMTP.
2. Registre em local restrito os assuntos e templates em produção, o mínimo de senha, a Site URL e o deploy anterior do Pages. Confirme que a origem canônica serve `/conta/callback/` por HTTPS com a barra final.
3. Após revisão e merge humano, publique primeiro o aplicativo no Pages. Confirme a rota, Google e convites. O callback aceita os e-mails já enviados com `TokenHash` na query. Esta publicação usa somente a exportação estática.
4. Ajuste o mínimo do provedor Email para 8 e salve os dois templates no Supabase. Confirme antes que o SMTP preserva o link direto. Execute o roteiro abaixo com contas autorizadas. Durante a janela entre o deploy e a configuração, o servidor ainda pode exigir o mínimo anterior.
5. Para reverter apenas os e-mails, restaure os assuntos e templates guardados e mantenha o deploy atualizado. Para reverter também o aplicativo, restaure os templates **antes** de restaurar o deploy anterior. Alinhe o mínimo do Supabase ao valor registrado se reverter também a política. Senhas já criadas continuam válidas. Após reverter o aplicativo, oriente os destinatários de links com fragmento a solicitar uma nova mensagem e valide o formato restaurado.

### Roteiro de testes manuais em produção

- Cadastre uma conta de teste com senha de 8 caracteres que atenda às demais exigências. Confira que 7 caracteres são recusados. Antes de confirmar, teste o login e confira no Supabase que a conta segue pendente após abrir o link sem clicar. Clique, confirme e entre. Reabra o link original e confira a mensagem de reutilização.
- Solicite recuperação e abra o link, inclusive em outro navegador, sem clicar. Confira que a senha antiga continua funcionando e que o formulário ainda está oculto. Clique, teste senha curta e confirmação divergente e salve com 8 caracteres. Confirme que a senha antiga falha, que a nova funciona e que sessões antigas precisam autenticar novamente na renovação ou expiração. Reabra o link para conferir a mensagem de reutilização.
- Teste links expirados em contas autorizadas. Confira se a URL é limpa e se a primeira requisição ao Pages chega sem o token. Confira `Referrer-Policy: no-referrer` no Pages e o link entregue sem redirecionador do remetente. Mantenha tokens fora de capturas, tickets e PRs.
- Teste Google com consentimento e cancelamento. Teste convites para uma conta existente e uma nova, incluindo retorno pelo Google e confirmação por e-mail em outra aba. Confira que o ingresso exige **Aceitar convite** e que um endereço divergente não consegue ingressar.
- Confira os dois e-mails em desktop e celular e em uma caixa de teste Microsoft 365 autorizada. Registre entrega, quarentena e horários de abertura e consumo no Supabase para investigar o incidente.

## Resultados históricos da fundação de Auth

- `npm ci` e instalação do SDK concluídos; cache temporário em `/tmp` porque o cache padrão do ambiente não era gravável.
- `npm run lint`, `npm run typecheck`, `npm run build` e `npm run build:static`: aprovados, incluindo novo build normal e exportação com os ajustes finais.
- `npm test -- --workers=2`: 62 testes aprovados na primeira suíte completa. Após ampliar cobertura de confirmação/PKCE, `npm test -- tests/auth.spec.ts --workers=2`: 24 aprovados.
- `npm run test:static -- --workers=2`: **66 aprovados** no código final, em Chromium desktop/móvel, com variáveis sintéticas e interceptação HTTP.
- Build estático sem variáveis: aprovado. Testes da área de conta nesse modo: 10 aprovados, 14 testes de contrato pulados explicitamente por ausência de configuração. Os 8 testes existentes da página pública também passaram contra essa exportação sem configuração.
- `npm run test:rls`: aprovado em PostgreSQL 17 real descartável, com contratos de Auth simulados, incluindo proteção de id/data e nomes excessivos.
- Verificação da configuração: segredo moderno e JWT `service_role` sintéticos rejeitados; configuração parcial rejeitada, ausência de configuração e JWT anon sintético aceitos.
- Inspeção visual da tela móvel e `git diff --check`: aprovados. `docs/BUSINESS_RULES.md` preservado sem alterações.

Esses resultados não comprovam OAuth, e-mail, JWT/PostgREST remoto nem publicação no Pages. A lista de validação real acima permanece pendente. Nenhum teste simulado deve ser descrito como validação real do Google.

## Correção da CI do PR #6 — 12/11/2026

A execução [CI #8](https://github.com/diegomagnos/caffeine-hunters/actions/runs/42878667839) terminou com 63 testes aprovados e uma falha em mobile: após clicar em Enviar recuperação, o status permaneceu vazio. O build estático foi pulado porque a suíte normal falhou. O trace foi citado no log, mas não houve upload de artefatos nessa execução; a investigação usou os logs e reprodução local controlada.

A sequência original clicava em Esqueci minha senha e imediatamente preenchia um locator E-mail, presente tanto no cadastro quanto na recuperação. Um clique no Link não garante que a transição do App Router já terminou. Ao reter a resposta de navegação no Chromium mobile, foi possível reproduzir: o preenchimento ainda ocorre com o título Criar conta; depois da transição, o e-mail da recuperação está vazio, `validity.valueMissing` é verdadeiro, nenhuma requisição `/auth/v1/recover` é enviada e o status fica vazio. É uma corrida de sincronização do teste; a validação nativa do formulário e o SDK não devem ser contornados.

O teste agora controla a navegação por uma promessa, confirma que a tela anterior ainda está presente, libera a resposta e aguarda tanto a URL quanto o título Recuperar senha antes de preencher. Confere o valor do campo e a requisição POST real do SDK contra a fixture, incluindo e-mail sintético e callback. A resposta simulada `{}` permanece igual e é retida por outra promessa para verificar o botão desabilitado e `aria-busy` durante o envio. Após liberá-la, exige a mensagem genérica completa e a saída do estado de carregamento. Não há sleeps, aumento de timeout, retries adicionais, remoção de testes ou relaxamento de verificações de segurança.

Validação desta correção, com as mesmas variáveis sintéticas da CI e Chromium local:

- Cenário corrigido com `--repeat-each=10 --workers=2`: **20 aprovados**, dez por projeto desktop/mobile, sem retries.
- `npm run check`: lint, typecheck, build normal e **64 testes aprovados**.
- `npm run check:static`: exportação estática e **66 testes aprovados**.
- `npm run test:rls`: aprovado em PostgreSQL 17 descartável; os contratos de Auth permanecem simulados conforme descrito acima.
- `git diff --check`: aprovado. As confirmações remotas de Actions e Pages são registradas no próprio PR para o SHA publicado.

Código de produção, dependências, políticas RLS, arquitetura e as 21 decisões não foram alterados. As respostas simuladas continuam sem comprovar OAuth real ou entrega de e-mails. A alteração permanece na branch `feat/supabase-auth-foundation`, sem merge ou mudanças na configuração do Cloudflare.

## Referências oficiais

Consultadas em 10/11/2026: [Identity linking](https://supabase.com/docs/guides/auth/auth-identity-linking), [templates](https://supabase.com/docs/guides/auth/auth-email-templates), [SMTP e restrições](https://supabase.com/docs/guides/auth/auth-smtp), [Free e cotas](https://supabase.com/pricing), [Google](https://supabase.com/docs/guides/auth/social-login/auth-google), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security).

[verifyOtp](https://supabase.com/docs/reference/javascript/auth-verifyotp) · [Segurança de senhas](https://supabase.com/docs/guides/auth/password-security) · [Cabeçalhos no Cloudflare Pages](https://developers.cloudflare.com/pages/configuration/headers/)
