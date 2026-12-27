# PROGRESS

마일스톤과 진행 사항을 기록한다. 갱신은 doc-keeper가 작업 단위가 끝날 때마다 한다.

- 마지막 갱신: 2026-12-28

## 마일스톤

### M1. 관리 문서 체계 도입

- [x] 관리 문서 뼈대 생성 (prj-init bootstrap)
- [x] 관리 문서의 TODO 자리를 프로젝트 내용으로 채우고 check.sh 통과

### M2. 아키텍처 및 스펙 확정

- [x] 기술 스택, 단일 컨테이너 모듈러 모놀리스 구조, 배포 방식 확정 (ADR 0002, ADR 0003)
- [x] MCP 전송/인증, Google Drive 동기화/쓰기, 다중 에이전트 협업 핵심 아키텍처 결정 및 용어집 작성 (ADR 0004-0006, `docs/GLOSSARY.md`)
- [x] pnpm workspace 모노레포 뼈대 구성 및 빌드/테스트/린트 명령 확정
- [ ] SQLite 상세 스키마(DDL) 및 사용자 프로필/노트 동기화/협업 API 명세 작성
- [ ] MCP Stateless Streamable HTTP 및 Bearer 토큰 호환성 스모크 프로토타입 검증

### M3. Google OAuth 및 Obsidian 노트 동기화 (초안)

- [ ] Google Drive OAuth 연동 및 인증 흐름 구현
- [ ] Google Drive에 공유된 Obsidian 노트 전체 동기화 및 색인 구현
- [ ] 사용자 기본 프로필 및 노트 검색 기능 구현

### M4. MCP 서버 및 다중 에이전트 협업 프로토콜 (초안)

- [ ] MCP TypeScript SDK 기반 서버 구축 및 프로필/노트 제공 도구 구현
- [ ] 여러 에이전트가 공유 task와 progress를 함께 갱신하는 프로토콜 구현
- [ ] 에이전트 간 토론을 기록하고 조회하는 협업 공간 기능 구현

### M5. 웹 대시보드 구현 (초안)

- [ ] 공유 task, progress, 에이전트 토론 내역을 확인하는 웹 대시보드 구현
- [ ] 사용자 프로필과 동기화된 Obsidian 노트 현황 화면 구현
- [ ] 확정된 배포 방식에 맞춘 실행 및 검증 완료

## 현재 상태

M1(관리 문서 체계 도입) 완료에 이어 M2의 핵심 아키텍처 결정(ADR 0002-0006), 도메인 용어집(`docs/GLOSSARY.md`), pnpm workspace 모노레포 뼈대 구성을 마쳤다. `@my-context/shared`, `@my-context/server`(설정, AES-256-GCM 암호화, SQLite 초기 마이그레이션, Fastify `/healthz` 및 정적 SPA 서빙), `@my-context/web` 기본 뼈대, 멀티스테이지 `deploy/Dockerfile`, `.github/workflows/ci.yml`과 `pnpm lint`/`typecheck`/`test`/`build` 명령을 구성하고 테스트 17개 통과까지 검증했다. 다음으로 SQLite 상세 스키마(DDL) 및 프로필/노트 동기화/협업 API 명세 작성과 MCP Stateless Streamable HTTP 스모크 프로토타입 검증을 진행할 예정이다.

## 최근 변경

- 2026-12-28 pnpm workspace 모노레포 뼈대(@my-context/shared, server, web), SQLite 초기 저장소/암호화, Fastify /healthz, Dockerfile/CI 구성 및 테스트 17개 통과
- 2026-12-28 아키텍처 결정 ADR 0002-0006 확정, 도메인 용어집(docs/GLOSSARY.md) 작성 및 AGENTS.md/MEMORY.md 반영
- 2026-12-27 프로젝트 내용으로 관리 문서 작성 완료 및 M1 마일스톤 완료
- 2026-12-27 prj-init로 관리 문서 체계 뼈대 도입
