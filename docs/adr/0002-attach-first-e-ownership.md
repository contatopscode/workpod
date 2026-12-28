# ADR-0002: Operar primeiro em worktree existente

- Status: proposta recomendada.
- Data: 2026-12-28.

## Contexto

Harnesses já criam e administram worktrees; Workpod deve fornecer runtime sem obrigar o usuário a trocar seu fluxo de agente.

## Decisão

O fluxo principal adota o worktree corrente e associa recursos ao pod identificado por repo/worktree. Worktree creation é opcional e não requisito de `up`.

## Invariantes

- Não alterar branch nem apagar worktree como efeito implícito de `up`/`destroy`.
- Recursos externos ou com ownership duvidoso não são apagados.
- Rename/move de branch não muda sozinho a identidade persistente do pod.

## Consequências

- O produto depende de detecção robusta de linked worktrees e de adoção/recovery.
- Detalhes de setup podem diferir entre harnesses; provar o fluxo em benchmark e entrevistas.
