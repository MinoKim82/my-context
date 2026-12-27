# 0004. MCP Stateless Streamable HTTP 및 에이전트별 토큰 인증 채택

- 상태: accepted
- 날짜: 2026-12-28

## 맥락

여러 AI 에이전트(Claude Code, Antigravity, Codex 등)가 홈서버 원격 MCP 엔드포인트에 동시에 접속해 프로필, Obsidian 노트, 협업 상태를 읽고 쓴다. 홈서버는 컨테이너 재배포나 앞단 프록시 재연결이 자주 일어날 수 있으며, 각 에이전트의 작성 이력을 구분하고 개별 회수할 수 있어야 한다.

## 결정

- MCP 전송 계층은 `@modelcontextprotocol/sdk`의 Streamable HTTP(`/mcp`)를 Stateless 모드(`sessionIdGenerator: undefined`, `enableJsonResponse: true`)로 운영하고 모든 영속 상태는 SQLite에 둔다.
- Stateless 모드에서 동시 요청 충돌과 누수를 막기 위해 매 HTTP 요청마다 새 `McpServer`와 `StreamableHTTPServerTransport`를 생성하고 응답 종료 시 닫는다. `GET`/`DELETE /mcp`는 `405 Method Not Allowed`를 반환한다.
- MCP 엔드포인트는 웹 대시보드에서 에이전트별로 발급/회수하는 Bearer API Token으로 인증한다. 토큰은 DB에 SHA-256 해시로만 저장하고 `crypto.timingSafeEqual`로 검증하며 `agent_id`와 권한 스코프(v1: `context:read`, `vault:write`, `collab:write`)에 매핑한다.
- 쓰기 도구의 작성자(`agent_id`)는 클라이언트 입력이 아니라 인증된 토큰에서 서버가 강제 바인딩한다.
- 본격적인 MCP 도구 구현 전에 타깃 클라이언트(Claude Code, Antigravity 등) 대상 최소 스모크 프로토타입으로 정적 Bearer 헤더와 Stateless 응답 호환성을 선검증한다.

## 결과

- 컨테이너를 재배포해도 에이전트 클라이언트가 세션 만료 에러 없이 즉시 재요청할 수 있고 유휴 세션 메모리 누수가 없다.
- 특정 에이전트 토큰이 유출되어도 대시보드에서 해당 토큰만 즉시 회수할 수 있다.
- 서버에서 클라이언트로 능동 SSE 알림을 푸시하지 못하므로, 에이전트는 `list_updates` 도구로 변경을 조회해야 한다.

## 대안

- Stateful Streamable HTTP(인메모리 세션 맵 + 장시간 SSE): 재배포 시 세션이 끊기고 앞단 프록시 타임아웃 및 유휴 세션 정리 복잡도가 커 채택하지 않았다.
- 모든 에이전트가 단일 마스터 토큰을 공유한다: 에이전트별 작성자 구분과 개별 회수가 불가능해 채택하지 않았다.
- stdio 전송: 원격 홈서버에서 여러 에이전트가 동시에 접속하는 요구사항과 맞지 않아 채택하지 않았다.
