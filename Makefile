# Single entry point for project commands. Node >= 24 runs the TypeScript sources directly.

.DEFAULT_GOAL := help
.PHONY: help start login install typecheck test verify ci web-build web-dev vscode-install

help: ## List targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "} {printf "  make %-10s %s\n", $$1, $$2}'

start: ## One command: installs and builds what is missing, starts Manta, opens your browser already signed in
	node apps/mantad/src/launch.ts start

login: ## Print a sign-in link for this computer (when the browser did not open)
	node apps/mantad/src/launch.ts login

install: ## Install dependencies (pnpm workspaces)
	pnpm install --frozen-lockfile

typecheck: ## Type-check every package
	pnpm typecheck

test: ## Run the test suite (Vitest)
	pnpm test

verify: typecheck test ## Typecheck + tests, the check before committing

ci: verify web-build ## Every quality gate CI runs (the web UI must also build)

web-build: ## Build the web UI into apps/web/dist (served by mantad through nginx)
	pnpm web:build

web-dev: ## Vite dev server for the UI, proxying /api to a running mantad (MANTA_URL, default 127.0.0.1:7777)
	pnpm --filter @manta/web dev

desktop-dev: ## Manta's own window (Tauri; needs Rust): starts the daemon from this checkout and opens the app
	@command -v cargo >/dev/null || { echo "desktop-dev needs Rust (https://rustup.rs) and, on Linux, the webkit2gtk-4.1 development files: see docs/guides/desktop.md"; exit 1; }
	@test -f apps/web/dist/index.html || $(MAKE) web-build
	MANTA_REPO=$(CURDIR) pnpm --filter @manta/desktop dev

desktop-build: ## Build the desktop app's installer for this OS (needs Rust; the first build takes minutes)
	@command -v cargo >/dev/null || { echo "desktop-build needs Rust (https://rustup.rs)"; exit 1; }
	node apps/desktop/scripts/stage-daemon.mjs
	pnpm --filter @manta/desktop build

vscode-install: ## Download the pinned OpenVSCode Server (checked by SHA-256) into $$MANTA_VSCODE_DIR or ~/.manta/vscode
	node apps/mantad/src/install-vscode.ts
