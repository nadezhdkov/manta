# Documentation of Manta

This folder is the design and the record of what was decided. **The code exists** (`apps/`, `packages/`); where a page
describes something that is not built, it says so, and every page carries a status. For what is built and what is not, the
[roadmap](roadmap.md) is the source, and the code and tests are the proof.

| Page | Status |
|---|---|
| [Charter](../CHARTER.md): vision, principles, non-goals, milestones, settled questions | accepted |
| [Roadmap](roadmap.md): milestones M0 to M5 and what each pull request did | kept up to date; M0 and M1 done, M2 done in code, M3 done in code except the optional relay, M4 in progress, M5 not started |
| [Architecture overview](architecture/overview.md) | accepted; its package list is the M1 plan, see the roadmap for what grew since |
| [Threat model](architecture/threat-model.md) | proposed (written from the code, not yet reviewed by the owner) |
| [Decisions](decisions/) (ADRs) | each file has its own status: 0001, 0002, 0004–0008 and 0015 accepted; 0003 superseded by 0013; 0009 accepted for its direction (visual details proposed); 0010, 0012, 0013 and 0016 decided and partly built; 0011 modules proposed, nothing built; 0014 human node proposed and built |
| [Research: Navarch](research/navarch.md), [Orca](research/orca.md), [VS Code](research/vscode.md), [Feature comparison](research/comparison.md) | written (reference, not decisions) |
| [Visual identity](brand.md) | accepted |
| [Workflow](development/workflow.md) | accepted |
| [Using Manta on your phone](guides/phone.md) | written for the Tailscale route; the relay is not built |
| [Desktop app](guides/desktop.md) | a spike, tested on Linux only |
| [Running Manta in Docker](guides/docker.md) | built, tried on one machine (Linux, amd64); the image is not published yet |
