# LIDER-HUB — Automação Leadster → LiderHub (CMR Advogados)

Integração que recebe leads do Leadster (formulário do site da CMR Advogados) e cadastra automaticamente no CRM LiderHub, vinculando ao agente de IA correto por tese (Amanda - Licitações, Cláudio - Isenção IR) e disparando a mensagem inicial de WhatsApp.

## Arquitetura

```
Leadster (formulário site CMR)
        ↓ POST webhook
Supabase Edge Function (leadster)
        ↓ POST /v1/contacts
LiderHub API (cria contato vinculado a agente IA)
        ↓ POST /v1/send/message
WhatsApp do lead recebe mensagem inicial
        ↓ lead responde (abre janela 24h)
Agente IA assume conversa naturalmente
```

## Componentes

- **Leadster** — captura de leads via chatbot/formulário no site
- **Supabase Edge Function** (`edge_function_leadster.ts`) — processa o webhook e orquestra chamadas à API LiderHub
- **LiderHub** — CRM jurídico que gerencia WhatsApp + agentes IA por tese

## Stack

- Supabase Edge Functions (Deno + TypeScript)
- LiderHub API (`https://api.liderhub.com.br`, header `x-company-key`)
- Integração WhatsApp Não-Oficial (texto livre permitido)

## Configuração (secrets do Supabase)

| Secret | Valor |
|---|---|
| `LIDERHUB_API_KEY` | Chave da API do workspace LiderHub (formato `sk_live_lh_...`) |
| `EWELYN_CONTACT_ID` | UUID do contato pra alertas (opcional — se vazio, alertas só ficam nos logs) |

## UUIDs do workspace (CMR Advogados)

| Item | UUID | Detalhe |
|---|---|---|
| Connection ativa | `f36203a9-037a-426a-b728-fd1fe50fa201` | `+55 31 9075-3849` |
| Agent Amanda | `41191a11-fab9-44af-943e-21c602dd311f` | Licitações |
| Agent Cláudio | `11db27f3-ff40-4688-9885-e2f8b827592f` | Isenção IR |

## Fluxo da Edge Function

1. Recebe POST webhook do Leadster
2. **Filtro 1:** ignora se `whatsapp_sended? == "true"` (lead já foi pelo botão WhatsApp do Leadster)
3. **Filtro 2:** loga (mas processa) se `extracted_integration_test == "true"`
4. Extrai nome/telefone do `lead.lead_data` (com fallback pra `data.nome`/`data.name`)
5. Classifica tese pelo `script_identifier` (contém "licita" → Amanda, "isen"/"IR" → Cláudio)
6. Limpa telefone (remove formatação, prefixa `55`)
7. POST `/v1/contacts` com connection + agent + nome + número
8. Valida `exist: true && created: true`
   - Falha → alerta Ewelyn no WhatsApp (se configurado) + log
9. POST `/v1/send/message` com texto inicial:
   - Licitações: `"Olá. Gostaria de falar com um advogado sobre licitações."`
   - Isenção IR: `"Olá, meu nome é {{nome}}, estou interessado no serviço de Isenção do I.R."`

## Deploy

Dashboard Supabase → Edge Functions → cria função `leadster` → cola o conteúdo de `edge_function_leadster.ts` → Deploy.

**Importante:**
- Desabilitar **Verify JWT** (webhook externo)
- Configurar secrets `LIDERHUB_API_KEY` (obrigatório) e `EWELYN_CONTACT_ID` (opcional)
- Apontar webhook do Leadster pra URL gerada (`https://[ref].supabase.co/functions/v1/leadster`)

## Limitações conhecidas

- **API LiderHub não tem GET/DELETE individual** em `/v1/contacts/{id}` — só POST (cria) e GET com filtros.
- **POST com número já existente** retorna UUID que pode não funcionar em `/v1/send/message` (bug cross-workspace observado).
- **Janela de 24h do WhatsApp** — após a mensagem inicial, o cliente PRECISA responder pra abrir a conversa. Bot só atende depois da resposta.
- **Alerta WhatsApp pra Ewelyn bloqueado** — ela é cadastrada como Member do LiderHub com o mesmo número, e a API não permite criar Contact com número igual a Member existente. Alertas atualmente só ficam nos logs do Supabase.

## Arquivos

- `edge_function_leadster.ts` — código deployado no Supabase
- `workflow_leadster_liderhub.json` — workflow n8n (legado, mantido como referência histórica)
- `handoff_leadster_liderhub_v2.md` — documentação detalhada do processo
- `resumoestado.txt` — resumo do estado durante desenvolvimento
- `Automacao_Leadster_LiderHub.pdf` — material original do briefing
