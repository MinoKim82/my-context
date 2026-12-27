# ADR 목차

my-context의 설계 결정 기록이다. 상세는 `docs/adr/` 아래 파일에 있고, 아래 표는 prj-docs 스킬의 `sync-docs.sh`가 자동 생성한다.

작성 규칙은 [AGENTS.md](../AGENTS.md)의 ADR 절을 따른다. 새 결정은 다음 순번으로 `docs/adr/NNNN-slug.md`를 만들고, accepted 이후에는 본문을 고치지 않고 새 ADR로 대체한다.

<!-- BEGIN:adr-index -->
| 번호 | 제목 | 상태 | 날짜 |
| --- | --- | --- | --- |
| [0001](adr/0001-adopt-project-doc-system.md) | 프로젝트 문서 체계 도입 | accepted | 2026-12-27 |
| [0002](adr/0002-single-container-modular-monolith.md) | 단일 컨테이너 모듈러 모놀리스 및 SQLite 통합 채택 | accepted | 2026-12-28 |
| [0003](adr/0003-doppler-host-injection-and-ghcr-deploy.md) | Doppler 호스트 주입 및 GHCR 배포 채택 | accepted | 2026-12-28 |
| [0004](adr/0004-stateless-mcp-streamable-http-and-token-auth.md) | MCP Stateless Streamable HTTP 및 에이전트별 토큰 인증 채택 | accepted | 2026-12-28 |
| [0005](adr/0005-google-drive-write-through-optimistic-locking.md) | Google Drive 증분 동기화 및 Write-through 낙관적 잠금 채택 | accepted | 2026-12-28 |
| [0006](adr/0006-multi-agent-collab-revision-and-activity-feed.md) | 다중 에이전트 협업 낙관적 잠금 및 통합 변경 피드 채택 | accepted | 2026-12-28 |
<!-- END:adr-index -->
