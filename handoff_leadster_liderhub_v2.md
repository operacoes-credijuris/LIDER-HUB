# Handoff: Automação Leadster → LiderHub via n8n (CMR Advogados) — v2

**Data:** 15 de maio de 2026
**Status:** Em andamento — aguardando decisão de alerta + configuração dos nodes finais

---

## 1. Objetivo

Automatizar o recebimento de leads do Leadster (formulário do site da CMR Advogados) e enviá-los diretamente para o CRM LiderHub, com classificação automática por tese jurídica (Licitações ou Isenção de IR) e cadastro do contato no agente de IA correspondente (Amanda para Licitações, Cláudio para Isenção de IR). O agente de IA do LiderHub assume o primeiro contato pelo WhatsApp automaticamente. Objetivo final: eliminar cadastro manual e iniciar atendimento em segundos após o lead chegar.

---

## 2. Contexto essencial

**Responsável pelo projeto:** Ewelyn — CMR Advogados (lado cliente, decisões de negócio).
**Implementação:** o user desta sessão é o **DEV** do projeto — toma todas as decisões técnicas.

**Stack técnica:**
- **n8n** (self-hosted cloud): `https://carvalhomaiareal.app.n8n.cloud/`
- **Leadster**: chatbot/formulário para captura de leads. Envia webhook POST para o n8n.
- **LiderHub**: CRM jurídico em beta. Já gerencia agentes de IA conversando via WhatsApp internamente.

**Mudanças importantes em relação ao handoff v1 (14/05):**

| Decisão v1 | Decisão v2 (final) | Motivo |
|---|---|---|
| Usar Z-API para disparo WhatsApp | **Z-API removido** | LiderHub tem conexão WhatsApp `open` ativa e o agente IA dispara mensagem automaticamente ao criar contato. Z-API seria redundante. |
| Campo `owner` com nome do responsável | Campo `agent` com UUID do agente IA | API real do LiderHub usa UUIDs; Amanda e Cláudio são agentes de IA, não humanos. |
| Auth `Authorization: Bearer <key>` | Auth `x-company-key: <key>` (sem `Bearer`) | API real do LiderHub usa header customizado. |
| Domínio `api.liderhub.ai` | Domínio `api.liderhub.com.br` | Doc fica em `.ai`, mas produção é `.com.br`. |
| Registrar `tese/origem/observacao` na criação | Não registrar — `agent` UUID já carrega a tese | API do LiderHub não tem campo de observação no POST /v1/contacts. |
| URL contains `licitacoes` como classificador | `"Participa de licitacoes"` field do payload (com OR para URL como fallback) | Sinal direto do formulário é mais confiável que parsing de URL. |
| Email do lead seria necessário | Email é opcional na API e Leadster não captura | Não bloqueia a integração. |

**Restrições conhecidas:**
- LiderHub API valida o número no WhatsApp antes de criar — retorna `{ exist: false }` se inválido. Workflow precisa tratar esse caso (alerta para a Ewelyn).
- API só permite **UM** de `agent` OU `user` (mutuamente exclusivos). Usamos `agent` (IA).
- Webhook do LiderHub via Custom Tools exige plano SCALE (pós-beta) — não usado nesta arquitetura.
- Workflow trata apenas 2 teses hoje (Licitações, Isenção IR). Outras teses configuradas no LiderHub (Trabalhista, INSS Médicos, Auxílio Moradia, Negociação Dívidas) não chegam pelo Leadster por enquanto.

---

## 3. O que já foi feito

