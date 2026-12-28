# Workpod

Workpod prepara ambientes locais de desenvolvimento isolados por worktree Git.
O repositório contém a fundação do CLI e os contratos iniciais do produto.

## Requisitos

- Node.js 24 ou superior
- Git
- `psql` é necessário para operações futuras com o provider PostgreSQL

## Desenvolvimento

```sh
npm install
npm run dev -- --help
npm run dev -- doctor
npm run dev -- config validate ./workpod.yml
npm run dev -- worktree info
npm run dev -- worktree identify ./workpod.yml
npm run dev -- status --json
npm run build
```

`workpod.yml` usa schema versão 1. O validador rejeita campos desconhecidos e
referências inválidas. Consulte [o guia da Fase 1](docs/phase-1/README.md).

## Estado e trust

O banco local fica em `$XDG_STATE_HOME/workpod/state.sqlite3` ou
`~/.local/state/workpod/state.sqlite3`, com modo restrito no arquivo principal.
O registro usa o `git-dir` do worktree como identidade; o nome da branch é
metadado mutável, nunca a chave do pod. O trust local fica em
`$XDG_CONFIG_HOME/workpod/trust.json` ou `~/.config/workpod/trust.json`.

## Estado atual

A Fase 1 fornece validação de configuração, diagnóstico, identidade local,
persistência e comandos de inspeção. Comandos de lifecycle e execução de
processos ainda pertencem à Fase 2.
