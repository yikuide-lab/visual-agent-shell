<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>커널을 전환할 수 있는 범용 시각화 코딩 에이전트 데스크톱입니다.</strong><br>
  <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b>를 실행 커널로 사용합니다.
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <a href="README.md">English</a> · <strong>한국어</strong> · <a href="README.ja.md">日本語</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational" alt="platform">
  <a href="https://github.com/the-shop/mitnc/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/kernels-4%2B%20switchable-4D6BFE" alt="kernels">
</p>

## 소개

코딩 에이전트 CLI를 시각적인 데스크톱 애플리케이션으로 바꿔 주는 Electron 데스크톱 셸입니다.

- **전환 가능한 커널**: 같은 인터페이스에서 pi / dsh / Kimi CLI / OpenCode CLI와 내장 Mock 데모 커널 사이를 자유롭게 전환할 수 있습니다. 각 커널은 프로젝트 디렉터리에서 독립된 하위 프로세스로 실행되며, 데스크톱 셸이 전체 수명 주기를 관리합니다.
- **통합 프로토콜**: 모든 커널의 이벤트를 하나의 모델(`src/shared/protocol.ts`)로 정규화합니다. 스트리밍 메시지, 사고 과정, 도구 호출 카드, 계획(Plan), 권한 요청이 포함됩니다. 렌더러는 통합 프로토콜만 사용하며 커널 간 차이를 알 필요가 없습니다.
- **시각화**: 대화 흐름, diff 보기가 포함된 도구 카드, 계획 진행률, 권한 대화 상자, 커널 원본 로그 패널을 제공합니다.
- **보안 경계**: 렌더러는 전체적으로 샌드박스에서 실행됩니다(`contextIsolation` + `sandbox:true`, Node 기능 없음). 커널 프로그램 이름은 실행기에 고정되어 있으며, 설정에서는 인수와 환경 변수만 추가할 수 있습니다. ACP 클라이언트의 파일 접근은 세션 디렉터리로 제한됩니다. 웹 서비스는 외부 인터페이스에서 수신 대기하지 않습니다.

## 지원 커널

