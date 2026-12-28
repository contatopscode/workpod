# Workpod — Roadmap técnico e modelo de produto

## Princípios e decisões registradas

- Manter um **MVP robusto**, validando o ciclo real: worktree existente, configuração declarativa, processos, dependências stateful, observabilidade e teardown confiável.
- Robustez quer dizer que o fluxo completo e os modos de falha são tratados; não significa que todas as extensões futuras precisem estar no primeiro release.
- Operar primeiro sobre worktrees criados por qualquer harness. Criar worktrees pode ser suportado, mas não é pré-requisito.
- O projeto pode nascer open source. A possibilidade de uma versão paga permanece registrada como hipótese de produto, a ser validada depois.
- Portas, Postgres por worktree, MCP e dashboard não serão tratados como diferenciais exclusivos sem validação competitiva.

## Convenções de entrega

- Cada fase tem tarefas com IDs estáveis `WP-<fase>.<n>` e critérios verificáveis.
- Critérios de aceite são gates de saída: fases posteriores dependentes não começam até serem atendidos ou formalmente replanejados.
- “Teste” nos critérios significa automação de contrato, integração ou cenário operacional que faça sentido para a tarefa; também registrar evidência manual para UX e compatibilidade de sistema.
- Alvos de desempenho abaixo são provisórios e devem ser ajustados com medições da fase 0, sem remover os requisitos de segurança e integridade.

## Fase 0 — Descoberta, arquitetura e threat model

**Objetivo:** reduzir incerteza de produto e transformar a especificação em contratos técnicos.

### Tarefas

- **WP-0.1 — Comparativo de fluxos:** executar cenários reais em Isola, Git Treeline e harnesses de worktree relevantes; registrar setup, isolamento, compatibilidade e limitações.
- **WP-0.2 — Entrevistas:** conversar com 5–10 devs que rodam múltiplos worktrees/agentes com banco e serviços locais. Documentar frequência, solução atual, falhas e disposição a testar/pagar.
- **WP-0.3 — Definir jornada de referência:** escolher usuário, repositório exemplo, quantidade de pods, banco, serviços, sistema operacional e fluxo do primeiro `up` ao `destroy`.
- **WP-0.4 — ADRs:** decidir runtime, versão mínima, SQLite, modelo CLI/daemon, IPC, distribuição, sistemas suportados e licença candidata.
- **WP-0.5 — Threat model:** descrever ativos, limites e abusos para config não confiável, processo local, DB, API local, MCP, logs, GC e execução futura em VPS.
- **WP-0.6 — Contratos de lifecycle:** definir identidade do pod, máquina de estados, propriedade de recursos, idempotência e comportamento após interrupção.
- **WP-0.7 — Metas de validação:** definir baseline e como medir instalação, tempo até healthy, colisões e resíduos.

### Critérios de aceite

- Comparativo registra fluxos efetivamente executados, data, sistema/versões e evidência, separando observação de afirmações de marketing.
- Pelo menos cinco entrevistas documentadas ou, se não for possível, motivo, alternativa e decisão de prosseguir registrados.
- Stack e sistemas operacionais da primeira versão estão definidos.
- ADRs cobrem todas as escolhas de WP-0.4, incluindo alternativas rejeitadas e custo de reversão.
- Threat model inclui mitigação e severidade para execução de comandos, segredos, ação destrutiva, API local e recuperação.
- Há critérios numéricos preliminares e uma decisão explícita de seguir, ajustar nicho ou parar.

## Fase 1 — Repositório, CLI base e configuração confiável

**Objetivo:** estabelecer fundação executável sem iniciar comandos de projeto sem confiança explícita.

### Tarefas

