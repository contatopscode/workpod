# Fase 2 — Ciclo local

## Fluxo entregue

```sh
workpod trust approve ./workpod.yml
workpod up ./workpod.yml
workpod status --json
workpod logs ./workpod.yml --lines 100
workpod down ./workpod.yml
workpod destroy ./workpod.yml --yes
workpod gc --dry-run --json
```

Providers `process` iniciam comandos em cwd declarado por um supervisor separado
da CLI. Recebem env explícito, portas alocadas com lease SQLite e logs sob
`.workpod/logs/` com redaction e rotação básica. O comando `up` retorna depois
do healthcheck, enquanto o supervisor mantém os serviços em execução.
Dependências iniciam em ordem topológica. Healthchecks TCP e HTTP repetem até o
timeout. Processos recebem SIGTERM e, se continuarem ativos, SIGKILL após cinco
segundos. O PID é associado ao horário de início reportado por `ps` para evitar
encerrar um processo que reutilizou o mesmo PID.

O provider `postgres` cria role e database por pod usando template, exige URL
administrativa via env, confere ownership em reexecuções e entrega URL exclusiva
ao processo dependente. A credencial fica sob o diretório de estado do Workpod,
com modo `0600`. `destroy` confirma ownership antes de remover database/role e
exige `--yes`. Templates não são removidos. GC ainda é apenas inventário dry-run.

## Validação

CI usa PostgreSQL 16 temporário e executa teste real de clone do template,
validação do banco/role e remoção. Também sobe cinco pods reais em cinco
worktrees de dois repositórios, em paralelo, verifica exclusividade de portas,
databases e roles, comprova a injeção de `DATABASE_URL` e sua redaction nos logs,
faz down/re-up/destroy simultâneos e confirma a ausência de pods, leases,
databases e roles remanescentes. Sem `WORKPOD_TEST_POSTGRES_URL`, testes de
integração PostgreSQL são skipped localmente; o teste de contrato usa um
executável `psql` simulado.

## Limites

- Uma porta é sondada e registrada globalmente no SQLite, mas não permanece
  bindada pelo alocador enquanto o processo inicia. O runtime tenta novamente
  após `EADDRINUSE`; a janela entre a sondagem e o bind continua existindo.
- A recuperação verifica os marcadores de início dos processos mesmo quando o
  pod estava `healthy`, remove registros stale e relança serviços ausentes. Um
  crash entre o spawn do supervisor e a persistência do registro ainda precisa
  de fault injection e reconciliação dedicada.
- Não há serviço opcional/degraded, backoff exponencial configurável ou env file
  genérico. As credenciais PostgreSQL ficam no diretório de estado, fora do repo,
  e são injetadas no subprocesso sem gerar `.env` no worktree.
- O teste real PostgreSQL valida o caso feliz; faltam cenários integrados de
  template ocupado, privilégio insuficiente, conexão inválida e disco baixo.
