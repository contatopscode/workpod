# Threat model inicial e invariantes de lifecycle

Escopo: ferramenta local executada pelo próprio desenvolvedor, com possível serviço remoto futuro fora do escopo atual.

## Ativos e fronteiras

- Bancos, dados, roles, templates e credenciais Postgres.
- Arquivos tracked/untracked e configurações/env do usuário.
- Processos, grupos de processos, portas, logs e estado SQLite.
- Comandos declarados em `workpod.yml`, que são código executável do repositório.
- Interface futura MCP/API/dashboard e conteúdo devolvido por serviços/logs.
- Fronteira de confiança: worktree local não separa o código do usuário nem limita suas permissões no host.

## Ameaças e requisitos

| Ameaça                                                        | Requisito/invariante                                                                                                                                                                            | Gate                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Clone/PR altera `workpod.yml` para executar comando malicioso | Nenhum comando configurado roda antes de consentimento explícito. Trust é local, vinculado a fingerprint e revogado quando a configuração executável muda.                                      | Fase 1                 |
| App usa `.env` antigo e migra banco compartilhado             | O fluxo `workpod run/up` fornece env isolado; detectar env ambíguo e falhar/avisar de forma explícita. Não afirmar isolamento quando o app ignora env.                                          | Fase 2                 |
| Banco de um pod apaga template ou banco vizinho               | Role de app com privilégio mínimo; credenciais administrativas separadas; ownership verificado e alvo calculado do pod atual. Template nunca é alvo de reset/destroy.                           | Fase 2                 |
| `destroy` mata processo alheio por PID reutilizado            | Validar PID com identidade/start time e escopo do processo; registrar grupo criado. Não matar somente por PID persistido.                                                                       | Fase 2                 |
| GC apaga recurso externo/órfão sem certeza                    | Sem ownership confirmado, GC apenas reporta. Dry-run padrão e ação efetiva explícita até evidência de segurança.                                                                                | Fase 2                 |
| Portas/leases inconsistentes após crash                       | Registrar lease e ownership; reservar atomicamente, detectar bind falho e reconciliar; não reportar alocação como ativa sem health/bind confirmar.                                              | Fase 2                 |
| Secret aparece em logs, DB local ou MCP                       | Redaction central; não registrar env completa; arquivo local com permissão restrita; mascarar URLs; limitar dados retornados.                                                                   | Fases 1–4              |
| Log contém instrução de prompt injection                      | Retorno de log é conteúdo não confiável, com tamanho limitado e sem instruções de autoridade para o agente.                                                                                     | Fase 4                 |
| Site web chama API local / DNS rebinding                      | API apenas em loopback, token local, validação Host/Origin e sem CORS aberto. MCP local preferencialmente stdio.                                                                                | Fase 4                 |
| Código hostil no host ou PR em VPS compromete host/tenant     | **Fora da promessa local:** Workpod não é sandbox. Serviço remoto exige threat model, isolação forte por workload/tenant, sem secrets privilegiados nem socket Docker para jobs não confiáveis. | Fase 6 antes de remoto |

## Invariantes destrutivos

1. Toda remoção deve provar ownership no registro do Workpod e no recurso alvo.
2. Recursos sem ownership confirmado são preservados e reportados.
3. Template Postgres, branches, worktrees e conteúdo do usuário não são removidos por `destroy` padrão.
4. `reset_db` se limita ao pod derivado do worktree atual e pede confirmação.
5. `up`, `down` e `destroy` são idempotentes e toleram execução repetida.
6. Falha parcial resulta em estado recuperável; não se declara `healthy` ou `stopped` sem evidência.
7. Não há garantia de isolamento para filas, serviços externos, APIs, webhooks ou qualquer dependência não declarada.

## Revisões necessárias

Este modelo precisa ser revisado após escolher stack/plataformas e antes do MVP público; uma revisão de segurança separada é obrigatória antes de VPS/multi-tenant.
