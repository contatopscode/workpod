# Integração T3 Code + Workpod (sem fork)

O Workpod entra no T3 Code por fora: um servidor MCP (stdio) expõe o pod do
worktree atual e o `t3.json` do repositório chama o ciclo `up`/`down`. Nada é
alterado no T3 Code; cada worktree, com sua thread, continua com um pod
exclusivo.

## 1. Servidor MCP

`workpod mcp` (`src/mcp/server.ts`) fala JSON-RPC 2.0 por stdio, protocolo MCP
`2025-06-18`, sem dependências extras.

Contexto: `WORKPOD_WORKTREE` se definido; senão `process.cwd()`. O T3 inicia
servidores MCP com cwd igual ao worktree da thread, então o mesmo servidor
registrado uma vez resolve o pod certo em cada worktree. O config é sempre
`workpod.yml` na raiz do worktree.

| Tool             | Efeito                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `workpod_status` | Estado do pod (`unregistered`, `healthy`, `stopped`...), podId, portas com URL e envVar, diretório de log. Não cria pod. |
| `workpod_logs`   | Logs do pod (máx. 200 linhas / 12k chars), filtro opcional `service`; texto redigido.                                    |
| `workpod_up`     | Mesmo caminho de `workpod up`; retorna `started` e o status. Exige config confiável.                                     |
| `workpod_down`   | Para o pod; só executa com `confirm: true`, senão retorna erro orientando.                                               |

Registro no T3 Code (edições em `~/.t3/userdata/settings.json` são lidas na
hora; sessões novas recebem a mudança) — ou em **Settings → Tools**:

```json
{
  "mcpServers": {
    "workpod": {
      "command": "node",
      "args": ["/caminho/absoluto/para/workpod/dist/cli.js", "mcp"]
    }
  }
}
```

Use `node` com o `dist/cli.js` absoluto no MCP (não depende de PATH). Os
scripts do `t3.json` usam o `workpod` do PATH herdado pelo T3.

## 2. Ações no `t3.json`

Veja `examples/t3-poc/` para o projeto completo. Resumo:

```json
{
  "defaultThreadEnvMode": "worktree",
  "scripts": [
    {
      "name": "Workpod: Up",
      "command": "workpod trust approve --yes && workpod up",
      "icon": "configure",
      "runOnWorktreeCreate": true,
      "async": false
    },
    {
      "name": "Workpod: Status",
      "command": "workpod status --json",
      "icon": "play"
    },
    {
      "name": "Workpod: Logs",
      "command": "workpod logs --lines 50",
      "icon": "debug"
    },
    {
      "name": "Workpod: Down",
      "command": "workpod down",
      "icon": "build",
      "runOnSettle": true
    }
  ]
}
```

- `async: false` em `Workpod: Up`: o agente só começa depois do healthcheck.
- `runOnWorktreeCreate` é pulado nos worktrees iniciados por agente em modo
  abaixo de **Full access**; nesse caso o agente chama `workpod_up` (ou o
  script) quando precisar.
- `runOnSettle` (Down) é pulado no checkout principal; roda no worktree da
  thread ao encerrá-la.

## 3. Limites conhecidos

- `previewUrl` do `t3.json` é fixo por script e não tem variável de ambiente:
  não aponta para a porta alocada por worktree. O agente lê a URL em
  `workpod_status` e abre no preview (`preview_navigate`); o T3 também lista
  servidores de desenvolvimento da thread.
- Pods usam o SQLite e o trust globais do Workpod (`XDG_STATE_HOME`,
  `XDG_CONFIG_HOME`), então portas e leases são exclusivos entre worktrees.
- O servidor MCP não bloqueia o agente durante `workpod_up` (roda como uma
  chamada de tool, com o timeout do cliente MCP).

## 4. Validação

- `src/test/mcp.test.ts`: handshake MCP, `tools/list`, `status` antes/depois de
  `up`, health HTTP real na porta alocada, `logs`, recusa de `down` sem
  `confirm`, `down` confirmado, método desconhecido (`-32601`); dois worktrees
  do mesmo repo com pods e portas distintos, cada servidor MCP vendo só o seu
  worktree, `down` de um sem afetar o outro.
- Exemplo `examples/t3-poc` validado manualmente com dois worktrees em
  diretório temporário (mesmo procedimento do teste), usando o CLI compilado.
