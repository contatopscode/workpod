# Métricas e decisão de validação do MVP

As metas aqui são hipóteses iniciais. Medir baseline nos concorrentes e ajustar antes de tratá-las como promessa pública.

| Métrica              | Como medir                                                                         | Alvo inicial                                 | Evidência                                     |
| -------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------- |
| Instalação           | cronômetro de download até `workpod doctor` verde em máquina limpa                 | < 60 s excluindo download de deps de projeto | log de piloto, OS/runtime e etapa de bloqueio |
| Setup ao healthy     | tempo de `up` até serviços obrigatórios saudáveis, template já existente           | ≤ 30 s no cenário de referência              | mediana e p95 em 5 execuções                  |
| Colisão de portas/DB | 5 pods simultâneos em ≥2 repos; comparar allocation e connection strings           | zero compartilhamento acidental              | IDs/ports/db names mascarados e relatório     |
| Teardown             | contar processos/DBs/leases/ports registrados antes e depois                       | zero recurso Workpod órfão                   | inventário antes/depois e teste de falha      |
| Recuperação          | interromper `up` em cada checkpoint e repetir `up`/`destroy`                       | sem duplicata e sem recurso externo removido | matriz de fault injection                     |
| Usabilidade          | observação de usuários instalando exemplo sem ajuda improvisada                    | ≥5 tentativas completas                      | notas e bloqueios recorrentes                 |
| Diferenciação        | comparar fluxo prático com ferramentas existentes e script atual dos entrevistados | lacuna recorrente não resolvida bem          | benchmark e entrevistas                       |

## Kill/replan criteria

- **Parar ou integrar:** benchmark e entrevistas mostram que ferramentas/scripts atuais resolvem o fluxo sem falha relevante e não há lacuna recorrente.
- **Mudar o recorte:** usuários validam problema, mas concentram-se em uma integração ou provider estreito que não exige plataforma própria.
- **Seguir:** usuários elegíveis relatam a mesma dor stateful, o fluxo atual tem custo/falhas recorrentes e o protótipo cumpre integridade/teardown sem risco conhecido alto.
- **Bloquear release:** qualquer caso reproduzível de cruzamento de banco/porta, vazamento de secret, remoção sem ownership ou processo órfão sem diagnóstico.

Dados de custo/tokens e monetização não são fonte de verdade nem gate para o MVP local. Piloto remoto exige gates de segurança e disposição a pagar separados na Fase 6.
