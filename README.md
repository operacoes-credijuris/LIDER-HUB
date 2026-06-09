# LIDER-HUB — Automação Leadster → LiderHub (CMR Advogados)

Integração que recebe leads do Leadster (formulário do site da CMR Advogados) e cadastra automaticamente no CRM LiderHub, vinculando ao agente de IA correto por tese (Amanda - Licitações, Cláudio - Isenção IR) e disparando a mensagem inicial de WhatsApp.

## Arquitetura

```
Leadster (formulário/chatbot site CMR)
        ↓ POST webhook (JSON, com JWT HS256 em payload.jwt)
Supabase Edge Function (leadster)
        ↓ valida assinatura JWT (opcional, modos off/log/enforce)
        ↓ POST /v1/contacts
LiderHub API (cria contato vinculado a agente IA)
        ↓ POST /v1/send/message   (só quando created: true)
WhatsApp do lead recebe mensagem inicial
        ↓ lead responde (abre janela 24h)
Agente IA assume conversa naturalmente
```

## Componentes

- **Leadster** — captura de leads via chatbot/formulário no site. Envia webhook POST.
- **Supabase Edge Function** (`edge_function_leadster.ts`) — processa o webhook, valida assinatura, orquestra chamadas à API LiderHub.
- **LiderHub** — CRM jurídico que gerencia WhatsApp + agentes IA por tese.
- **Resend** — provedor de e-mail para os alertas de lead perdido.

## Stack

- Supabase Edge Functions (Deno + TypeScript)
- LiderHub API (`https://api.liderhub.com.br`, header `x-company-key`)
- Integração WhatsApp Não-Oficial (texto livre permitido)
- Resend API (`https://api.resend.com/emails`) para alertas por e-mail
- Validação de webhook via JWT HS256 (Web Crypto)

## Workspace LiderHub

O LiderHub da CMR tem **dois** workspaces. Esta integração usa o **PÓS VENDA**:

| Workspace | Número | Uso |
|---|---|---|
| **PÓS VENDA - CMR ADVOGADOS** | +55 31 9075-3849 | **Em uso** nesta integração |
| COMERCIAL CMR ADVOGADOS - ATENDIMENTO | +55 31 7196-1582 | Não usado aqui |

> ⚠️ A `x-company-key` é **por workspace**. A `LIDERHUB_API_KEY` configurada no Supabase **precisa ser a chave do PÓS VENDA** — senão a API retorna `404 "Conexão não encontrada para este workspace."` ao usar o `CONNECTION_ID` abaixo.

### UUIDs do workspace PÓS VENDA (validados via API em 2026-06-09)

| Item | UUID | Detalhe |
|---|---|---|
| Connection ativa | `f36203a9-037a-426a-b728-fd1fe50fa201` | `+55 31 9075-3849` (status `open`) |
| Agent Amanda | `41191a11-fab9-44af-943e-21c602dd311f` | Licitações |
| Agent Cláudio | `11db27f3-ff40-4688-9885-e2f8b827592f` | Isenção IR |

Revalidar com `GET /v1/agents` e `GET /v1/connections` (header `x-company-key`) se algo falhar — UUIDs mudam se recriarem agentes/conexões.

## Configuração (secrets do Supabase)

| Secret | Valor |
|---|---|
| `LIDERHUB_API_KEY` | Chave da API do workspace **PÓS VENDA** (formato `sk_live_lh_...`) — obrigatória |
| `RESEND_API_KEY` | Chave da API Resend (`re_...`) para alertas por e-mail (opcional — se vazio, alertas só ficam nos logs) |
| `ALERT_EMAIL_TO` | Destino(s) dos alertas de lead perdido, separados por vírgula (default `advepedrosa@gmail.com`) |
| `ALERT_EMAIL_FROM` | Remetente — precisa ser de domínio verificado no Resend (default `alertas@carvalhomaiareal.com`) |
| `LEADSTER_WEBHOOK_SECRET` | Mesma "Chave secreta" configurada no Leadster — valida a assinatura JWT do webhook (opcional) |
| `WEBHOOK_VERIFY` | `off` \| `log` \| `enforce` (default `log`). `enforce` rejeita webhook sem assinatura válida |

## Payload do Leadster (formato real)

Confirmado via teste e2e (2026-06-09). A raiz é `payload.lead` (sem wrapper `body`):

```json
{
  "lead": {
    "id": "uuid",
    "data": {
      "name": "gabriel",
      "telefone": "(31) 99063-2103",
      "script_identifier": "Anúncios - Isenção IR",
      "whatsapp_sended?": "false",
      "extracted_integration_test": "true",
      "...": "demais campos do form (chaves variam por formulário)"
    },
    "lead_data": [
      { "key": "name", "value": "gabriel" },
      { "key": "Telefone", "value": "(31) 99063-2103" }
    ]
  },
  "jwt": "eyJhbGciOiJIUzI1NiJ9...."
}
```

Notas:
- Nome/telefone são lidos do array `lead.lead_data` (`{key, value}`), com fallback para `lead.data.*`.
- O telefone vem formatado e sem DDI — a função limpa e prefixa `55`.
- O JWT de autenticidade vem **no corpo** (`payload.jwt`), **não** em header. Algoritmo HS256.
- Leads de teste do painel Leadster vêm com `extracted_integration_test: "true"` (a função loga, mas processa).

## Fluxo da Edge Function

