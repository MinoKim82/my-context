# 0001. 프로젝트 문서 체계 도입

- 상태: accepted
- 날짜: 2026-12-27

## 맥락

my-context 프로젝트는 여러 에이전트 도구(Claude Code, Antigravity 등)와 사람이 함께 작업한다. 규칙과 결정과 진행 상황이 대화나 개인 설정에만 있으면 세션이 바뀔 때마다 사라지고, 도구마다 규칙이 어긋난다. 문서를 쓰는 규칙만 있고 갱신을 강제하는 장치가 없으면 문서는 코드보다 먼저 낡는다.

## 결정

- 에이전트 지침의 정본은 `AGENTS.md` 하나다. `CLAUDE.md`는 `@AGENTS.md` 한 줄 포인터로 두고, Gemini CLI는 `.gemini/settings.json`으로 `AGENTS.md`를 읽게 한다. Antigravity, Codex, Cursor, Copilot은 `AGENTS.md`를 직접 읽는다.
- 관리 문서는 `AGENTS.md`, `README.md`, `CLAUDE.md`만 루트에 두고 나머지는 `docs/` 아래에 둔다 (ADR, PROGRESS, MEMORY, 필요 시 GLOSSARY).
- 결정은 `docs/adr/`에 한국어 4개 절(맥락, 결정, 결과, 대안)과 상태, 날짜로 기록한다. 진행 사항은 `docs/PROGRESS.md`, 대화에서 나온 지속 사실은 `docs/MEMORY.md`에 둔다.
- 문서는 자가 갱신한다. prj-docs 스킬의 `check.sh`가 형식을 검사하고, pre-commit 훅과 Stop 훅이 이를 강제하며, 작업 단위가 끝나면 doc-keeper 서브에이전트를 호출한다.
- 스킬과 doc-keeper를 전역으로 링크해 쓰고 프로젝트에는 훅 등록만 둔다. 스크립트는 prj-docs 스킬이, 서브에이전트 정의는 my-skills 저장소의 `agents/`가 유일한 원본이며 프로젝트에 복사하지 않는다. 프로젝트 소유 설정은 `.agents/docs-system/docs.conf`와 `.agents/docs-system/check.d/`에 둔다.
- Claude Code와 Antigravity는 규칙, 스킬, 서브에이전트, Stop 훅까지 항상 완전하게 지원한다. 그 밖의 도구는 `AGENTS.md`와 `.agents/skills`로만 지원한다.
- 모든 작업은 `.worktrees/<접두어>/<이름>` 워크트리에서 하고 논리 단위로 커밋한다. 원격이 있으면 브랜치를 push한 뒤 fast-forward로 병합하고 main을 push한다. 예외로, 커밋이 하나도 없는 빈 저장소의 최초 초기화는 워크트리를 만들 수 없으므로 현재 체크아웃에서 한다. 커밋이 있는 저장소는 `.worktrees/chore/init-docs` 워크트리에서 도입한다.
- 이 프로젝트는 기존 커밋이 있는 저장소이므로 기본 규칙에 따라 `.worktrees/chore/init-docs` 워크트리에서 도입했고, 문서 체계의 기본값 변경 사항은 없다.

## 결과

- 규칙을 고칠 때는 항상 `AGENTS.md`만 고친다. `CLAUDE.md`에 내용을 더하면 규칙 위반이며 check.sh가 잡는다.
- 스크립트 사본이 없으므로 스킬 원본을 고치면 모든 프로젝트에 바로 반영된다. 반대로 스킬이 전역에 링크되어 있지 않은 환경에서는 훅이 동작하지 않는다.
- 코드나 구조를 바꾸는 작업은 같은 작업 단위에서 문서를 갱신해야 끝난다. 그만큼 한 작업의 비용이 늘지만, 세션이 바뀌어도 맥락이 유지된다.
- 훅이 없는 도구는 pre-commit 훅과 문서 규칙에만 의존하므로 Stop 훅의 보호를 받지 못한다.
- 워크트리를 쓰므로 작업마다 준비 단계가 하나 늘고, 워크트리에는 추적 파일만 있으므로 무시되는 설정 파일은 따로 준비해야 한다.

## 대안

- `CLAUDE.md`에 정본을 두고 `AGENTS.md`를 포인터로 한다: 여러 도구가 읽는 표준 이름이 정본이 되는 편이 낫다고 보아 채택하지 않았다.
- 도구마다 규칙 파일을 따로 둔다(GEMINI.md 등): 내용이 어긋나기 쉬워 채택하지 않았다.
- 문서 갱신을 사람의 기억에 맡긴다: 낡은 문서가 쌓이기 쉬워 검사와 훅으로 강제한다.
- main에서 직접 작업한다: 병렬 작업과 미완성 변경이 서로 부딪히므로 채택하지 않았다.
