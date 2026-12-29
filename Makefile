# 命令基线：make check 是全 roadmap 后续 feature 的验证入口（roadmap §6）。

.PHONY: check build lint lint-go-complexity test generate generate-check db-up migrate-up backend-build frontend-build frontend-install webui-sync planning-ops-safety planning-hardening test-go test-frontend test-ops check-frontend check-go check-ops check-merge check-image-codec

BUILD_REVISION ?= $(shell git rev-parse HEAD 2>/dev/null || printf development)
LINT_BASE ?= $(shell git rev-parse --verify -q origin/develop >/dev/null 2>&1 && printf origin/develop || (git rev-parse --verify -q develop >/dev/null 2>&1 && printf develop || printf HEAD))

# 后端测试范围，可被分层门禁覆盖：make check-go PKG=./internal/order/...
PKG ?= ./...
GOTEST_P ?= 4

check: build lint test generate-check

build: backend-build frontend-build

# 顺序约束（design 2.2）：前端构建先于后端编译（go:embed 输入）
backend-build: webui-sync
	cd backend && go build ./...
	cd backend && go build -o bin/server ./cmd/server
	cd backend && go build -ldflags "-X main.runtimeBuildRevision=$(BUILD_REVISION)" -o bin/accountctl ./cmd/accountctl

frontend-build: frontend/node_modules
	cd frontend && npm run build

# 把前端构建产物同步进 go:embed 输入目录（产物不入 git，.gitkeep 除外）
webui-sync: frontend-build
	rm -rf backend/internal/platform/webui/dist
	cp -R frontend/dist backend/internal/platform/webui/dist
	touch backend/internal/platform/webui/dist/.gitkeep

frontend/node_modules: frontend/package-lock.json
	cd frontend && npm ci
	touch frontend/node_modules

frontend-install: frontend/node_modules

lint:
	cd backend && golangci-lint run ./...
	$(MAKE) lint-go-complexity PKG=./...
	cd frontend && npm run lint

# 增量复杂度门禁：卡住相对 develop 新增代码中的过长函数（funlen 100/60）、高认知复杂度（gocognit > 30）与深嵌套（nestif >= 6）
# 使用 cd -P 解析物理路径，避免 macOS /var -> /private/var 符号链接导致 revgrep 路径失配
lint-go-complexity:
	cd -P backend && golangci-lint run -c ../.golangci-complexity.yml --new-from-merge-base=$(LINT_BASE) $(PKG)

# 全量测试 = 三段之和。分段是为了让分层门禁能只取其一（范式见 AGENTS.md），
# 组合而非各写一份清单：手工清单曾漂移过——三个 test:* 脚本存在却从未进门禁。
test: test-go test-frontend test-ops

# 并发度 4 是实测上限。容器等待策略补上端口监听后（storetest.waitReady），
# -p=4 连续六轮全绿、约 50s，串行是 158s；-p=8 会把 Docker（12 核 / 8GB）压到
# 容器启动排队，实测十分钟跑不完。调高前先按 AGENTS.md 的稳定性判据实测。
test-go:
	cd backend && go test -p=$(GOTEST_P) $(PKG) -count=1 -parallel=$(GOTEST_P)

# glob 自动发现，新增 scripts/*.test.* 无需改 Makefile。
# *.e2e.mjs 不匹配 node 的测试文件名模式，故不会被卷进来——它需要 Playwright、
# 运行中的前端和一对真实账号口令，只能手动跑。
test-frontend: frontend/node_modules
	cd frontend && node --test --experimental-transform-types "scripts/*.test.ts" "scripts/*.test.mjs"

test-ops:
	python3 ./scripts/lib/test_creative_image_edit_config.py
	bash ./scripts/test-production-preflight.sh
	./scripts/test-auth-legacy-cutover.sh
	./scripts/test-auth-security-catalog.sh
	bash ./scripts/test-v1-ops-common.sh
	python3 ./scripts/lib/v1-ops-package-selftest.py
	bash ./scripts/test-v1-ops-backup-restore-safety.sh
	bash ./scripts/test-planning-ops-backup-restore-safety.sh
	bash ./scripts/test-planning-hardening.sh
	./scripts/test-v1-ops-contract.sh

# ---- 分层门禁 ----
# 按影响面选门禁，不要习惯性跑 check。判定表见 AGENTS.md「验证范式」。

# 前端改动（CSS / 组件 / 页面）：lint + 构建 + 全部前端单测
check-frontend: frontend/node_modules
	cd frontend && npm run lint
	cd frontend && npm run build
	$(MAKE) test-frontend

