# ADR-0003: Escopo local e limites de segurança

- Status: proposta recomendada.
- Data: 2026-12-28.

## Decisão

O primeiro produto é um orquestrador local de ambiente por worktree, não um sandbox de código hostil. Comandos configurados no repositório exigem trust antes de executar.

## Invariantes

- Ownership validado antes de remover recursos.
- Reset escopado ao pod corrente e explícito.
- API, se existir, loopback com token e validação de origem; MCP local prefere stdio.
- Logs e dados retornados por ferramentas são entrada não confiável.
- Multiusuário/VPS só após threat model separado e mitigação revisada.

## Alternativas rejeitadas

- Chamar qualquer worktree de sandbox: incorreto, pois processo herda permissões do usuário.
- Afirmar isolamento completo de dependências externas: impossível sem declarar e gerenciar essas dependências.