1. **Webhook criado no n8n** — método POST, path: `leadster`, payload do Leadster validado via execução real (ID#5, 13/05).
2. **Node IF de classificação** — condição original `URL contains "licitacoes"`. **Recomendação pendente de aplicar:** trocar por condição OR usando o campo `Participa de licitacoes` (mais confiável).
3. **2 nodes "Set Fields" (Dados)** — `Dados - Licitações` e `Dados - Isenção de IR` — criados, mas precisam ser reconfigurados com os UUIDs reais dos agentes (ver §5).
4. **Credencial Header Auth `LiderHub API` criada no n8n** — corrigida durante a sessão. Header Name: `x-company-key` (não `Authorization`); Value: chave da API do LiderHub (já configurada).
5. **Doc da API do LiderHub consultada** — schema do `POST /v1/contacts` documentado em [reference_liderhub_api.md](#) (memory).
6. **UUIDs obtidos via API** (`GET /v1/agents`, `GET /v1/connections`):
   - Connection ativa: `f36203a9-037a-426a-b728-fd1fe50fa201` (número `+55 31 9075-3849`)
   - Agente Amanda (Licitações): `41191a11-fab9-44af-943e-21c602dd311f`
   - Agente Cláudio (Isenção IR): `11db27f3-ff40-4688-9885-e2f8b827592f`
7. **Descoberta:** o número `+55 31 7196-1582` mencionado no handoff v1 está com `connectionStatus: deleted` no LiderHub. Não é mais utilizável. A conexão ativa hoje é o `+55 31 9075-3849`.

**Descartado:**
- **Node Z-API HTTP Request** — será removido. LiderHub gerencia o WhatsApp internamente.
- **Workaround de registrar tese/origem em campo de observação** — desnecessário; a informação fica codificada no `agent` UUID.
- **Campo `email` placeholder** — não é obrigatório na API, pode ser omitido.

---

## 4. Estado atual

**Funciona:**
- Webhook recebendo payload real do Leadster (testado na execução #5).
- IF classifica corretamente (mas com lógica frágil — só URL).
- Credencial `LiderHub API` no n8n autenticando com sucesso nas chamadas GET (`/v1/agents`, `/v1/connections`).

**Não funciona / não está pronto:**
- Nodes `Dados - Licitações` / `Dados - Isenção de IR` ainda **não foram atualizados** com os UUIDs reais.
- **Não existe ainda** o node HTTP Request POST para LiderHub `/v1/contacts` (precisa ser criado, 1 por branch).
- **Node Z-API** ainda visível no canvas — precisa ser deletado.
- IF de validação `exist: true` (após LiderHub) ainda não existe.
- Branch de alerta (e-mail/planilha/Slack) para `exist: false` ainda não definido — **decisão pendente do DEV**.

**Nenhum teste end-to-end foi feito ainda.**

---

## 5. Próximos passos

### Imediatos (já dá pra fazer)

1. **Remover node Z-API** do canvas (botão direito → Delete).

2. **Atualizar o IF de classificação** (opcional, mas recomendado):
   - Condição 1: `{{ $json.body.lead.data["Participa de licitacoes"] }}` **contains** `Sim`
   - Condição 2: `{{ $json.body.lead.data["URL de referência"] }}` **contains** `licitacoes`
   - Combinador: **OR**

3. **Reconfigurar nodes Dados** com Set Fields:

   **`Dados - Licitações`:**
   | Campo | Valor |
   |---|---|
   | `name` | `={{ $json.body.lead.data.Nome }}` |
   | `number` | `=55{{ $json.body.lead.data.Telefone }}` |
   | `agent` | `41191a11-fab9-44af-943e-21c602dd311f` |
   | `connection` | `f36203a9-037a-426a-b728-fd1fe50fa201` |

   **`Dados - Isenção de IR`:**
   | Campo | Valor |
   |---|---|
   | `name` | `={{ $json.body.lead.data.Nome }}` |
   | `number` | `=55{{ $json.body.lead.data.Telefone }}` |
   | `agent` | `11db27f3-ff40-4688-9885-e2f8b827592f` |
   | `connection` | `f36203a9-037a-426a-b728-fd1fe50fa201` |

4. **Criar 2 nodes HTTP Request** (`LiderHub - Criar Contato`), um depois de cada node Dados:
   - Method: `POST`
   - URL: `https://api.liderhub.com.br/v1/contacts`
   - Authentication: `Generic Credential Type` → `Header Auth` → credencial **LiderHub API**
   - Send Body: ON, JSON
   - Body:
     ```json
     {
       "connection": "{{ $json.connection }}",
       "number": "{{ $json.number }}",
       "name": "{{ $json.name }}",
       "agent": "{{ $json.agent }}"
     }
     ```

5. **Adicionar 2 IFs de validação** (`IF - Número é WhatsApp válido?`), um depois de cada HTTP Request:
   - Tipo: **Boolean** (não String!)
   - Value 1: `={{ $json.exist }}`
   - Operação: `equals`
   - Value 2: `true`
   - Branch TRUE: vazio (sucesso — IA do LiderHub assume)
   - Branch FALSE: alerta (a decidir — ver §6)

6. **Teste com pin data:**
   - Pin do output do Webhook na execução #5
   - Trocar o `Telefone` no pin pelo WhatsApp pessoal do DEV (pra não atrapalhar um lead real)
   - Execute workflow → verificar resposta da API + se a Amanda IA começa a falar no WhatsApp
   - Editar o pin pra simular um lead de Isenção IR (`"Participa de licitacoes": "Não"`, URL sem `licitacoes`) → testar branch false
   - Editar o pin com número inválido (`5599999999999`) → testar o IF de validação

### Pendente de decisão antes de prosseguir

7. **Definir o branch de alerta para `exist: false`** — 4 opções discutidas:
   - **A. E-mail** (recomendado começar por aqui) — node Send Email / Gmail para a Ewelyn
   - **B. Google Sheets** — append row em planilha de leads inválidos
   - **C. Slack / Discord** — se o escritório usa
   - **D. Combinação** (A + B)

   **Próximo Claude:** perguntar ao user qual opção antes de configurar o node de alerta.

### Após decisão de alerta

8. Configurar o node de alerta escolhido com o template de mensagem já discutido (ver §7).
9. Teste end-to-end completo: 3 cenários (Licitações válido / Isenção IR válido / WhatsApp inválido).
10. Despinar o webhook, ativar o workflow em produção.
11. Configurar o Leadster para apontar o webhook para `https://carvalhomaiareal.app.n8n.cloud/webhook/leadster` (Production URL).
12. Monitorar primeiros leads reais nas primeiras 24-48h.

---

## 6. Perguntas em aberto

### Para a Ewelyn (negócio)
- [ ] **Confirma que o WhatsApp ativo é o `+55 31 9075-3849`?** (o número `+55 31 7196-1582` do handoff v1 está deletado no LiderHub)
- [ ] Outras teses configuradas no LiderHub (Trabalhista, INSS Médicos, Auxílio Moradia, Negociação Dívidas) também vão chegar pelo Leadster no futuro? Se sim, o IF precisa virar **Switch** com mais branches.
- [ ] Vale rotear todos os leads para a **Eduarda (Triagem)** primeiro, e ela decide a tese? Ou ir direto pra Amanda/Cláudio é mais eficiente? (Hoje o fluxo vai direto.)
- [ ] Email destino dos alertas de WhatsApp inválido — qual?
- [ ] Os prompts dos agentes IA Amanda e Cláudio no LiderHub já estão configurados para abrir conversa proativamente quando um contato é criado via API? (Validar com a IA do LiderHub ou suporte deles.)

### Para o DEV (técnico) — bloqueia avanço
- [ ] **Decidir tipo de alerta para `exist: false`**: E-mail / Sheets / Slack / Combo? (§5 passo 7)

### Para investigar
- [ ] O LiderHub realmente dispara a primeira mensagem automaticamente ao criar contato via API + agent? Ou precisa de uma chamada adicional (`POST /v1/messages`)? Confirmar no teste prático.
- [ ] Caso `exist: true, created: false` (contato já existia) — qual o comportamento? A IA reativa a conversa ou ignora? Validar no teste.
- [ ] Plano de assinatura do LiderHub após beta: PRO (sem webhook/campos custom) é suficiente para este fluxo? Aparentemente sim, já que removemos Z-API e não usamos webhook reverso.

---

## 7. Artefatos relevantes

### URLs e endpoints

```
n8n editor:              https://carvalhomaiareal.app.n8n.cloud/
Webhook produção:        https://carvalhomaiareal.app.n8n.cloud/webhook/leadster
Webhook teste:           https://carvalhomaiareal.app.n8n.cloud/webhook-test/leadster
LiderHub API base:       https://api.liderhub.com.br
LiderHub doc:            https://docs.liderhub.ai/api/visao-geral
LiderHub doc index:      https://docs.liderhub.ai/llms.txt
```

### UUIDs validados

```
connection (ativa):       f36203a9-037a-426a-b728-fd1fe50fa201   (+55 31 9075-3849)
agent Amanda (Licitação): 41191a11-fab9-44af-943e-21c602dd311f
agent Cláudio (Isenção):  11db27f3-ff40-4688-9885-e2f8b827592f
```

### Outros agentes IA disponíveis (não usados hoje)

```
Eduarda (Triagem):                  e54bc942-faf2-44f8-b6ec-7f3cd298cbde
Érika (Trabalhista):                ab7aa4d0-b7ed-448e-9ca0-d76f833b3799
Getúlio (INSS Médicos):             214f2f9f-ca72-4968-a3fc-966c1f249750
Hipócrates (Auxílio Moradia Méd.):  9fa4edcc-97c0-47c4-bc05-1ebb58e3efb7
Elias (Negociação Dívidas):         7d900fb5-d514-48cf-a244-1bc9ed740626
```

### Payload real do Leadster (execução #5)

```json
{
  "body": {
    "lead": {
      "id": "00000000-0000-0000-0000-000000000000",
      "data": {
        "Nome": "João Teste",
        "Telefone": "31971961582",
        "Participa de licitacoes": "Sim, já participamos",
        "Problema ou duvida": "Preciso de ajuda com licitação",
        "URL de conversão": "https://carvalhomaiareal.com/licitacoes/",
        "URL de referência": "https://carvalhomaiareal.com/licitacoes/",
        "Lead Score": 5
      },
      "created_at": "2026-05-13T10:00:00.000-03:00"
    }
  }
}
```

**Notar:** raiz é `body.lead.data` (não `lead.data`). Chaves são labels PT-BR com espaços — usar bracket notation. Telefone sem código do país (precisa prefixar `55`).

### Snippet — body do HTTP Request LiderHub

```json
{
  "connection": "{{ $json.connection }}",
  "number": "{{ $json.number }}",
  "name": "{{ $json.name }}",
  "agent": "{{ $json.agent }}"
}
```

### Snippet — comando para revalidar UUIDs (PowerShell)

```powershell
$headers = @{ "x-company-key" = "SUA_CHAVE" }
Invoke-RestMethod -Uri "https://api.liderhub.com.br/v1/agents"      -Headers $headers | ConvertTo-Json -Depth 5
Invoke-RestMethod -Uri "https://api.liderhub.com.br/v1/connections" -Headers $headers | ConvertTo-Json -Depth 5
```

### Template — e-mail de alerta para `exist: false`

```
Assunto: [Leadster] Lead com WhatsApp inválido — {{ $json.body.lead.data.Nome }}

Lead recebido pelo Leadster não tem WhatsApp válido. Contato NÃO foi criado no LiderHub.

Nome: {{ $json.body.lead.data.Nome }}
Telefone: {{ $json.body.lead.data.Telefone }}
Tese provável: {{ $json.body.lead.data["Participa de licitacoes"] }}
Problema/dúvida: {{ $json.body.lead.data["Problema ou duvida"] }}
URL: {{ $json.body.lead.data["URL de referência"] }}
Data: {{ $json.body.lead.created_at }}

Recomenda-se contato manual (telefone/e-mail).
```

### Memory files do projeto (`.claude/projects/.../memory/`)

- `MEMORY.md` — índice
- `user_role.md` — user é o DEV
- `project_architecture.md` — decisão de remover Z-API
- `project_uuids.md` — UUIDs do LiderHub
- `reference_liderhub_api.md` — contrato da API
- `reference_leadster_payload.md` — estrutura do webhook

### Arquivos no diretório do projeto

- `Automacao_Leadster_LiderHub.pdf` — material original (não consultado nesta sessão)
- `handoff_leadster_liderhub.md` — handoff v1 (parcialmente obsoleto após v2)
- `handoff_leadster_liderhub_v2.md` — este documento

---

## 8. Instruções para a próxima sessão

**Tom:** técnico, direto, com valores prontos pra colar. User é o DEV, conhece APIs REST, headers, JSON e n8n. Não precisa explicar conceitos básicos.

**Nível de detalhe:** sempre fornecer valores exatos de configuração (endpoints, headers, JSON bodies, expressões n8n) prontos para copiar e colar. Quando houver opções, listar trade-offs e recomendar uma.

**Idioma:** Português (o user usa PT-BR e mistura abreviações tipo "oq", "vc", "tbm", "agr" — responder em PT-BR claro mas conciso).

**Armadilhas a evitar:**

1. **NÃO confundir `agent` com `user` na API do LiderHub.** São campos diferentes e mutuamente exclusivos. Para o fluxo Amanda/Cláudio (IA), usa-se **`agent`**. `user` é para humanos.

2. **NÃO usar `Authorization: Bearer` no header.** A API do LiderHub usa `x-company-key: <chave>` direto, sem prefixo.

3. **NÃO usar o domínio `api.liderhub.ai`.** Produção é `api.liderhub.com.br`. Só a documentação fica em `.ai`.

4. **NÃO esquecer que `exist: false` significa falha silenciosa** — a API retorna 200 OK mas o contato não foi criado. Tem que ter um IF tratando isso.

5. **NÃO assumir que `lead.data.X` está na raiz do payload do Webhook.** A raiz é `body.lead.data` (testado).

6. **NÃO comparar `$json.exist` como String no IF.** A API retorna booleano. Tipo no IF tem que ser `Boolean`.

7. **NÃO esquecer de prefixar `55` no `number`.** O Leadster envia o telefone sem DDI (ex: `31971961582`). LiderHub espera DDI+DDD+número.

8. **NÃO testar com o telefone do payload de exemplo (`31971961582`)** sem ter certeza que não é um número real — pode acabar acionando a Amanda IA pra falar com um desconhecido. Trocar pelo WhatsApp do próprio DEV no pin data.

9. **NÃO assumir que UUIDs salvos em memória estão sempre válidos.** Se a Ewelyn recriar agentes ou conexões no LiderHub, os UUIDs mudam. Validar com `GET /v1/agents` e `GET /v1/connections` se algo falhar.

10. **NÃO falar com "o DEV" como se fosse terceiro.** O DEV é o próprio user da sessão.

**Próxima ação imediata da próxima sessão:**

Perguntar: *"Já decidiu o tipo de alerta para `exist: false` (e-mail / sheets / Slack / combo)? Se sim, configuro o node agora. Se não, eu recomendo e-mail pra começar."*

Em paralelo: orientar o user a remover o node Z-API, atualizar Dados nodes com UUIDs, criar os 2 HTTP Requests + 2 IFs (§5 passos 1-5) — pode ser feito independente da decisão de alerta.
