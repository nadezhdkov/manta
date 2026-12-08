/**
 * The one VS Code server Manta runs: OpenVSCode Server (Gitpod, MIT), chosen by the owner after the M1 #7 spike
 * (docs/research/vscode.md). Pinned by version and by SHA-256 of the tarball, so a changed or tampered release is
 * refused instead of run. Changing it is a pull request that names the new version and digest.
 */
export const VSCODE_PIN = {
  version: "1.109.5",
  tag: "openvscode-server-v1.109.5",
  file: "openvscode-server-v1.109.5-linux-x64.tar.gz",
  url: "https://github.com/gitpod-io/openvscode-server/releases/download/openvscode-server-v1.109.5/openvscode-server-v1.109.5-linux-x64.tar.gz",
  sha256: "b433bf4f0227321a7014d8460d10a8f958adc0f45aa79bd889e84e65e8f88363",
  platform: "linux",
  arch: "x64",
} as const;
