# 0002. 단일 컨테이너 모듈러 모놀리스 및 SQLite 통합 채택

- 상태: accepted
- 날짜: 2026-12-28

## 맥락

my-context는 개인 홈서버에서 단일 Docker 컨테이너와 영속 볼륨 1개로 운영되는 개인용 컨텍스트 허브다. MCP 서버, REST API, 웹 대시보드, Google Drive 동기화, 전문 검색을 모두 제공해야 하지만 개인 운영 환경에서 여러 컨테이너와 외부 DB를 별도로 관리하는 비용은 과하다.

## 결정

- 서버 런타임은 Node.js 22 LTS(TypeScript) + Fastify 단일 프로세스로 구성한다.
- 저장소는 `better-sqlite3`(WAL 모드, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`, FTS5 전문 검색) 단일 파일을 `/data/my-context.db`에 둔다.
- 웹 대시보드(React + Vite + Tailwind CSS)는 멀티스테이지 Docker 빌드 시 정적 산출물로 생성해 Fastify가 직접 서빙한다.
- 코드는 pnpm workspace 모노레포(`packages/shared`, `packages/server`, `packages/web`)로 구성하고 서버 내부는 `storage`, `auth`, `profile`, `vault`, `collab`, `mcp` 6개 모듈로 나눈다.
- `storage`는 DB 연결, 마이그레이션, 트랜잭션, 암호화 유틸, 공통 append-only `activity_events` 기록 인터페이스만 담당하고 도메인 쿼리는 각 도메인 모듈이 소유한다.
- 외부 I/O 경계인 Google Drive 접근은 좁은 `DriveGateway` 인터페이스 뒤에 숨기고, SQLite 계층은 테스트에서 `:memory:` DB를 직접 실행해 SQL과 FTS5 트리거까지 함께 검증한다.

## 결과

- 배포 단위가 컨테이너 1개와 영속 볼륨 1개로 고정되어 홈서버 운영과 백업이 단순해진다.
- MCP와 웹 대시보드가 같은 도메인 모듈과 SQLite 트랜잭션을 공유하므로 상태 일관성이 높아진다.
- 단일 프로세스이므로 수평 확장은 불가능하지만 단일 테넌트 개인 워크로드에서는 제약이 되지 않는다.
- 동기화와 첨부파일 스트리밍이 이벤트 루프를 막지 않도록 비동기 스트림 처리 규율을 지켜야 한다.

## 대안

- 백엔드와 프론트엔드 컨테이너를 분리하고 PostgreSQL을 둔다: 홈서버 운영과 백업 대상이 늘어나 개인 도구 규모에 비해 과하다고 보아 채택하지 않았다.
- Python FastAPI 기반 서버를 쓴다: 웹 대시보드와 TypeScript 타입/스키마를 공유하고 공식 `@modelcontextprotocol/sdk`를 단일 언어로 다루는 편이 유지보수에 유리해 채택하지 않았다.
