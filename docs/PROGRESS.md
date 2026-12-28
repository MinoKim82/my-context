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
- [x] MCP Stateless Streamable HTTP 및 Bearer 토큰 호환성 스모크 프로토타입 검증

### M3. Google OAuth 및 Obsidian 노트 동기화 (초안)

- [x] Google Drive OAuth 연동 및 인증 흐름 핵심 서비스 구현 (`auth` 모듈: OAuth/토큰/세션/에이전트 토큰)
- [x] Google Drive에 공유된 Obsidian 노트 전체 동기화 및 색인 구현 (`vault` 모듈: Drive REST v3 어댑터, Changes API 증분 동기화/폴더 트리 추적, Write-through 낙관적 잠금, 온디맨드 자산 디스크 캐시)
- [x] 사용자 기본 프로필 및 핀 노트 관리 서비스 구현 (`profile` 모듈)
- [x] Obsidian 노트 검색 기능 구현 (`vault` 모듈: FTS5 전문 검색, 위키링크 해석)

### M4. MCP 서버 및 다중 에이전트 협업 프로토콜 (초안)

- [x] MCP TypeScript SDK 기반 서버 구축 및 프로필/노트/협업 리소스(4종) 및 도구(16종) 구현 (스코프 격리, 구조화 오류, `buildApp` 통합 배선)
- [x] 여러 에이전트가 공유 task와 progress를 함께 갱신하는 프로토콜 서비스 구현 (`collab` 모듈)
- [x] 에이전트 간 토론을 기록하고 조회하는 협업 공간 서비스 구현 (`collab` 모듈)

### M5. 웹 대시보드 구현 (초안)

- [x] 웹 대시보드용 REST API(`/api/*`), Drive 증분 동기화 스케줄러, SQLite 백업 CLI 구현
- [ ] 공유 task, progress, 에이전트 토론 내역을 확인하는 웹 대시보드 구현
- [ ] 사용자 프로필과 동기화된 Obsidian 노트 현황 화면 구현
- [ ] 확정된 배포 방식에 맞춘 실행 및 검증 완료

## 현재 상태

Wave 3 구현, 코드 리뷰 보완 및 통합 검증을 완료해 M4(MCP 서버 및 다중 에이전트 협업 프로토콜)를 모두 마쳤고 M5의 백엔드 기반까지 준비했다. MCP 서버는 전체 리소스 4종과 도구 16종, 에이전트 스코프 격리 및 구조화 오류 처리를 지원하며 `buildApp`에 `profile`, `vault`, `collab` 서비스가 통합 연결되었다. 함께 구현한 REST API(`/api/*`), Drive 증분 동기화 스케줄러, SQLite 백업 CLI까지 포함해 통합 검증(`pnpm lint`, `pnpm typecheck`, `pnpm test` 10개 파일 88개 통과, `pnpm build`)을 통과했다. 다음으로 React 기반 웹 대시보드 화면 구현과 홈서버 배포 검증을 진행할 예정이다.

## 최근 변경

- 2026-12-28 Wave 3 완료: MCP 전체 리소스 4종/도구 16종(스코프 격리, 구조화 오류), REST API(`/api/*`), Drive 증분 동기화 스케줄러, SQLite 백업 CLI, `buildApp` 통합 배선 구현 및 검증 완료 (테스트 10개 파일 88개 통과)
- 2026-12-28 Wave 2 vault 모듈(Drive REST v3, Changes API 증분 동기화, FTS5 검색, 위키링크, Write-through 잠금, 자산 캐시) 구현, 리뷰 보완 및 통합 검증 완료 (테스트 8개 파일 73개 통과)
- 2026-12-28 Wave 1 핵심 서비스 모듈(auth, profile, collab) 구현, 리뷰 보완 및 통합 검증 완료 (테스트 7개 파일 59개 통과)
- 2026-12-28 Stateless MCP Streamable HTTP /mcp 라우트, DB Bearer 토큰 인증, whoami 스모크 도구 구현 및 통합 테스트 검증 완료 (전체 테스트 25개 통과)
- 2026-12-28 pnpm workspace 모노레포 뼈대(@my-context/shared, server, web), SQLite 초기 저장소/암호화, Fastify /healthz, Dockerfile/CI 구성 및 테스트 17개 통과
- 2026-12-28 아키텍처 결정 ADR 0002-0006 확정, 도메인 용어집(docs/GLOSSARY.md) 작성 및 AGENTS.md/MEMORY.md 반영
- 2026-12-27 프로젝트 내용으로 관리 문서 작성 완료 및 M1 마일스톤 완료
- 2026-12-27 prj-init로 관리 문서 체계 뼈대 도입
