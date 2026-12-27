# AGENTS.md

my-context에서 작업하는 모든 에이전트(Claude Code, Antigravity, Codex 등)가 따르는 규칙의 정본이다. 사람용 안내는 README.md에 있다.

## 목적

my-context는 개인의 기본 프로필과 Google Drive(OAuth)에 연동된 Obsidian 노트를 MCP 서버로 여러 AI 에이전트에 제공하는 개인용 컨텍스트 허브다.
여러 에이전트가 공동 작업(task)과 진행 상태(progress)를 함께 갱신하며 토론하는 협업 공간과, 사용자가 노트와 첨부 문서(이미지/PDF)를 조회 및 검색하는 웹 대시보드를 함께 제공한다.
단일 Docker 컨테이너(`linux/amd64`)의 pnpm workspace 모노레포(Node.js 22 + TypeScript + Fastify + `better-sqlite3` WAL/FTS5 + React/Vite/Tailwind)로 구성하며 GitHub Actions(GHCR)와 Doppler 호스트 주입으로 홈서버에 배포한다(ADR 0002-0006).

## 명령어

- `bash ~/.claude/skills/prj-docs/scripts/check.sh [--quiet]`: 관리 문서 형식과 자동 생성 구간을 검사한다. Antigravity는 `~/.gemini/config/skills/prj-docs/scripts/check.sh`를 쓴다. pre-commit 훅이 자동으로 실행하고, 작업 단위를 끝내기 전에 직접 돌려 통과시킨다.
- `bash ~/.claude/skills/prj-docs/scripts/sync-docs.sh [--check]`: 자동 생성 구간(ADR 목차)을 갱신하거나 검사한다. Antigravity 경로는 위와 같은 방식이다.
- 위 스크립트는 prj-docs 스킬이 원본이고 전역에 링크해 쓴다. 프로젝트에 복사하지 않는다.
- 모노레포 검증 및 빌드: `pnpm install` 후 `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`를 실행한다. `pnpm typecheck`와 `pnpm test`는 `@my-context/shared`를 자동 선행 빌드하므로 별도 선행 빌드 없이 깨끗한 체크아웃에서 바로 실행할 수 있다.
- 로컬 개발 서버: `pnpm dev`로 서버(`packages/server`)와 웹(`packages/web`)을 함께 실행한다. SQLite 테스트는 `:memory:` DB를 쓰므로 별도 외부 환경 변수 없이 동작한다.

## 세션 시작 시 먼저 읽을 것

1. `docs/MEMORY.md`: 사용자 선호와 지속되는 맥락
2. `docs/PROGRESS.md`: 마일스톤과 현재 상태
3. 작업과 관련된 ADR (`docs/ADR.md`의 목차에서 찾는다)

## 문서 배치

AGENTS.md, README.md, CLAUDE.md만 루트에 두고 나머지 관리 문서는 `docs/` 아래에 둔다.

```
AGENTS.md, README.md, CLAUDE.md   루트 문서 (CLAUDE.md는 "@AGENTS.md" 한 줄 포인터)
docs/ADR.md, docs/adr/NNNN-slug.md   결정 기록 (목차와 상세)
docs/PROGRESS.md, docs/MEMORY.md     진행 사항, 공유 기억
docs/GLOSSARY.md                     도메인 용어집
.agents/docs-system/docs.conf, .agents/docs-system/check.d/  프로젝트 소유 설정과 검사 확장
.githooks/pre-commit                 커밋 전 검사 훅 등록 (전역 스킬의 check.sh 실행)
.agents/hooks.json                   Stop 훅 등록 (Antigravity)
.claude/settings.json                Stop 훅 등록 (Claude Code)
.gemini/settings.json                Gemini CLI가 AGENTS.md를 읽게 하는 설정
```

- 정본은 AGENTS.md 하나다. CLAUDE.md는 `@AGENTS.md` 한 줄로 두고 내용을 더하지 않는다.
- 도메인 용어집은 `docs/GLOSSARY.md`에 둔다. 루트에 GLOSSARY.md를 두지 않는다.
- 검사 스크립트(prj-docs 스킬)와 doc-keeper 서브에이전트는 전역에 링크해 쓴다. 프로젝트에는 훅 등록만 둔다.
- 검사 동작은 프로젝트 소유 설정인 `.agents/docs-system/docs.conf`와 `.agents/docs-system/check.d/`로 바꾼다.

## 스킬 위치

- 이 프로젝트 전용 스킬의 정본은 `.agents/skills/<name>/`이다. `.claude/skills/<name>`은 `../../.agents/skills/<name>`을 가리키는 상대 symlink로 둔다.
- 사용자 전역 스킬(`~/.claude/skills`, `~/.gemini/config/skills`, `~/.agents/skills`)은 프로젝트에 복사하거나 링크하지 않는다.

## 작업 흐름