- **WP-1.1 — Estrutura do repositório:** organizar core, CLI, persistência e providers em módulos internos; automatizar lint, format, build e empacotamento.
- **WP-1.2 — CLI skeleton:** implementar parsing, ajuda, códigos de saída, logs estruturados e subcomandos ainda sem side effects.
- **WP-1.3 — Descoberta de worktree:** obter root Git, caminho real, branch/HEAD e worktree administrativo; suportar detached HEAD e nomes de branch com caracteres incomuns.
- **WP-1.4 — Schema `workpod.yml`:** especificar versão, projeto, serviços, comandos, dependências, env, healthcheck, portas e configuração de Postgres; validar tipos e referências.
- **WP-1.5 — Trust:** na primeira execução, mostrar os comandos que serão executados e exigir consentimento explícito; invalidar trust quando conteúdo relevante mudar.
- **WP-1.6 — Identidade e estado:** ID estável de pod, schema SQLite versionado, lock de escrita e estados `creating`, `starting`, `healthy`, `degraded`, `stopping`, `stopped`, `failed`.
- **WP-1.7 — `doctor`:** verificar Git, runtime, versão/alcance do Postgres, permissão, espaço em disco e capacidade de reservar portas.
- **WP-1.8 — Redação e segredos:** política central de redaction; nunca imprimir ambiente completo nem credenciais em logs comuns.

### Critérios de aceite

- `workpod --help`, `workpod doctor` e erro de configuração retornam saída e códigos documentados.
- Validador rejeita config desconhecida/incompatível com mensagem contendo arquivo, campo e correção provável.
- Descoberta identifica corretamente o worktree pelo diretório atual, inclusive linked worktree e detached HEAD.
- Comandos não confiáveis não são iniciados antes do consentimento; alterar comando revoga a confiança anterior.
- Migração do banco local preserva registros e falha de forma recuperável em schema inválido.
- Testes de redaction confirmam que URL/segredo não aparece em stdout, stderr ou log de erro.

## Fase 2 — Providers e lifecycle local (MVP robusto)

**Objetivo:** subir e operar processo e Postgres isolados por worktree, com alocação previsível e recuperação segura.

### Tarefas

- **WP-2.1 — Alocador de portas:** suportar múltiplas portas nomeadas por pod, registro global entre repositórios, lock/lease, detectar processo que ocupou a porta e repetir alocação.
- **WP-2.2 — Provider Process:** iniciar comandos com cwd/env explícitos, process group, stdout/stderr com rotação e sinais de encerramento graduais.
- **WP-2.3 — Healthchecks e dependências:** implementar ordem/dependências de serviços, retry/backoff, timeout e estado degraded com causa.
- **WP-2.4 — Provider Postgres:** template dedicado; URL administrativa distinta da URL do app; role por pod com privilégio mínimo; nome sanitizado e compatível; medir tempo e disco.
- **WP-2.5 — Gestão de env:** materializar env de forma determinística; arquivo opcional com modo restrito, gitignore verificado e sem sobrescrever arquivo existente.
- **WP-2.6 — Comandos de lifecycle:** `up`, `down`, `status/ls`, `logs`, `destroy`, `gc --dry-run`; output humano e `--json` estável.
- **WP-2.7 — Idempotência/reconciliação:** gravar progresso de cada recurso; reconciliar após reinício; registrar PID com identidade adicional para não confiar só no PID.
- **WP-2.8 — Limites de remoção:** `destroy` apaga apenas itens registrados como Workpod; preserva branch e arquivos do usuário; reset de banco confirma identidade antes de agir.
- **WP-2.9 — Concorrência:** executar vários `up` simultâneos inclusive de repositórios diferentes; verificar disputa por portas, IDs e banco.

### Critérios de aceite

- O exemplo de referência executa `up → healthy → logs → down → up → destroy` a partir de um worktree já criado.
- Repetir `up`, `down` e `destroy` não duplica recursos nem falha de forma incoerente.
- Cinco pods simultâneos em pelo menos dois repositórios não compartilham banco nem portas alocadas.
- Forçar interrupção em cada etapa de `up` e reiniciar resulta em recuperação/reconciliação sem recurso órfão ou remoção de recurso externo.
- Processo pai e descendentes são encerrados; se não responderem a SIGTERM no prazo configurado, recebem SIGKILL e o estado registra a ação.
- `destroy` não apaga branch, trabalho não commitado, template ou banco sem prefixo/registro de propriedade esperado.
- O provider Postgres detecta template ocupado, privilégio insuficiente, conexão inválida, falta de disco e nome inválido com mensagem acionável.
- `gc --dry-run` informa cada recurso candidato, razão, idade e ação; modo efetivo exige flag explícita até haver confiança operacional.

