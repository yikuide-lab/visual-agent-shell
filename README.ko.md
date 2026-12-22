<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>커널을 전환할 수 있는 범용 시각화 코딩 에이전트 데스크톱입니다.</strong><br>
  <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b>를 실행 커널로 사용합니다.<br>
  여러 단계의 작업을 구성하는 <b>VAS 워크플로</b>와 논문 및 문서를 위한 <b>시각화 정독</b>을 제공합니다.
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
- **VAS 워크플로**: 여러 단계의 작업을 워크플로 그래프로 구성하며, 시각적 설계, 병렬 실행, 승인 게이트, 보고서 내보내기를 지원합니다. [VAS 워크플로](#vas-워크플로)를 참고하세요.
- **시각화 정독**: 3단 리더에서 논문과 문서를 읽고, 주석을 달고, 읽기 질문을 하며, 전문, 선택한 문단, 수식, 그림, 표에 대한 시각적 해설을 생성할 수 있습니다. [시각화 정독](#시각화-정독)을 참고하세요.
- **보안 경계**: 렌더러는 전체적으로 샌드박스에서 실행됩니다(`contextIsolation` + `sandbox:true`, Node 기능 없음). 커널 프로그램 이름은 실행기에 고정되어 있으며, 설정에서는 인수와 환경 변수만 추가할 수 있습니다. ACP 클라이언트의 파일 접근은 세션 디렉터리로 제한됩니다. 웹 서비스는 외부 인터페이스에서 수신 대기하지 않습니다.

<p align="center">
  <img src="docs/images/vas-session.png" alt="VAS 코딩 세션" width="960">
  <br>
  <sub>코딩 세션: 에이전트가 재고 모듈을 읽고 재고 가용성 검사를 추가한 뒤, 변경 내용을 차이 보기로 표시합니다.</sub>
</p>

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

## VAS 워크플로

워크플로는 VAS의 특징적인 기능입니다. 워크플로는 여러 단계로 이루어진 작업을 방향 그래프로 기술합니다. 각 단계는 자신이 의존하는 단계를 나열하며, 의존하는 단계가 끝난 단계는 설정된 동시 실행 한도 안에서 병렬로 실행할 수 있습니다. Workflow 커널은 VAS에 내장되어 있습니다. 엔진은 `resources/workflow-engine/`에 포함되어 있으며 `resources/workflow-agent.mjs`를 통해 실행됩니다. 항상 사용할 수 있고, 에이전트 CLI를 따로 설치할 필요가 없습니다.

워크플로 정의는 `apiVersion: workflow-wise/v1` 형식의 YAML을 사용합니다.

### 설계, 라이브러리, 템플릿

명령 팔레트에서 “워크플로”를 열면 워크플로 스튜디오로 들어갑니다. 각 페이지의 용도는 다음과 같습니다.

- **프로젝트 라이브러리**: 프로젝트에서 사용할 수 있는 워크플로를 관리합니다. 워크플로 이름을 클릭해 설계를 열거나, 템플릿에서 워크플로를 프로젝트에 추가합니다.
- **설계**: 시각적 캔버스에서 워크플로를 편집합니다. 단계를 배치하고, 의존 관계를 연결하고, 각 노드를 설정합니다. 설계 도우미는 자연어 설명을 바탕으로 워크플로 YAML을 생성하거나 수정할 수 있습니다.
- **실행**: 현재 실행의 흐름 구조와 각 단계의 상태를 확인합니다.
- **마켓**: AWF 마켓에서 공개 템플릿과 공유 워크플로를 둘러보고 로컬로 가져옵니다. 공개 항목은 로그인하지 않아도 둘러보고 가져올 수 있습니다.
- **노드 설정**: 모델 바인딩, 실패 처리 정책, 스크립트 실행 정책을 설정합니다.
- **협업**: 구성원을 초대하고 협업 워크플로 작업을 조율합니다.

프로젝트 워크플로는 프로젝트의 `.vca/workflows/`에 저장됩니다. 로컬 전역 라이브러리의 워크플로는 `userData/workflow-global/`에 저장되어 여러 프로젝트에서 다시 사용할 수 있습니다. 내장 템플릿은 `resources/workflow-templates/`에 함께 제공됩니다. 템플릿을 적용하면 해당 YAML이 프로젝트의 `.vca/workflows/`로 복사됩니다.

내장 템플릿에는 자동 코드 리뷰, 배포 파이프라인, 다중 모델 코드 리뷰, 다중 모델 코딩, 문서 검토와 수정, 문제 분석, 금융 문제 분석, 수산 양식 전문가 질의응답, 리소스 사용 예시, 감독자가 포함된 자체 피드백 흐름이 있습니다.

### 단계 유형

| 단계 유형 | 용도 |
| --- | --- |
| `script` | 셸 명령을 실행합니다. |
| `task` | 에이전트가 독립된 세션에서 작업을 수행하게 합니다. |
| `llm` | 언어 모델에 프롬프트를 보냅니다. |
| `approval` | 실행을 멈추고 사람의 결정을 기다립니다. |
| `sub_workflow` | 다른 워크플로를 하나의 단계로 실행합니다. |
| `use` | 워크플로에 선언된 도구나 MCP 작업을 호출합니다. |
| `doc_edit` | 수정 의견에 따라 문서를 수정합니다. |
| `collab_peer` | 협업 참여자와 작업 내용을 주고받습니다. |
| `knowledge` | 지식 베이스에서 정보를 검색합니다. 검색은 읽기 전용입니다. |

디자이너에서는 기능 도구 팔레트의 도구를 캔버스에 놓아 `use`, `knowledge` 또는 스킬 `task` 노드를 만들 수 있습니다. 모델을 LLM 노드에 끌어다 놓으면 그 모델이 해당 단계에서 이 컴퓨터가 사용할 모델로 저장됩니다.

### 실행과 공유 결과

- **의존 관계와 동시 실행**: 단계의 모든 의존 대상이 완료되거나 건너뛰어진 뒤에 그 단계가 실행됩니다. 실제 동시 실행 수는 워크플로, 조정자, 사용 가능한 리소스의 제한을 받습니다.
- **공유 비전(Shared vision)**: 각 단계는 해당 실행의 공유 비전을 통해 공유 상태를 교환합니다. 단계는 공유 상태에 필드를 병합하거나 텍스트를 덧붙일 수 있습니다. 이후 단계는 앞선 단계의 출력도 받습니다.
- **승인 게이트**: `approval` 단계는 결정이 제출될 때까지 게이트에서 멈춥니다. 실행은 그 결정에 따라 계속됩니다.
- **실패 처리**: 단계는 다시 시도할 수 있습니다. `on_failure` 정책에 따라 실행을 실패로 처리하거나, 해당 단계를 건너뛰거나, 보상 작업을 실행할 수 있습니다.
- **중단 지점부터 재개**: 실행이 실패한 뒤 실패한 단계부터 이어서 실행할 수 있습니다. 이미 성공한 단계는 건너뛰고, 공유 상태는 복원됩니다.
- **감독자와 동적 그래프**: 감독자는 진행 상황을 확인하고 아직 끝나지 않은 단계를 조정할 수 있습니다. 일반 모드는 정의된 단계에서 시작합니다. 시드 없는 동적 모드는 빈 그래프에서 시작하며, 감독자가 실행 중에 단계를 만듭니다.
- **모델 라우팅**: LLM 단계는 분야, 난이도, 역할을 선언할 수 있습니다. 워크플로 설정에서 이 선언을 모델에 연결하므로, 단계마다 작업에 맞는 모델을 사용할 수 있습니다.
- **작업 공간 격리**: `llm` 또는 `task` 단계는 독립된 작업 공간을 요청할 수 있습니다. Git 프로젝트에서는 해당 단계에 전용 Git worktree가 할당됩니다.
- **보고서 내보내기**: 워크플로 결과물은 Markdown, HTML, PDF, PNG로 내보낼 수 있습니다. HTML, PDF, PNG는 흰 바탕에 청록색 강조를 사용한 보고서 레이아웃을 사용합니다.

### 스크립트 실행 정책

스크립트 단계는 현재 사용자의 권한으로 셸 명령을 실행합니다. 스크립트 실행 정책은 세 가지입니다.

| 설정 | 동작 |
| --- | --- |
| `deny` | 스크립트 단계를 거부합니다. 신뢰할 수 없는 출처에서 가져온 워크플로에는 이 설정을 사용하세요. |
| `workspace-only` | 스크립트 단계를 허용하고 작업 디렉터리를 작업 공간 안으로 제한합니다. 기본값입니다. |
| `allow` | 스크립트 단계를 허용하고 작업 디렉터리를 제한하지 않습니다. |

`workspace-only`가 제한하는 것은 작업 디렉터리입니다. 프로세스를 격리하지 않으며, 명령이 수행할 수 있는 모든 파일 작업과 네트워크 작업을 제한하지도 않습니다.

워크플로 커널 규격은 [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md)에, 보고서 레이아웃은 [docs/workflow-report-document.md](docs/workflow-report-document.md)에 있습니다. 이 문서들은 중국어로 작성되어 있습니다.

<p align="center">
  <img src="docs/images/vas-workflow-design.png" alt="VAS 워크플로 설계" width="960">
  <br>
  <sub>워크플로 설계: 다중 모델 코드 리뷰가 변경 사항을 수집하고 보안, 품질, 설계 검토를 병렬로 실행한 뒤, 결과를 요약하여 승인을 기다립니다.</sub>
</p>

## 시각화 정독

시각화 정독은 원문을 보면서 논문과 문서를 이해하도록 돕습니다. 시작 페이지의 “정독” 또는 지식 베이스의 “논문 정독”에서 열 수 있습니다. 로컬 파일과 DOI 또는 arXiv로 지정한 논문을 정독 대기열에 추가할 수 있습니다.

### 리더

리더는 세 영역으로 나뉩니다.

- **목차**: 장과 절 사이를 이동하는 문서 목차입니다.
- **본문**: PDF 또는 Markdown 본문입니다.
- **오른쪽 패널**: 읽은 뒤 작성하는 카드, 주석, 읽기 도움, 도해입니다.

PDF 리더는 이중 언어 재배치, 주석이 포함된 PDF 내보내기, 어두운 테마와 눈 보호 테마를 지원합니다. 처리 진행 상황은 상단 표시줄에 나타나므로 문서를 준비하는 동안에도 계속 읽을 수 있습니다.

### 주석과 읽기 도움

- 텍스트를 선택하면 주석, 읽기 도움, 번역, 복사를 제공하는 도구 모음이 나타납니다.
- 문단과 절의 선택 영역에서는 설명, 요약, 번역을 사용할 수 있습니다.
- 읽기 도움 패널에서는 문서 전체에 관한 자주 쓰는 질문을 사용할 수 있습니다.
- 읽기 도움 답변에 있는 `[p12]`, `p12-b4` 같은 참조를 클릭하면 원문의 해당 위치로 돌아갈 수 있습니다.
- 문서를 바탕으로 읽은 뒤 작성하는 카드의 초안이 만들어집니다. 사용자가 확인하면 지식 베이스에 저장됩니다.

### 도해

도해는 문서에서 선택한 대상을 그림으로 바꾸어 원문 옆에 표시합니다. 도해는 리더 안에 표시됩니다.

| 대상 | 기본 도해 | 다른 도해 |
| --- | --- | --- |
| 문서 전체 | 논증 흐름 | 장 구조, 개념 관계 |
| 절 | 절 안의 논증 연결 | 요점의 계층 |
| 선택한 문단 또는 선택한 텍스트 | 논증 단계. 원문에 뚜렷한 비교 표현이 있으면 대조 | 개념 분해, 대조 |
| 연속된 여러 문단 | 문단 사이의 관계 | 논증 단계 |
| 수식 | 기호 분해 | 유도 단계 |
| 그림 | 그림 읽기 | — |
| 표 | 대조 | — |

- **문서 전체**: 상단 표시줄이나 읽기 도움 패널의 “전문 도해”를 사용합니다.
- **선택한 텍스트, 문단, 절, 여러 문단 범위**: 선택 영역 도구 모음의 “도해”를 사용합니다.
- **수식, 그림, 표**: 해당 영역을 클릭하면 열리는 메뉴의 “도해”를 사용합니다.

도해는 오른쪽 패널의 “도해” 탭에 표시됩니다. 그림의 요점은 원문을 근거로 합니다. 원문에 직접 쓰여 있지 않은 내용에는 “추론”이라고 표시됩니다. 노드, 기호, 단계, 출처 표시에서 원문으로 돌아갈 수 있습니다. 클릭하면 본문이 해당 위치로 이동하고 그 위치가 잠시 강조됩니다.

프롬프트 템플릿은 대상과 도해 유형에 따라 자동으로 선택됩니다. 결과는 문서별로 로컬에 저장됩니다. 같은 대상과 같은 도해 유형을 다시 요청할 때 원문이 바뀌지 않았다면 저장된 결과가 표시됩니다. 도해를 텍스트로 복사하거나 해당 문서의 노트에 저장할 수 있습니다.

시각화 정독의 설계는 [docs/study-visual-reading.md](docs/study-visual-reading.md)에, 학습 기능은 [docs/learning.md](docs/learning.md)에 설명되어 있습니다. 이 문서들은 중국어로 작성되어 있습니다.

<p align="center">
  <img src="docs/images/vas-study-reading.png" alt="VAS 시각화 정독" width="960">
  <br>
  <sub>시각화 정독: 목차, 본문, 수식, 표를 함께 표시하고 측면 패널에서 읽기를 지원합니다.</sub>
</p>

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
