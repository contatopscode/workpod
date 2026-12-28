# PoC — Workpod em worktrees do T3 Code

Projeto mínimo para validar um pod Workpod por worktree do T3 Code.

## Arquivos

- `workpod.yml` — um serviço `api` (`node server.mjs`) com porta alocada em `4310–4399` e healthcheck TCP.
- `server.mjs` — HTTP mínimo que escuta em `WORKPOD_PORT_HTTP` e mostra `WORKPOD_POD_ID` e a porta.
- `t3.json` — ações do projeto: `Workpod: Up` (roda ao criar worktree), `Workpod: Status`, `Workpod: Logs`, `Workpod: Down` (roda ao encerrar a thread).
- `package.json` — só para `npm start`.

## Uso no T3 Code

1. Copie os quatro arquivos para a raiz do seu repositório e faça commit, ou copie este diretório para um repo de teste.
2. Registre o servidor MCP do Workpod em `~/.t3/userdata/settings.json` (ou em **Settings → Tools**):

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

3. Crie duas threads em modo worktree. O script `Workpod: Up` aprova o `workpod.yml` do worktree e sobe o pod; o agente usa as tools `workpod_status`, `workpod_logs`, `workpod_up` e `workpod_down` para ver a porta e o pod que pertencem àquele worktree.
4. Ao encerrar a thread, `Workpod: Down` roda no worktree e para o pod.

## Uso manual (fora do T3)

```sh
workpod trust approve --yes
workpod up
workpod status --json
workpod logs --lines 50
workpod down
```