| 커널 | 연결 프로토콜 | 실행 명령 | 상태 감지 |
| --- | --- | --- | --- |
| [pi](https://github.com/badlogic/pi-mono) | pi RPC(stdio를 통한 JSONL) | `pi --mode rpc` | PATH에서 자동 감지 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | ACP v1 | `dsh --profile acp` | PATH에서 자동 감지 |
| [Kimi CLI](https://moonshotai.github.io/kimi-code/) | ACP v1 | `kimi acp` | PATH에서 자동 감지 |
| [OpenCode](https://opencode.ai) | ACP v1 | `opencode acp --cwd <dir>` | PATH에서 자동 감지 |
| [Google Antigravity (agy)](https://antigravity.google) | ACP v1 | `agy-acp` 또는 `agy acp` | PATH에서 자동 감지 |
| Workflow(VAS 엔진) | ACP + 워크플로 확장 | `node resources/workflow-agent.mjs` | 항상 사용 가능(내장 엔진, dsh 불필요) |
| 직접 연결 모델(llm) | Host LLM | (CLI를 실행하지 않음) | 사용 가능한 요금제가 있을 때 사용 가능 |
| 사용자 지정 ACP | ACP v1 | 설정에 등록(허용 목록의 program + args) | program 기준으로 감지 |

커널이 설치되어 있지 않으면 사이드바에 “설치되지 않음”과 설치 안내가 표시됩니다. 설치된 커널로는 바로 새 세션을 만들 수 있습니다. 연결 방법은 [docs/kernel-integration.md](docs/kernel-integration.md)를, 워크플로 전용 커널 규격은 [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md)를 참고하세요. 이 문서들은 중국어로 작성되어 있습니다.

## 빠른 시작

### 설치 패키지

명령 하나로 패키지를 만들 수 있습니다. 결과물은 `release/`에 생성됩니다. 가능하면 **대상 플랫폼의 컴퓨터**에서 빌드하세요.

```bash
# Linux(기본값: deb + rpm)
npm run dist:linux
npm run dist:linux:deb
npm run dist:linux:rpm             # rpmbuild 필요, Debian: apt install rpm

# macOS(기본값: dmg)
npm run dist:mac
npm run dist:mac:zip

# Windows(기본값: NSIS .exe, Git Bash 또는 PowerShell)
npm run dist:win
npm run dist:win:portable
.\scripts\dist-win-release.ps1     # 네이티브 PowerShell

USE_MIRROR=1 npm run dist:linux    # 중국 내 Electron 미러(macOS/Windows 스크립트도 지원)
SKIP_BUILD=1 npm run dist:mac      # 이미 빌드했다면 컴파일 건너뛰기
```

동일한 수동 명령: `npm run build && npx electron-builder --linux deb rpm`(또는 `--mac dmg` / `--win nsis`).

설치 예: Linux에서는 `sudo apt install ./release/*.deb`를 실행합니다. macOS에서는 `.dmg`를 열고 앱을 Applications로 끌어다 놓습니다. Windows에서는 `*Setup*.exe`를 실행합니다. 설치 후 애플리케이션 메뉴에서 실행하거나 `visual-agent-shell`을 실행합니다.

> 중국 내 네트워크: `ELECTRON_MIRROR`와 `ELECTRON_BUILDER_BINARIES_MIRROR`를 npmmirror로 지정하거나 `USE_MIRROR=1`을 사용하세요.
> macOS 배포 시에는 직접 codesign과 notarize를 진행하는 것이 좋습니다. 서명되지 않은 패키지는 로컬 시험용으로만 적합합니다.

### 소스에서 실행

```bash
pnpm install
npm run build          # 메인 프로세스와 렌더러 컴파일
npm start              # 데스크톱 애플리케이션 시작
```

개발 모드(렌더러 핫 리로드):

```bash
npm run dev
```

검증 및 테스트:

```bash
npm test               # 단위 테스트 + 커널 어댑터 종단 간 테스트
npm run typecheck      # 두 tsconfig의 타입 검사
npm run smoke:acp      # 실제 커널에 대한 ACP 스모크 테스트(opencode / kimi)
npm run smoke:pi       # 실제 pi에 대한 RPC 스모크 테스트
npm run dist:dir       # 설치 프로그램으로 만들지 않은 디렉터리 형태로 패키징
```

> 중국 내 네트워크에서는 `ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm rebuild electron`으로 Electron을 설치할 수 있습니다.

## 아키텍처 개요

```
+-------------------------------------------------- Electron --------------------------------------------------+
|  Renderer (React, sandboxed)                                                                                 |
|    Unified event stream <-- ipcRenderer.on(agent:event) --------------+                                      |
|  Preload (contextBridge: allowlisted API)                             |                                      |
|  Main                                                                 |                                      |
|    SessionManager --> KernelAdapter ----------------------------------+                                      |
|        |                  +-- AcpKernelAdapter (kimi/dsh/opencode/mock)                                      |
|        |                  +-- PiKernelAdapter   (pi)                                                         |
|    launch-kernel.ts (the only spawn point: fixed program name + argument array + shell:false)                |
+--------------------------------------------------------------------------------------------------------------+
```

그림 속 표기:

- Unified event stream: 통합 이벤트 스트림
- allowlisted API: 허용 목록 API
- the only spawn point: fixed program name + argument array + shell:false: 유일한 spawn 지점: 고정 프로그램 이름 + 인수 배열 + shell:false

자세한 설계는 [docs/architecture.md](docs/architecture.md)를 참고하세요. 이 문서는 중국어로 작성되어 있습니다.

## 플러그인

VAS 플러그인은 `vca-plugin.json`을 포함하는 **정적 리소스 패키지**이며, Skills, MCP 설정, commands 메타데이터를 담습니다. 메인 프로세스는 패키지 안의 JavaScript를 **실행하지 않습니다**. 설치 위치는 애플리케이션의 `userData/plugins/<name>/`입니다.

- 규격: [docs/plugin-spec.md](docs/plugin-spec.md)
- JSON Schema: [schemas/vca-plugin.schema.json](schemas/vca-plugin.schema.json)
- 최소 예제: [examples/demo-plugin/](examples/demo-plugin/)
- LayerFS 정적 예제(Skill + slash, 실행 가능한 페이로드 없음): [examples/layerfs-plugin/](examples/layerfs-plugin/)

## 프로젝트 독립성

이 프로젝트는 독립적인 커뮤니티 구현입니다. DeepSeek, Moonshot AI, OpenCode, pi의 각 상위 프로젝트와 소속 또는 보증 관계가 없습니다.

## 라이선스

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). 자세한 내용은 [the-shop/mitnc](https://github.com/the-shop/mitnc)를 참고하세요.

서드파티 의존성과 함께 포함된 서드파티 파일은 각자의 라이선스를 따릅니다.
