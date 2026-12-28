# Fase 1 — Fundação e configuração

## Comandos disponíveis

| Comando | Comportamento |
| --- | --- |
| `workpod doctor [--json]` | Verifica Node, Git, contexto Git, cliente PostgreSQL, disco, escrita e bind TCP local sem manter recursos. |
| `workpod config validate [path] [--json]` | Valida `workpod.yml` versão 1. O JSON expõe nomes de serviços, sem valores de ambiente. |
| `workpod worktree info [--json]` | Mostra raiz, git-dir, common-dir, branch, HEAD e detached HEAD. |
| `workpod worktree identify [path] [--json]` | Valida a configuração e cria/atualiza o registro persistente associado ao git-dir. |
| `workpod trust status [path]` | Compara o conteúdo da configuração com o fingerprint aprovado. |
| `workpod trust approve [path] [--yes]` | Registra o fingerprint após confirmação interativa; `--yes` é explícito para automação. |
| `workpod trust revoke [path]` | Revoga o trust de um caminho de configuração. |
| `workpod trust list [--json]` | Lista os fingerprints locais aprovados. |
| `workpod status [--json]` | Lista registros SQLite. |

Saída de máquina vai para stdout; mensagens de erro vão para stderr. Os modos
JSON não misturam texto de apresentação. `doctor` considera Node, Git, falha de
bind e diretório sem escrita bloqueadores. A ausência de `psql` é aviso porque
configuração e inspeção local não dependem dele.

## Formato mínimo

```yaml
version: 1
project: minha-api
services:
  api:
    provider: process
    command: npm run dev
    cwd: .
    ports:
      http: { range: [3000, 3099] }
    healthcheck:
      type: http
      url: http://127.0.0.1:3000/health
```

`command` é dado validado, não interpolado nem executado por esta fase. O
schema aceita configuração PostgreSQL declarativa, mas esta versão não conecta
nem cria banco. Não inclua segredos em `workpod.yml`; nomes presentes em
`secret_env` identificam variáveis sensíveis para a política de redaction.

## Persistência e segurança

SQLite usa WAL, foreign keys, timeout de lock e transações imediatas para
transições de estado. O schema inicial registra pods, serviços, recursos,
migrações e eventos de lifecycle. IDs são UUID persistidos e não derivam do
nome da branch. O caminho Git interno identifica o worktree para que renomear
branch não gere outro pod; após mover um checkout, o usuário deve reparar os
metadados Git antes da próxima identificação.

O fingerprint de trust é SHA-256 do arquivo completo, com caminho absoluto como
escopo. Alterar qualquer byte invalida o trust efetivo. A confirmação atual
aprova a configuração para uso futuro; o comando `up` ainda não existe e esta
fase não executa comandos declarados. Arquivos de trust e banco local usam
permissões restritas quando criados. A redaction cobre padrões comuns de URL,
Bearer e atribuições de tokens/segredos; emissores externos podem registrar
valores sem esses formatos e precisam de política própria.

## Limites conhecidos desta fase

- Migração de banco existente e tratamento de colisão de lock precisam de
  cobertura automatizada antes de fechar WP-1.6.
- `doctor` encontra o cliente `psql`, mas ainda não testa autenticação ou
  capacidade do servidor sem configuração de credenciais.
- Não há detecção automática de `.env` versionado; a Fase 2 deve criar essa
  proteção antes de qualquer escrita de arquivo de ambiente.
- Os comandos de trust não fazem parte de um fluxo `up`; esse fluxo deve exibir
  cwd e comandos antes da primeira execução.