1. Recebe POST webhook do Leadster
2. Loga o payload bruto (debug)
3. **Valida JWT** (`payload.jwt`) conforme `WEBHOOK_VERIFY` (off/log/enforce)
4. **Filtro 1:** ignora se `whatsapp_sended? == "true"` (lead já foi pelo botão WhatsApp do Leadster)
5. **Filtro 2:** loga (mas processa) se `extracted_integration_test == "true"`
6. Extrai nome/telefone do `lead.lead_data` (com fallback pra `data.*`)
7. Classifica tese pelo `script_identifier` (contém "licita" → Amanda; "isen"/"ir" → Cláudio); fallback pela resposta do form; default Isenção
8. Limpa telefone (remove formatação, prefixa `55`)
9. POST `/v1/contacts` com connection + agent + nome + número
10. Avalia a resposta:
    - `exist: false` → WhatsApp inválido → alerta + log
    - `exist: true, created: false` → contato **já existia** no CRM → alerta + log (**não** envia mensagem)
    - `exist: true, created: true` → segue
11. POST `/v1/send/message` com texto inicial:
    - Licitações: `"Olá. Gostaria de falar com um advogado sobre licitações."`
    - Isenção IR: `"Olá, meu nome é {{nome}}, estou interessado no serviço de Isenção do I.R."`

## Validação do webhook (JWT HS256)

O Leadster assina cada webhook com a "Chave secreta" (HS256) e envia o token em `payload.jwt`. A função valida a assinatura com `LEADSTER_WEBHOOK_SECRET`.

Modos (`WEBHOOK_VERIFY`):
- `off` — não valida.
- `log` (default) — valida e **loga** o resultado (`VALIDO`/`INVALIDO`), mas **não bloqueia**. Use para descoberta/rollout.
- `enforce` — rejeita (HTTP 401) se a assinatura estiver ausente ou inválida.

Rollout recomendado: subir em `log`, confirmar `VALIDO` no log, depois mudar para `enforce` e **redeploy** (as consts são lidas no boot). A "Chave secreta" no Leadster e o `LEADSTER_WEBHOOK_SECRET` no Supabase têm que ser o **mesmo valor**.

## Configuração do webhook no Leadster

- **URL para Envio:** `https://[ref].supabase.co/functions/v1/leadster`
- **Verbo:** POST
- **Campos (body):** vazio (o Leadster envia o payload nativo do lead)
- **Cabeçalhos:** opcional `Content-Type: application/json`
- **Chave secreta:** valor forte (o mesmo do `LEADSTER_WEBHOOK_SECRET`)

## Deploy

Dashboard Supabase → Edge Functions → função `leadster` → cola o conteúdo de `edge_function_leadster.ts` → Deploy.

**Importante:**
- Desabilitar **Verify JWT** do Supabase (webhook externo não manda token Supabase).
- Configurar os secrets (ver tabela acima). Mínimo para funcionar: `LIDERHUB_API_KEY` (do PÓS VENDA).
- Secrets são lidos no boot — ao alterar um secret, **redeploy** para aplicar.
- Apontar o webhook do Leadster para a URL da função.

## Alertas por e-mail (Resend)

Quando um lead não pode ser atendido (WhatsApp inválido, contato duplicado, erro de API), a função envia um e-mail de alerta via Resend. Setup:

1. Criar conta no [Resend](https://resend.com) e gerar uma API key (`re_...`).
2. **Verificar um domínio** (DNS: SPF/DKIM) — necessário para entregar e-mail a destinatários externos (Gmail etc.). Sem domínio verificado, o Resend só entrega ao e-mail dono da conta.
3. Configurar os secrets `RESEND_API_KEY`, `ALERT_EMAIL_FROM` (do domínio verificado) e `ALERT_EMAIL_TO`.

Sem `RESEND_API_KEY`, os alertas ficam apenas nos logs do Supabase (fallback seguro — não quebra o fluxo).

## Limitações conhecidas

- **API LiderHub não tem GET/DELETE individual** em `/v1/contacts/{id}` — só POST (cria) e GET com filtros.
- **Contato já existente** (`exist: true, created: false`) não recebe a mensagem inicial — a função apenas alerta. Comportamento para leads recorrentes está em avaliação.
- **Janela de 24h do WhatsApp** — após a mensagem inicial, o cliente PRECISA responder pra abrir a conversa. Bot só atende depois da resposta.
- **Alerta para Ewelyn é por e-mail (Resend), não WhatsApp** — ela é Member do LiderHub (id `cfd9435b-672f-40a4-9016-4e340a0ae368`), e `/v1/send/message` só envia para Contact (WhatsApp de lead), não para Member (testado: HTTP 404). Por isso os alertas vão por e-mail.

## Estado dos testes (2026-06-09)

| Item | Status |
|---|---|
| Webhook Leadster → função chega | ✅ |
| Parsing nome/telefone/tese | ✅ |
| Classificação Isenção IR → Cláudio | ✅ |
| Criação de contato (`POST /v1/contacts`) | ✅ (201, `exist: true`) |
| Path de contato duplicado (`created: false`) | ✅ |
| Envio da mensagem inicial (`/v1/send/message`) | ⏳ pendente (números de teste já existiam → `created: false`) |
| Rota Licitações → Amanda | ⏳ pendente |
| Path `exist: false` (WhatsApp inválido) | ⏳ pendente |
| Validação JWT em `enforce` | ⏳ pendente (deploy do código novo + secrets iguais) |
| Alertas por e-mail (Resend) | ⏳ pendente (configurar Resend) |

## Arquivos

- `edge_function_leadster.ts` — código deployado no Supabase
- `workflow_leadster_liderhub.json` — workflow n8n (legado, mantido como referência histórica)
- `handoff_leadster_liderhub_v2.md` — documentação detalhada do processo (era n8n; parcialmente histórica)
- `resumoestado.txt` — resumo do estado durante desenvolvimento (era n8n; histórico)
- `Automacao_Leadster_LiderHub.pdf` — material original do briefing
