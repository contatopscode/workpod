# ADR-0001: Runtime e persistência local

- Status: proposta recomendada, aguarda confirmação da Fase 0 e benchmark de instalação.
- Data: 2026-12-28.

## Contexto

Workpod precisa executar CLI, supervisão de processos e providers locais, além de integrar MCP. O registro precisa sobreviver ao encerramento da CLI/daemon e coordenar operações concorrentes.

## Decisão proposta

- TypeScript sobre Node.js LTS para o runtime inicial.
- SQLite local para registro de pods, estados, leases e eventos mínimos.
- Um módulo core e CLI no início; daemon/servidor MCP só quando sua fronteira estiver demonstrada no lifecycle.
- Evitar dependência obrigatória de binário compilado até os canais de distribuição serem validados.

## Alternativas

- Go/Rust: binário único e controle de processo forte, mas exige confirmar ecossistema MCP, ritmo de implementação e onboarding.
- Node sem SQLite nativo: avaliar dependência SQLite com compatibilidade/prebuilds por plataforma; validar instalação limpa.
- Estado só em arquivos JSON: simples, mas aumenta risco de escrita concorrente e recovery; rejeitado para a fonte de verdade.

## Consequências e validação

- Node simplifica integração MCP, mas distribuição multiplataforma e gerenciamento de process groups exigem testes reais.
- SQLite não deve armazenar segredo em claro.
- Testar lock/migração e instalação em macOS/Linux antes de consolidar a decisão.
