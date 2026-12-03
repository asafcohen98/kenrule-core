# shared

Contracts every package depends on: `src/contracts.ts`.

- Changing a type here is a breaking change. Write an ADR in `docs/adr/` first.
- After a change, update the CLAUDE.md of every package that uses the changed type.
- No runtime code with side effects here: types, constants and pure helpers only.
