# Benchmark documental — ambientes por worktree

Data da pesquisa documental: 2026-12-28. Este documento registra documentação pública; não representa execução hands-on.

## Comparação inicial

| Ferramenta   | Capacidades anunciadas/documentadas                                                                                                                | Implicação para o Workpod                                                                                                                                     | Ainda precisa testar                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Isola        | Serviços/processos, ports, URLs, env por worktree, Postgres clonado de template, Redis lógico, TUI e hooks Git; local e sem Docker como requisito. | Sobreposição direta com a tese principal. Não posicionar clone Postgres/local/sem Docker como diferenciação sem achar uma lacuna de confiabilidade ou adoção. | Instalação, race de porta, falhas parciais, template/roles, `down` vs prune, re-adoption e teardown real. |
| Git Treeline | CLI declarativa, portas, PostgreSQL/SQLite, env, processos supervisionados, URLs, hooks e MCP; fluxo `setup` para worktree existente.              | Sobreposição direta em quase todo o MVP e nas ferramentas MCP. Validar setup e integração independente de harness.                                            | Adoção em worktree criado por outro agente, segurança/ownership, desempenho e cleanup em crash.           |
| Paseo        | `paseo.json` com setup/teardown, scripts/serviços supervisionados, porta, CLI e ferramentas MCP internas/externas.                                 | Já cobre setup por workspace e lifecycle de serviços; confirmar se banco isolado é nativo, extensão ou precisa de ferramenta externa.                         | Caso Postgres com múltiplos agentes, dependências stateful, acesso MCP e teardown.                        |

## Hipóteses de posicionamento a testar

- “Attach-first e funciona com worktrees de qualquer harness” parece útil, mas não é por si só diferenciação: ferramentas concorrentes já documentam suporte a worktrees preexistentes ou hooks Git.
- A possível lacuna é a confiabilidade auditável: ownership explícito, recuperação de falhas, sem risco de tocar em recursos de outro pod, com boa experiência fora do harness próprio.
- Pode ser melhor construir integração/plugin para um ecossistema existente do que uma nova superfície de daemon/UI. Entrevistas e piloto devem decidir.

## Protocolo hands-on pendente

Usar a mesma máquina e um exemplo Node + Postgres com duas worktrees, uma criada fora da ferramenta. Para cada produto, registrar:

1. tempo de instalação e setup até healthcheck;
2. número de comandos e decisões manuais;
3. isolamento de DB, role, portas e env;
4. comportamento ao ocupar porta e parar Postgres;
5. término/reinício do processo supervisor e recuperação após kill;
6. teardown normal e após falha, incluindo recursos restantes;
7. exposição de secrets/logs e requisito de trust;
8. interface de agente e dependência de harness.

Não publicar conclusão comparativa como observada até esse protocolo ser executado. Referências: [Isola](https://github.com/cyucelen/isola), [Git Treeline docs](https://git-treeline.dev/docs/), [Paseo worktrees](https://paseo.sh/docs/worktrees), [Paseo MCP](https://paseo.sh/docs/mcp).
