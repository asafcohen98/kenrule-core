# Architecture

Full POC plan, with the architecture diagram: https://claude.ai/artifact/WzQrPY8YHnS6n5MpGxVBLV

Two paths, both inside the customer's network:

1. **Build the registry** (per domain, updated after every incident):
   sources → harvester → linker → miner → owner review → compiler (proof gate) → registry
2. **Run on every change**:
   new change → router → runner (sandbox) → coverage report

A loop returns new incidents and discussions to the sources.

All model calls (linker, miner, compiler) go through the gateway. See `docs/adr/` for the decisions behind each boundary.