# 后端限定包：make check-go PKG=./internal/order/...
check-go:
	cd backend && go build ./...
	cd backend && golangci-lint run $(PKG)
	$(MAKE) lint-go-complexity PKG="$(PKG)"
	$(MAKE) test-go PKG="$(PKG)"

# 部署脚本 / ops 契约改动
check-ops: test-ops

# 合回 develop 的门禁（AGENTS.md「合并门禁」）。build、lint、生成物、前端单测照跑；后端
# 用 Go 的测试缓存，只重跑这次合并影响到的包：缓存按包自己和它全部依赖的代码计算，依赖链上
# 任何代码变了都会重跑，所以不靠人列影响面。缓存跟检出目录绑定（worktree 之间不共用），
# 在主检出里合并时跑：git merge --no-ff --no-commit feat/x → make check-merge → git commit。
# scripts/、deploy/（不含内置 Skill 目录 deploy/creative-skills）、Dockerfile 与 develop 相同时跳过 test-ops。发布前仍用 make check。
MERGE_BASE ?= develop
check-merge: build lint generate-check test-frontend
	cd backend && go test -p=$(GOTEST_P) ./... -parallel=$(GOTEST_P)
	@if git diff --quiet $(MERGE_BASE) -- scripts deploy Dockerfile ':(exclude)deploy/creative-skills'; then \
		echo "check-merge: scripts/、deploy/（不含 creative-skills）、Dockerfile 与 $(MERGE_BASE) 相同，跳过 test-ops"; \
	else $(MAKE) test-ops; fi

# 图片编辑编解码（creativeimageedit）：本机没有 vips 时这些样张测试会跳过，改动编解码或
# 升级 libvips 时在与 creative-worker 镜像同版本的 vips 下跑。VIPS_APK 须与 Dockerfile 一致。
VIPS_APK ?= vips-tools=8.16.1-r0
check-image-codec:
	docker run --rm -v "$(CURDIR)/backend":/src -w /src golang:1.25-alpine3.22 \
		sh -c 'apk add --no-cache $(VIPS_APK) util-linux-misc >/dev/null && go test ./internal/creativeimageedit/ -count=1'

planning-ops-safety:
	bash ./scripts/test-planning-ops-backup-restore-safety.sh

planning-hardening:
	bash ./scripts/test-planning-hardening.sh

# 契约线（design 2.2）：api/openapi.yaml -> Go 服务端类型（按 tag）+ TS 全量类型
generate: frontend/node_modules
	cd backend && go tool oapi-codegen -config oapi-codegen.yaml ../api/openapi.yaml
	cd backend/internal/shootplanning/httpcontract && go tool oapi-codegen -config oapi-codegen.yaml ../../../../api/openapi.yaml
	cd backend && go run ./cmd/creative-tool-schema-gen ../api/openapi.yaml internal/creativecanvas/tool_schemas.gen.go
	cd frontend && npm run generate
	mkdir -p frontend/src/creative-scene && cp backend/internal/creativescene/builtins.json frontend/src/creative-scene/builtins.gen.json
	cp backend/internal/creativescene/materials.json frontend/src/creative-scene/materials.gen.json
	cp backend/internal/creativescene/hdris.json frontend/src/creative-scene/hdris.gen.json
	cp backend/internal/creativescene/models.json frontend/src/creative-scene/builtinModels.gen.json
	cp backend/internal/creativescene/poses.json frontend/src/creative-scene/builtinPoses.gen.json
	mkdir -p frontend/src/creative-scene/timeline && cp backend/internal/creativescene/testdata/keyframe_eval.json frontend/src/creative-scene/timeline/keyframe_eval.gen.json
	cp backend/internal/creativescene/channels.json frontend/src/creative-scene/timeline/channels.gen.json
	cp backend/internal/creativescene/fixture_optics.json frontend/src/creative-scene/fixtures/optics.gen.json
	mkdir -p frontend/src/creative-scene/rig && cp backend/internal/creativescene/testdata/humanoid_rig.json frontend/src/creative-scene/rig/humanoid_rig.gen.json
	rm -rf frontend/src/creative-canvas/assets/builtin && cp -R backend/internal/creativescene/builtin_thumbnails frontend/src/creative-canvas/assets/builtin
	cp -R backend/internal/creativescene/builtin_hdri_thumbnails frontend/src/creative-canvas/assets/builtin/hdri

