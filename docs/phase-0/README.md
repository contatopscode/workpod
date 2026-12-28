# Fase 0 — síntese e decisões iniciais

Status: artefatos iniciais preparados; validação com usuários e execução prática dos concorrentes ainda pendentes.

## Decisões provisórias para destravar a fundação

1. O fluxo principal adota um worktree existente, criado por qualquer harness. Criar worktree fica como operação opcional.
2. O primeiro alvo técnico é macOS Apple Silicon e Linux x86_64/arm64; Windows fica fora até existir demanda e estratégia de supervisão comprovada.
3. Runtime recomendado: TypeScript em Node.js LTS. Persistência local: SQLite. O runtime e a API do daemon serão confirmados por ADR antes da implementação da Fase 1.
4. O cenário de referência é um app Node.js com um serviço HTTP e Postgres local clonado de template dedicado. O exemplo Python e o cenário com múltiplos serviços entram na validação da Fase 3.
5. Worktree e processo local não são sandbox para código hostil. Configuração de repositório exige trust explícito antes de executar comandos.
6. Recursos são removidos somente quando ownership pelo pod estiver confirmado. `destroy` preserva branch e arquivos do usuário.
7. Sobreposição de arquivos e conflito textual de merge serão descritos como tal; não haverá promessa de “conflito semântico”.
8. VPS, multiusuário e monetização permanecem hipóteses de fase posterior, sem influenciar a arquitetura do daemon local.

## Issues da Fase 0

| Issue  | Estado nesta preparação           | Resultado                                                                                |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------------- |
| WP-0.1 | Parcial                           | Comparativo documental registrado; benchmark prático ainda necessário.                   |
| WP-0.2 | Bloqueada por participação humana | Entrevistas não podem ser simuladas; roteiro sugerido abaixo.                            |
| WP-0.3 | Provisoriamente concluída         | Jornada e stack de referência definidos neste documento e ADRs.                          |
| WP-0.4 | Provisoriamente concluída         | ADRs iniciais preparados.                                                                |
| WP-0.5 | Provisoriamente concluída         | Threat model e invariantes preparados.                                                   |
| WP-0.6 | Provisoriamente concluída         | Contratos iniciais de identidade/lifecycle preparados.                                   |
| WP-0.7 | Parcial                           | Métricas e kill criteria definidos como hipóteses; calibrar com benchmark e entrevistas. |

## Gate para encerrar Fase 0

- Executar o cenário Node/Postgres em pelo menos Isola e Git Treeline, e uma ferramenta harness de worktree; registrar versões, tempo e limitações.
- Completar cinco entrevistas com usuários elegíveis.
- Revisar as decisões provisórias após a evidência e registrar a decisão de seguir, mudar recorte ou parar.
- Não iniciar contratos públicos de provider ou produto remoto antes desse gate.

## Roteiro breve de entrevista

1. Conte sobre a última vez que executou duas ou mais branches/worktrees ao mesmo tempo.
2. Quais serviços locais cada worktree precisava? Como configurou portas, env e banco?
3. O que quebrou, quanto tempo perdeu e como percebeu o problema?
4. O que usa hoje? Que partes funcionam e quais ainda são manuais?
5. Como remove ambiente, banco, processos e arquivos ao terminar?
6. Usaria uma ferramenta que provisiona e limpa esses recursos? O que precisaria fazer para substituir seu fluxo atual?
7. Que tipo de colaboração/remoto importa e quem aprovaria orçamento?

Registrar contexto e evidências sem coletar credenciais ou dados pessoais desnecessários. Não apresentar o conceito do Workpod antes das perguntas sobre o fluxo atual.
