# 0006. 다중 에이전트 협업 낙관적 잠금 및 통합 변경 피드 채택

- 상태: accepted
- 날짜: 2026-12-28

## 맥락

여러 AI 에이전트가 동일한 프로젝트의 `Task` 상태/담당자/진행률을 갱신하고 `Progress Log`와 `Discussion Thread`로 협업한다. Stateless MCP 환경에서 에이전트 간 수정 충돌을 막고, 마지막 확인 이후 무엇이 바뀌었는지 한 번에 파악할 수 있어야 한다.

## 결정

- 협업 도메인을 `tasks`, `progress_logs`, `discussion_threads`, `discussion_comments` 4개 테이블로 모델링한다.
- 상태가 변하는 엔티티(`tasks`, `discussion_threads`)는 정수형 `revision` 컬럼을 두고, 수정 시 `expected_revision` 불일치면 `CONFLICT`와 최신 스냅샷을 반환한다.
- 추가 전용 엔티티(`progress_logs`, `discussion_comments`)는 충돌 없이 시간순으로 append한다.
- 모든 주요 변경(협업, 노트, 프로필)을 단일 트랜잭션 내에서 `activity_events`(단조 증가 `seq` 커서)에 기록해 `list_updates(since_seq | since_iso)`로 증분 조회를 제공한다.

## 결과

- 두 에이전트가 동시에 같은 Task를 갱신해도 나중 요청이 `CONFLICT`를 받고 최신 상태를 반영해 재시도할 수 있다.
- 단조 증가 `seq` 커서 덕분에 서버 시계 오차나 동일 밀리초 이벤트 누락 없이 변경 피드를 안정적으로 폴링할 수 있다.
- 쓰기 트랜잭션마다 `activity_events` 1행이 추가되므로 장기 운영 시 오래된 이벤트 정리(retention) 정책을 추후 고려해야 한다.

## 대안

- 각 테이블의 `updated_at` 타임스탬프를 union 쿼리로 조회한다: 댓글과 진행 로그를 통합 커서로 페이지네이션하기 까다롭고 타임스탬프 충돌 위험이 있어 채택하지 않았다.
- 마지막 쓰기 우선(Last-Write-Wins): 에이전트 간 Task 상태나 결정 요약이 조용히 덮어씌워져 채택하지 않았다.
