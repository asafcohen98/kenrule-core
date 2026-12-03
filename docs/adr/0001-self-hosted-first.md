# ADR 0001: Self-hosted from day one

Status: accepted

## Decision

Every component, model and piece of data runs inside the customer's network. The same container bundle runs in development, in a design-partner POV and air-gapped.

## Why

The target customers are mature companies with long histories and strict security reviews. A tool that reads their code, chats and tickets won't pass review if anything leaves their network by default.

## Consequences

- Model access goes through `packages/gateway`, which supports a local model (Ollama) and a cloud provider the customer already approved.
- No telemetry. No dependency on a service we host.
- Storage is Postgres with pgvector inside the customer's network.
- Deployment is Docker Compose for the POC and a Helm chart later, from the same images.