## Fase 3 — Empacotamento, exemplos e validação operacional

**Objetivo:** provar instalação e operação fora do checkout do Workpod e cobrir falhas realistas.

### Tarefas

- **WP-3.1 — Distribuição:** escolher canais de instalação e gerar artefatos para sistemas declarados; documentar upgrade e uninstall.
- **WP-3.2 — Exemplos:** manter exemplos Node + Postgres, Python + Postgres e multi-processo com setup reproduzível.
- **WP-3.3 — Testes de falha:** automatizar porta ocupada, Postgres indisponível, template conectado, disco insuficiente, kill durante cada transição, daemon encerrado e env existente.
- **WP-3.4 — Matriz de compatibilidade:** verificar versões mínimas e comportamento em macOS/Linux conforme WP-0.4.
- **WP-3.5 — Telemetria opt-in de desenvolvimento:** coletar métricas locais exportáveis/anonimizáveis para validação, sem enviar dados automaticamente; registrar eventos de lifecycle.
- **WP-3.6 — Piloto:** usuários externos tentam instalar e executar o fluxo, com coleta de tempo, bloqueios e problemas.

### Critérios de aceite

- Instalação limpa documentada funciona em máquina sem dependências específicas do repositório do Workpod.
- Cada exemplo passa do clone/checkout limpo até healthy seguindo apenas o guia.
- Matriz mostra sistema, versão testada, status e limitações; nenhuma plataforma é anunciada sem evidência.
- Cenários de falha deixam estado explicável e não deixam banco/processo/porta órfãos.
- Meta inicial: instalação em menos de 1 minuto e serviço de referência healthy em até 30 segundos quando template e dependências já estão presentes; exceções medidas e documentadas.
- Piloto registra pelo menos cinco tentativas completas de pessoas externas ou uma decisão explícita de extensão/substituição da validação.
- A decisão de release experimental é documentada com bugs conhecidos e riscos remanescentes.

## Fase 4 — MCP e dashboard local

**Objetivo:** permitir que agentes e pessoas consultem e operem o mesmo ambiente com escopo e segurança claros.

### Tarefas

- **WP-4.1 — MCP stdio:** expor `workpod_status`, `workpod_logs` e `workpod_reset_db`; derivar pod do cwd e não aceitar alvo arbitrário por padrão.
- **WP-4.2 — Guardrails MCP:** exigir confirmação/flag em ação destrutiva; limitar volume de logs; redigir segredos e documentar logs como conteúdo não confiável.
- **WP-4.3 — API/UI local:** bind loopback, autenticação por token, validação de Origin/Host, sem CORS aberto e sem expor socket Docker.
- **WP-4.4 — Dashboard:** listar pods, branch/caminho, serviços/health, portas/preview, logs e lifecycle; implementar acessibilidade e estados de erro.
- **WP-4.5 — Risco de merge:** relatório de arquivos sobrepostos e conflitos detectáveis pelo Git; evitar chamar o resultado de semântico ou lock.

### Critérios de aceite

- Um cliente MCP compatível recebe somente pod correspondente ao cwd; outro worktree não pode ser resetado por parâmetro acidental.
- Respostas/status/logs não revelam credenciais; reset requer confirmação inequívoca e registra auditoria local.
- Origin inválida, Host inesperado e requisição sem token são rejeitados pela API.
- Dashboard mostra estado coerente com CLI após refresh/reconexão; CLI funciona com UI desligada.
- Relatório diferencia sobreposição de arquivos de conflito real de merge e apresenta falsos positivos/limitações conhecidos.

## Fase 5 — Providers adicionais e ecossistema

**Objetivo:** ampliar compatibilidade mediante demanda sem fragilizar os invariantes do core.

