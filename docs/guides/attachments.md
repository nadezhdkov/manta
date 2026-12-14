# Attaching pictures to a prompt

On Home, under the prompt: **Attach a picture** (up to 4; PNG, JPEG, GIF or WebP, 5 MB each). On a phone it offers the camera and the
gallery; photos are scaled down to 1600 px before they are sent. Start the run as usual.

The run's workspace gets them in `.manta-attachments/`, which git ignores, and the agent is told their paths as data. Decision and limits:
[ADR 0020](../decisions/0020-picture-attachments.md). Not built: other file types, pictures in chat turns, from the CLI or MCP.
