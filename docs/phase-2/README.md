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

Providers `process` iniciam comandos em cwd declarado, recebem env explícito,
ports alocadas com lease SQLite e logs sob `.workpod/logs/` com rotação básica.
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
validação do banco/role e remoção. Sem `WORKPOD_TEST_POSTGRES_URL`, esse teste é
marcado como skipped localmente; o teste de contrato usa um executável `psql`
simulado. A suíte inclui cinco leases concorrentes, ciclo real de processo,
healthcheck, captura de logs, down, ownership, trust e permissões.

## Limites

- Uma porta é sondada e registrada globalmente no SQLite, mas não permanece
  bindada pelo alocador enquanto o processo inicia; o lease evita que dois pods
  Workpod escolham a mesma, mas não elimina disputa com processos externos.
- A recuperação descarta registros cujo PID/start marker não corresponde e
  bloqueia `up` quando um processo registrado continua vivo. Um crash entre
  spawn e persistência ainda exige reconciliação adicional.
- Não há serviço opcional/degraded, backoff exponencial configurável, env file
  genérico, nem cenário de cinco `up` completos em repositórios distintos.
- O teste real PostgreSQL valida o caso feliz; faltam cenários integrados de
  template ocupado, privilégio insuficiente, conexão inválida e disco baixo.