### Tarefas

- **WP-5.1 — Sinais de demanda:** priorizar provider por uso/pedidos de usuários, custo de implementação e risco.
- **WP-5.2 — Provider Docker Compose:** namespace único por pod, volumes e redes identificáveis, lifecycle explícito e cleanup limitado aos recursos criados.
- **WP-5.3 — Contrato provider:** documentar capabilities, lifecycle, ownership e erros depois do segundo provider real.
- **WP-5.4 — Contract suite:** criar testes reutilizáveis para idempotência, falha parcial, isolamento e destroy.
- **WP-5.5 — Contribuição:** templates, guia de provider, issues iniciais e processo de compatibilidade.

### Critérios de aceite

- Provider novo passa pela mesma suite sem exceções silenciosas em lifecycle, ownership ou destroy.
- Um pod Compose não compartilha nome de projeto, volume ou rede com outro pod.
- `destroy` não remove recursos Docker que não estejam identificados como pertencentes àquele pod.
- Contrato público inclui versão, capacidades e política de compatibilidade.
- Cada provider adicional tem evidência de demanda e um exemplo funcional.

## Fase 6 — Produto para times / self-hosted e hipótese paga

**Objetivo:** decidir se ambientes compartilhados/remotos justificam uma segunda superfície de produto.

### Tarefas

- **WP-6.1 — Pesquisa comercial:** entrevistar times sobre colaboração, previews, auditoria, controle de acesso e disposição a pagar.
- **WP-6.2 — Threat model remoto:** modelar execução de PR/fork, tenant isolation, secrets, rede, imagens e acesso a Docker.
- **WP-6.3 — Arquitetura de serviço:** só após sinal de demanda, desenhar authn/authz, TLS, isolamento, quota, retenção, auditoria e domínio.
- **WP-6.4 — Piloto pago/privado:** validar uma capacidade específica com poucos times antes de construir plataforma completa.
- **WP-6.5 — Open source/comercial:** decidir licença e fronteira entre core aberto e serviços/recursos pagos com base em adoção, custo e sustentabilidade.

### Critérios de aceite

- Pesquisa documenta problema, comprador, frequência, alternativa e orçamento provável; interesse genérico não conta como validação paga.
- Threat model remoto tem mitigação e dono para cada risco crítico; nenhum job não confiável recebe segredo privilegiado ou socket Docker do host.
- Existe arquitetura revisada e plano operacional para autenticação, isolamento por tenant, incidentes, backup e atualização.
- Piloto demonstra uso recorrente e ao menos um sinal explícito de disposição a pagar antes de ampliar investimento.
- Decisão build/no-build e modelo open source/comercial é registrada em ADR independente da arquitetura local.

## Marcos de release

- **M0 — Especificação pronta:** fase 0 aceita.
- **M1 — Núcleo seguro:** fase 1 aceita.
- **M2 — MVP local funcional:** fase 2 aceita.
- **M3 — Preview público:** fase 3 aceita.
- **M4 — Agent-native:** fase 4 aceita.
- **M5 — Ecossistema:** fase 5 conforme demanda.
- **M6 — Times/pago:** fase 6 somente com validação comercial e de segurança.

## Modelo open source e possível oferta paga

A direção inicial pode ser open source; escolher MIT ou Apache-2.0 antes do primeiro release após revisar dependências e distribuição. Manter como hipóteses pagas: serviço hospedado, colaboração e controle de acesso, políticas/auditoria, templates privados, suporte e integrações corporativas. Não limitar artificialmente CLI, formato, providers básicos ou MCP antes de haver evidência. Monetização e implantação remota são decisões de fase 6, não requisitos para concluir o MVP local.

## Fora da promessa inicial

- Isolamento de segurança para executar código hostil.
- Garantia sobre filas, APIs externas, webhooks e serviços não declarados.
- Predição de incompatibilidade lógica entre branches como “conflito semântico”.
- Custo/tokens como fonte de verdade entre agentes.
- Serviço remoto multiusuário sem threat model e validação próprios.
