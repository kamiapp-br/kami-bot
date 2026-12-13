![Logo](https://kamiapp.com.br/marca/logo-120.webp)

# Kami

![Version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Falanfilho184%2Fkami-bot%2Frefs%2Fheads%2Fmain%2Fpackage.json&query=version&logo=https%3A%2F%2Fkamiapp.com.br%2Fassets%2Fimg%2Flogo.webp&label=version&color=%230082FF)
![License](https://img.shields.io/badge/license-CC%20BY--NC--ND%204.0-blue?color=%230082FF)

**[🌐 Site](https://kamiapp.com.br)** · **[🤖 Convite](https://kamiapp.com.br/convite)** · **[🐛 Issues](https://github.com/alanfilho184/kami-bot/issues)**

## Sobre

### O Kami

O Kami é um sistema de **gerenciamento de fichas de personagens** e **rolagem de dados** para RPG, criado para ajudar jogadores e mestres de RPG a se organizarem durante as sessões. Ele permite a criação de fichas de personagens completamente personalizadas podendo ser utilizado para quase qualquer sistema de regras, além da criação de mensagens personalizadas com dados permitindo a utilização sem a necessidade de um novo comando, somente o clique de um botão é suficiente para jogar um dado.

- **Fichas:** criação e edição com controle total da arquitetura do personagem — seções e atributos com tipagem de dados (texto, número, imagem, lista, barra de progresso).
- **Rolagem:** qualquer combinação de dados (`1d20`, `3d6`, `1d10+5`), operações matemáticas e lógicas, vantagem/desvantagem e comparadores (`>`, `<`).
- **Organização:** comandos para renomear seções/atributos, excluir conteúdo e consultar um painel de `/ajuda` como manual de referência.

### Atualização (versão 5)

O BOT recebeu sua maior atualização: a **versão 5**, completamente reescrita do zero. Ele ficou muito mais **leve** (uso de memória reduzido em ~92%) e mais **estável** que a versão anterior.

- **Nenhuma ficha foi perdida** — tudo foi migrado da versão antiga para a nova.
- **Alguns comandos mudaram de nome e de funcionalidade** — recomendamos a leitura do `/ajuda`, principalmente do `/roll` e dos comandos relacionados a ficha.
- Algumas funcionalidades ainda estão em ajustes e devem ser finalizadas em breve.

### Foco no site

O projeto ganhou um novo foco: o desenvolvimento de novas funcionalidades passa a priorizar **o site**, que não depende de outra plataforma para existir. Muitas funcionalidades — principalmente relacionadas a fichas e campanhas — simplesmente não são viáveis no Discord, onde se trabalha só com comandos de texto e poucos tipos de componentes.

**Isso _não_ significa que o BOT vai parar de existir.** O BOT continua disponível e a integração entre os dois permanece nos planos, para que possam ser usados simultaneamente.

## Multi-idioma

O projeto está disponível em _**PT-BR**_ (idioma padrão) e _**EN-US**_. O idioma pode ser alterado utilizando `/config`.

## Multi-language

The project is available in _**PT-BR**_ (default language) and _**EN-US**_. The language can be changed using `/config`.

## Site

**[https://kamiapp.com.br](https://kamiapp.com.br)**

O site reúne informações, estatísticas e tutoriais relacionados ao Kami, futuramente será onde as maiores funcionalidades relacionadas a fichas e campanhas estarão presente.

O comando `/vincular <código>` conecta a conta do Discord à conta do site. O código é gerado nas configurações do site e a confirmação final acontece no próprio site.

A instância ativa do bot mantém as mensagens IRT sincronizadas com o site via `sheet.updated` e reconciliação periódica. Se uma mensagem não existir mais no Discord (`10008 Unknown Message`), o bot conta a falha em `irt_sheets.sync_failures` e remove o vínculo após 5 falhas consecutivas; um envio bem-sucedido zera o contador.

O bot pode ser instalado em servidores e na conta do usuário. Os comandos globais são registrados com `integration_types: [0, 1]` e `contexts: [0, 1, 2]`; os comandos owner-only continuam restritos ao servidor de teste. A opção `sync` de `/ficha_enviar` só funciona em servidores com o bot instalado: em DM ou em instalação apenas no usuário, a ficha é enviada sem sincronização e o usuário recebe um aviso.

## Failover (kami-dns)

O bot **não** faz failover DNS: quem decide o papel ativo é o agente `kami-dns`. O bot apenas consome o estado publicado e liga presença, status e sincronização de IRT quando `activeApp === INSTANCE_TYPE`.

- **Push de controle** (o agente envia a cada 30s e nas transições, via loopback): `POST /internal/failover-state` com `Authorization: Bearer <KAMI_DNS_CONTROL_TOKEN>` e JSON `{ "jobId": "kami-bot", "hostId": "...", "localRole": "secondary", "dnsTarget": "primary", "activeApp": "secondary", "activeHostId": "...", "isLocalActive": true, "reason": "handback", "stateVersion": "2026-12-13T12:00:00.000Z" }`. A rota só aceita loopback (`403 loopback_only`), rejeita requisições com cabeçalhos de proxy (`403 proxied_request`), exige o token (`401 unauthorized`, ou `503 control_token_not_configured` sem a env) e responde `{ ok, applied, reason, stateVersion }`. `isLocalActive` é ignorado: o bot deriva `activeApp === INSTANCE_TYPE`.
- **Diagnóstico**: `GET /internal/failover-state` (mesmas credenciais) devolve `{ ok, stale, receivedAt, state }`.
- **Saúde pública**: `GET /health` (sem token, `Cache-Control: no-store`) devolve `{ ok, hostId, role, activeApp, isLocalActive, stale, stateVersion, timestamp }`. O `/health/ping` continua público e o `/health/status` continua exigindo `API_TOKEN`.
- **Boot**: em produção o bot consulta `GET <KAMI_DNS_AGENT_STATE_URL>/jobs/<KAMI_DNS_JOB_ID>/state` (3s de timeout, retry a cada 5s até o grace). Sem estado resolvido, o `primary` assume e `secondary`/`backup` ficam passivos. Fora de produção não há boot nem timers.
- **Sem sinal**: se o último push passar de `KAMI_DNS_STATE_STALE_MS`, o `/health` marca `stale: true` e um `ERROR failover.state.stale` é logado uma única vez; o último estado continua valendo (a instância não é desativada). O próximo push limpa o `stale`.

| Variável                   | Obrigatória | Uso                                                                                |
| -------------------------- | ----------- | ---------------------------------------------------------------------------------- |
| `HOST_ID`                  | não         | nome do host no `/health`; quando definido, o push precisa trazer o mesmo `hostId` |
| `KAMI_DNS_JOB_ID`          | não         | job do bot no agente; padrão `kami-bot`                                            |
| `KAMI_DNS_AGENT_STATE_URL` | não         | URL do agente (loopback http(s)); padrão `http://127.0.0.1:3005`                   |
| `KAMI_DNS_CONTROL_TOKEN`   | não         | token do push de controle; sem ele a rota interna responde `503`                   |
| `KAMI_DNS_STATE_STALE_MS`  | não         | janela sem push antes de marcar `stale`; padrão `180000`                           |
| `KAMI_DNS_BOOT_GRACE_MS`   | não         | tempo máximo do boot consultando o agente; padrão `60000`                          |

Em produção, defina `HOST_ID` e `KAMI_DNS_CONTROL_TOKEN`: sem eles o bot loga `failover.host_id.missing`/`failover.control.disabled`, o `/health` fica sem `hostId` e o push de controle não é aceito.

> **Segurança:** o `/internal/failover-state` **não** pode ser publicado no ingress. Mesmo com loopback + token, um proxy local (cloudflared/HAProxy) faz a requisição chegar como `127.0.0.1`; por isso a rota também rejeita cabeçalhos de proxy (`CF-Connecting-IP`, `X-Forwarded-For` etc.). Bloqueie `/internal/*` na borda e mantenha o token longo e aleatório.

> **Risco conhecido (disponibilidade):** se o agente do host ativo cair e outro assumir, a instância antiga mantém o último estado (decisão de não derrubar o IRT) e pode escrever IRT/presença em paralelo até o agente local voltar. O alerta `failover.state.stale` sinaliza; mantenha o agente com autorestart e monitore o evento.

## Configuração e execução

As variáveis de ambiente vêm do `.env` da raiz, carregado pelo próprio Node com `--env-file-if-exists=.env` no `npm start` e no PM2 (`ecosystem.config.js`). Para usar outro arquivo, defina `KAMI_ENV_FILE` — o PM2 repassa o valor como `node_args`. Não existem mais `prod.env` nem `test.env`: o mesmo `.env` vale em desenvolvimento e produção, e o `NODE_ENV` definido no processo (pelo PM2, por exemplo) prevalece sobre o arquivo. Nos testes, `test/helpers/setup.js` define as variáveis antes do import do config, então nenhum arquivo é necessário.

## Logs

O bot envia os eventos para o `kami-logger` por Socket.IO. O projeto no logger é `kami-bot-http` e os eventos chegam como `LOG` (`log-texto`), com `event`, `action`, `user_id`, `execution_ms` e os IDs de domínio.

| Variável        | Obrigatória | Uso                                       |
| --------------- | ----------- | ----------------------------------------- |
| `LOGGER_URL`    | não         | URL base do logger, sem `/socket.io`      |
| `LOGGER_TOKEN`  | não         | token `klp_` do projeto/ambiente          |
| `INSTANCE_NAME` | não         | nome da instância; padrão `INSTANCE_TYPE` |

- `LOGGER_URL` e `LOGGER_TOKEN` devem ser definidos juntos; sem eles, o envio remoto fica desabilitado e o bot continua funcionando apenas com o console e os webhooks.
- `LOGGER_URL` aceita `http` ou `https`; endereços internos via Tailscale/rede local podem usar `http`.
- Os comandos/componentes são registrados como `discord.command`/`discord.component`, com `execution_ms` medido no handler da interação. Falhas usam `discord.command.failed`/`discord.component.failed`; rejeições usam `.rejected`.
- Os webhooks do Discord continuam para avisos operacionais (WARN), comandos, inicialização da instância e eventos de failover (takeover/handback). Logs `ERROR` de aplicação vão para o kami-logger; o webhook de erro antigo só é usado como fallback quando o logger remoto está desabilitado.
- Para um log sair somente no console (sem webhook e sem kami-logger), use `remote: false` no contexto: `logger.info('debug', { event: 'debug.local', remote: false })`.
- Nenhum token, senha de ficha ou código de vínculo é enviado: o produtor redige senhas/códigos de opções sensíveis e o logger mascara os campos restantes.

## BOT para Discord — Slash Commands

Devido a mudanças que foram realizadas pelo Discord, somente comandos `/` estão disponíveis para os usuários.

## Projetos relacionados

- **[kami-site](https://github.com/alanfilho184/Kami-Site)** — repositório do site

**Adicione o Kami ao seu servidor** **[clicando aqui](https://kamiapp.com.br/convite)**.

## Achou um bug? Tem uma sugestão?

**[Abra uma issue aqui](https://github.com/alanfilho184/Kami/issues)** ou entre no **[servidor de suporte no Discord](https://kamiapp.com.br/suporte)** — será respondida o mais rápido possível!

## O projeto é (e continuará sendo) gratuito

Não há planos de cobrar pelo BOT ou pelo site. Futuramente talvez seja aberto um Ko-fi (ou similar) para quem quiser apoiar o financiamento do projeto, mas é algo completamente opcional.

## Licença

Este projeto é distribuído sob a [Licença Pública Creative Commons Atribuição-NãoComercial-SemDerivações 4.0 Internacional](https://creativecommons.org/licenses/by-nc-nd/4.0/) (CC BY-NC-ND 4.0).