- 모든 작업은 워크트리에서 한다: `git worktree add .worktrees/<접두어>/<이름> -b <접두어>/<이름> main`. 접두어는 `feat/`, `fix/`, `docs/`, `chore/` 중 하나다.
- main 체크아웃은 병합과 push에만 쓰고 직접 수정하지 않는다.
- 예외: 커밋이 하나도 없는 빈 저장소의 최초 초기화는 현재 체크아웃에서 한다 (ADR 0001).
- 커밋은 논리 단위로 나눈다. 한 커밋에 한 목적만 담는다.
- 커밋 형식은 `<type>: <한국어 제목>`이다. type은 feat, fix, docs, chore, refactor, test 중 하나다. 도구가 지정한 Co-Authored-By 줄은 본문 끝에 붙인다.
- 작업 단위가 끝나면 `git remote`로 원격을 확인한다. 원격이 있으면 브랜치를 push하고, main 체크아웃에서 fast-forward로 병합한 뒤 main을 push한다. 원격이 없으면 로컬 fast-forward 병합까지만 한다.
- main이 앞서 있으면 워크트리에서 먼저 rebase한다.
- 병합이 끝난 워크트리와 브랜치는 정리한다.

## 병렬 작업 (서브에이전트)

- 병렬로 나눌 수 있는 작업은 반드시 서브에이전트로 병렬 진행한다.
- 수정할 파일 범위가 겹치지 않고 서로의 결과에 의존하지 않을 때 나눈다. 같은 파일을 고치거나 선행 의존이 있으면 순서대로 한다.
- 서브에이전트마다 워크트리와 브랜치를 따로 쓴다. 오케스트레이터가 먼저 만들어 절대 경로를 넘긴다.
- 서브에이전트는 자기 브랜치에 논리 단위로 커밋하고 원격이 있으면 push한다.
- 관리 문서(AGENTS.md, README.md, docs/)는 서브에이전트가 직접 수정하지 않는다. 오케스트레이터와 doc-keeper가 맡는다.
- 병합은 오케스트레이터가 한다. 첫 브랜치는 바로 fast-forward하고 나머지는 차례로 rebase한 뒤 fast-forward한다.
- 공유할 형식이나 규약은 시작 전에 하나의 계약으로 정해 모두에게 똑같이 준다.

## 관리 문서 자가 갱신

관리 문서는 AGENTS.md, README.md, CLAUDE.md, `docs/` 아래 문서 전부다. 코드나 구조를 바꾸는 작업은 관련 문서를 같은 브랜치에서 함께 갱신해야 끝난 것이다.

1. 검사: 전역 스킬의 `check.sh`가 문서 형식과 자동 생성 구간의 최신 여부를 검사한다. 호출 경로는 명령어 절에 있다.
2. 훅: pre-commit 훅이 check.sh를 돌린다. Claude Code와 Antigravity는 Stop 훅이 종료 전에 check.sh 실패나 PROGRESS 미갱신을 감지해 doc-keeper 호출을 요구한다. 전역에 스킬이 링크되어 있지 않으면 훅은 조용히 통과한다. 일시 해제는 환경변수 `MY_SKILLS_SKIP_DOC_HOOK=1`이다. 훅이 없는 도구는 pre-commit 훅과 이 규칙에 기댄다.
3. doc-keeper: 작업 단위가 끝나면 doc-keeper 서브에이전트를 호출한다. 이 서브에이전트는 전역에 있으며 prj-docs 스킬과 함께 링크된다. PROGRESS 갱신, 자동 생성 구간 동기화, MEMORY 정리를 맡고 `docs:` 커밋을 남긴다. push는 호출한 쪽이 한다.

## ADR

- 구조, 규약, 워크플로, 도구 선택 같은 결정은 ADR로 남긴다. 결정과 근거는 ADR에만 적는다.
- 파일명은 `docs/adr/NNNN-slug.md` (4자리 순번, 빠짐없이 연속). 형식은 `docs/adr/0001-adopt-project-doc-system.md`를 따른다: 상태, 날짜, 맥락, 결정, 결과, 대안.
- 상태는 `proposed`, `accepted`, `deprecated`, `superseded by NNNN` 중 하나다.
- accepted가 된 ADR은 본문을 고치지 않는다. 결정이 바뀌면 새 ADR을 쓰고 이전 ADR의 상태 줄만 `superseded by NNNN`으로 바꾼다.
- 목차(`docs/ADR.md`)의 표는 전역 스킬의 `sync-docs.sh`가 만든다.

## 진행 사항과 기억