# 漂移检查：比较生成前后内容，允许 feature 在提交前验证已同步的生成物（CMD-002 / A11）
generate-check: frontend/node_modules
	@tmp_dir="$$(mktemp -d)"; \
	trap 'rm -rf "$$tmp_dir"' EXIT; \
	cp backend/internal/platform/httpapi/api.gen.go "$$tmp_dir/api.gen.go"; \
	cp backend/internal/shootplanning/httpcontract/api.gen.go "$$tmp_dir/shootplanning.gen.go"; \
	cp frontend/src/api/schema.d.ts "$$tmp_dir/schema.d.ts"; \
	cp backend/internal/creativecanvas/tool_schemas.gen.go "$$tmp_dir/tool_schemas.gen.go"; \
	cp frontend/src/creative-scene/builtins.gen.json "$$tmp_dir/builtins.gen.json"; \
	cp frontend/src/creative-scene/hdris.gen.json "$$tmp_dir/hdris.gen.json"; \
	cp frontend/src/creative-scene/materials.gen.json "$$tmp_dir/materials.gen.json"; \
	cp frontend/src/creative-scene/builtinModels.gen.json "$$tmp_dir/builtinModels.gen.json"; \
	cp frontend/src/creative-scene/builtinPoses.gen.json "$$tmp_dir/builtinPoses.gen.json"; \
	cp frontend/src/creative-scene/timeline/keyframe_eval.gen.json "$$tmp_dir/keyframe_eval.gen.json"; \
	cp frontend/src/creative-scene/fixtures/optics.gen.json "$$tmp_dir/optics.gen.json"; \
	cp frontend/src/creative-scene/timeline/channels.gen.json "$$tmp_dir/channels.gen.json"; \
	cp frontend/src/creative-scene/rig/humanoid_rig.gen.json "$$tmp_dir/humanoid_rig.gen.json"; \
	cp -R frontend/src/creative-canvas/assets/builtin "$$tmp_dir/builtin"; \
	$(MAKE) generate || exit $$?; \
	cmp -s "$$tmp_dir/api.gen.go" backend/internal/platform/httpapi/api.gen.go \
		|| { echo "Go OpenAPI 生成物存在漂移" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/shootplanning.gen.go" backend/internal/shootplanning/httpcontract/api.gen.go \
		|| { echo "shootplanning Go OpenAPI 生成物存在漂移" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/tool_schemas.gen.go" backend/internal/creativecanvas/tool_schemas.gen.go \
		|| { echo "Tool OpenAPI 生成物存在漂移" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/schema.d.ts" frontend/src/api/schema.d.ts \
		|| { echo "TypeScript OpenAPI 生成物存在漂移" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/builtins.gen.json" frontend/src/creative-scene/builtins.gen.json \
		|| { echo "场景内置基础体清单存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/hdris.gen.json" frontend/src/creative-scene/hdris.gen.json \
		|| { echo "HDRI 目录存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/materials.gen.json" frontend/src/creative-scene/materials.gen.json \
		|| { echo "场景材质目录存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/builtinModels.gen.json" frontend/src/creative-scene/builtinModels.gen.json \
		|| { echo "内置模型清单存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/builtinPoses.gen.json" frontend/src/creative-scene/builtinPoses.gen.json \
		|| { echo "内置姿态清单存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/keyframe_eval.gen.json" frontend/src/creative-scene/timeline/keyframe_eval.gen.json \
		|| { echo "关键帧求值测试向量存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/optics.gen.json" frontend/src/creative-scene/fixtures/optics.gen.json \
		|| { echo "摄影器材目录存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/channels.gen.json" frontend/src/creative-scene/timeline/channels.gen.json \
		|| { echo "关键帧通道白名单存在漂移，运行 make generate" >&2; exit 1; }; \
	cmp -s "$$tmp_dir/humanoid_rig.gen.json" frontend/src/creative-scene/rig/humanoid_rig.gen.json \
		|| { echo "人形骨骼映射测试向量存在漂移，运行 make generate" >&2; exit 1; }; \
	diff -r "$$tmp_dir/builtin" frontend/src/creative-canvas/assets/builtin >/dev/null \
		|| { echo "内置资产缩略图存在漂移，运行 make generate" >&2; exit 1; }

# 本地 dev 库：单起 compose 的 postgres 服务（全容器模式见 docker-compose.yml 注释）
db-up:
	docker compose up -d --wait postgres

# schema 迁移手动入口（CMD-003）；服务启动时也会自动执行同一迁移
migrate-up:
	cd backend && go run ./cmd/migrate
