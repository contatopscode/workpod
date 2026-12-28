# Contratos iniciais de arquitetura e lifecycle

## Identidade do pod

- `pod_id`: ID opaco e persistente, nunca derivado somente do nome da branch.
- Escopo lógico: repositório + worktree/path canônico + registro local. Branch e HEAD são atributos mutáveis.
- Resource IDs: derivados de `pod_id` com namespace, com nome Postgres sanitizado e limitado separadamente.
- Mover worktree: não reassociar silenciosamente; oferecer descoberta/adoção após confirmar root Git e ownership.

## Máquina de estados do pod

| Estado     | Significado                                                                       | Transições permitidas                       |
| ---------- | --------------------------------------------------------------------------------- | ------------------------------------------- |
| `creating` | Registro e recursos provisionados parcialmente                                    | `starting`, `failed`, `stopping`            |
| `starting` | Serviços em inicialização                                                         | `healthy`, `degraded`, `failed`, `stopping` |
| `healthy`  | Todos os serviços obrigatórios passaram healthcheck                               | `degraded`, `stopping`, `failed`            |
| `degraded` | Pod ativo, ao menos um serviço opcional/obrigatório não saudável segundo política | `starting`, `healthy`, `stopping`, `failed` |
| `stopping` | Recursos próprios estão sendo encerrados/liberados                                | `stopped`, `failed`                         |
| `stopped`  | Serviços encerrados; recursos persistentes podem permanecer conforme provider     | `starting`, `creating`, `stopping`          |
| `failed`   | Falha exige diagnóstico/reconciliação                                             | `creating`, `starting`, `stopping`          |

Cada transição registra timestamp, origem, motivo e recursos afetados. Estado não é prova de ownership; cada ação destrutiva revalida recurso.

## Lifecycle e recovery

1. Validar config e trust.
2. Calcular identidade do pod; adquirir lock/lease de estado.
3. Registrar intenção antes de provisionar cada recurso.
4. Provisionar/reconciliar estado de banco, portas, env e processos em etapas idempotentes.
5. Executar healthchecks e registrar estado/causa.
6. Em interrupção, novo `up` inspeciona recursos registrados e reconcilia; recurso externo não registrado não é removido.
7. `down` encerra processos e libera leases sem apagar persistência de banco, conforme política do provider.
8. `destroy` requer ownership validado para cada recurso; branch/arquivos Git são preservados.

## Persistência e concorrência

- SQLite local é a fonte de verdade do inventário Workpod; o runtime provider é a fonte de verdade de saúde real (processo, banco, bind).
- Um writer por transação através de lock; readers podem consultar snapshots consistentes.
- Toda transição mutável usa versão/schema e timestamp; migração falha fechada em caso incompatível.
- `gc` reconcilia lease/PID/resource; não destrói por heurística apenas de nome.

## Configuração declarativa

`workpod.yml` deve declarar versão, project, serviços, command, cwd, dependências, variáveis, portas nomeadas, healthcheck e dependências de dados. Interpolação é limitada a variáveis/tokens conhecidos; nunca avalia shell ao resolver valores. Campos executáveis são trust-sensitive. O contrato completo fica para WP-1.4 após decisões do cenário de referência.