- `docs/PROGRESS.md`: 마일스톤 체크리스트, 현재 상태, 최근 변경(최대 20줄). 상태와 할 일만 적는다. 갱신은 doc-keeper가 한다.
- `docs/MEMORY.md`: 대화에서 나온 지속 사실(선호, 정정, 맥락). 대화 맥락을 가진 메인 세션만 항목을 추가한다. 서브에이전트와 doc-keeper는 추가하지 않는다.
- MEMORY 항목 형식: `- [YYYY-MM-DD] [user|feedback|project|reference] 내용 (Why: ..., How to apply: ...)`.
- MEMORY에 비밀값과 개인 식별 정보를 쓰지 않는다. 결정은 ADR, 상태는 PROGRESS에 적는다.

## 활용 스킬

- 계획이나 결정을 끝까지 캐물어 다듬고 싶을 때는 `/grilling`
- 사용자가 직접 인터뷰로 계획이나 설계를 단단하게 만들고 싶을 때는 `/grill-me`를 쓰도록 사용자에게 안내한다
- 인터뷰하면서 ADR과 용어집을 함께 만들어 갈 때는 `/grill-with-docs`를 쓰도록 사용자에게 안내한다
- 명세가 있는 여러 단계 작업을 코드 전에 구현 계획으로 쓸 때는 `/superpowers:writing-plans` (superpowers 스킬과 프로젝트 규칙이 어긋나면 AGENTS.md를 따른다)
- 명세나 작업 단위를 구현할 때는 `/implement`를 쓰도록 사용자에게 안내한다
- 테스트를 먼저 쓰며 기능을 만들거나 버그를 고칠 때는 `/tdd`
- 기준점 이후의 변경을 코드 표준과 명세 두 축으로 검토할 때는 `/code-review`
- 리뷰 피드백을 받아 반영하기 전에 타당성을 검증할 때는 `/superpowers:receiving-code-review`
- 완료, 수정, 통과를 주장하거나 커밋을 만들기 전에 검증 명령을 돌려 확인할 때는 `/superpowers:verification-before-completion`
- 재현이 어렵거나 원인을 모르는 버그와 성능 저하를 추적할 때는 `/diagnosing-bugs`
- 모듈 인터페이스를 설계하거나 경계를 어디에 둘지 정할 때는 `/codebase-design`
- 코드베이스에서 구조를 깊게 만들 기회를 찾아 보고서로 볼 때는 `/improve-codebase-architecture`를 쓰도록 사용자에게 안내한다
- ADR을 남길지 판단하는 기준과 용어집 정리가 필요할 때는 `/domain-modeling` (문서 형식은 이 프로젝트 규칙을 따른다)
- 신뢰할 수 있는 1차 자료로 기술 질문을 조사해 문서로 남길 때는 `/research`
- 설계 질문에 답하려고 버릴 프로토타입을 만들 때는 `/prototype`
- 스킬이나 AGENTS.md, CLAUDE.md를 만들거나 고칠 때는 `/writing-for-agents`
- Google OAuth 자격 증명 등록이나 인프라 준비처럼 사람이 직접 해야 하는 단계를 안내 스크립트로 만들 때는 `/wizard`
- 현재 대화를 다른 에이전트가 이어받을 인계 문서로 압축할 때는 `/handoff`를 쓰도록 사용자에게 안내한다
- 웹 대시보드 등 새 UI를 만들거나 기존 UI의 시각 방향을 바꿀 때는 `/frontend-design`
- 웹 대시보드 페이지, 컴포넌트, 접근성, 반응형 레이아웃을 설계하거나 검토할 때는 `/ui-ux-pro-max`
- 화면이나 흐름을 새로 설계할 때는 `ux-proposer` 다음 `ui-proposer` 순으로 서브에이전트를 호출한다
- 화면이나 흐름을 만들거나 바꾼 뒤에는 `ux-reviewer`와 `ui-reviewer` 서브에이전트를 병렬로 호출한다
- 구조나 큰 설계를 바꾸기 전에는 `architect` 서브에이전트를 호출한다
- 설계안이나 구조 변경을 확정하기 전이나 구현된 구조를 점검할 때는 `architecture-reviewer` 서브에이전트를 호출한다
- 확정된 설계안이나 명세를 구현할 때는 `coder` 서브에이전트를 호출한다 (워크트리는 오케스트레이터가 만들어 절대 경로를 넘긴다)
- 구현이 끝난 뒤에는 `code-reviewer` 서브에이전트를 호출한다

## 출력 규칙

코드, 주석, 문서, 커밋 메시지 모두에 적용한다.

- 엠 대시(U+2014)와 가운뎃점(U+00B7)을 쓰지 않는다. 대시가 필요하면 하이픈(-), 나열은 쉼표나 슬래시를 쓴다. 키보드로 직접 입력할 수 없는 기호는 쓰지 않는다.
- 마크다운 강조(`**`)는 정말 중요한 곳에만 쓴다.
- 문서와 커밋 제목은 한국어로 쓴다. 파일명과 식별자는 영문 kebab-case다.
- 입력 프롬프트 내용을 산출 문서에 그대로 옮기지 않는다.
- 검증이 필요하면 가능한 한 헤드리스 환경에서 한다.
