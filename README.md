# my-context

개인용 컨텍스트 허브다. 기본 프로필과 Google Drive(OAuth)에 둔 Obsidian 노트를 MCP 서버로 여러 AI 에이전트에 연결하고, 에이전트들이 공유 작업과 진행 상황을 갱신하며 토론하는 협업 공간과 웹 대시보드를 함께 제공한다.

## 시작하기

```bash
pnpm install
pnpm dev
```

## 개발

- 작업과 에이전트 운영 규칙은 [AGENTS.md](AGENTS.md)에 있다.
- 설계 결정은 [docs/ADR.md](docs/ADR.md), 도메인 용어는 [docs/GLOSSARY.md](docs/GLOSSARY.md), 진행 사항은 [docs/PROGRESS.md](docs/PROGRESS.md)에 있다.
- 검증 명령: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`
- 커밋 전에 pre-commit 훅이 관리 문서를 자동으로 검사한다. 훅은 전역에 링크된 prj-docs 스킬의 `check.sh`를 쓰므로 먼저 스킬을 설치해야 동작한다.

## 라이선스

미정

